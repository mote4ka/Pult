//! Windows executable rollback. The previous image stays running outside
//! the install folder. Never roll back the database or terminate a running app.
use super::{current_version, local::version, Result, Store, INSTALL};
use crate::language::label;
use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

#[derive(Serialize, Deserialize)]
struct Check {
    exe: PathBuf,
    receipt: PathBuf,
    expected: String,
    language: String,
    original: String,
}

pub(super) struct Guard(Child);
impl Drop for Guard {
    fn drop(&mut self) {
        // An installation error returned to the current app.
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub(super) fn ready(db: &Store) -> Result<()> {
    let path = db.file.with_extension("startup");
    let payload = serde_json::to_vec(&(
        std::env::current_exe().map_err(|_| INSTALL)?,
        current_version().to_string(),
    ))
    .map_err(|_| INSTALL)?;
    fs::write(path, payload).map_err(|_| INSTALL)
}

pub(super) fn arm(db: &Store, expected: &str) -> Result<Guard> {
    let exe = std::env::current_exe().map_err(|_| INSTALL)?;
    let check = Check {
        exe,
        receipt: db.file.with_extension("startup"),
        expected: expected.into(),
        original: current_version().to_string(),
        language: label("en", "ru", "zh-CN").into(),
    };
    ready(db)?;
    let mut child = Guard(
        Command::new(crate::companion::prepare(db)?)
            .arg("--pult-update-watch")
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| INSTALL)?,
    );
    let mut pipe = child.0.stdin.take().ok_or(INSTALL)?;
    serde_json::to_writer(&mut pipe, &check).map_err(|_| INSTALL)?;
    Ok(child)
}

fn healthy(check: &Check) -> bool {
    fs::read(&check.receipt)
        .ok()
        .and_then(|b| serde_json::from_slice::<(PathBuf, String)>(&b).ok())
        .is_some_and(|(path, v)| path == check.exe && v == check.expected)
}

fn replace(source: &Path, target: &Path) -> io::Result<()> {
    let mut tmp =
        tempfile::NamedTempFile::new_in(target.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    tmp.write_all(&fs::read(source)?)?;
    tmp.as_file().sync_all()?;
    tmp.persist(target).map_err(|e| e.error)?;
    Ok(())
}

pub(crate) fn run() {
    let Ok(check) = serde_json::from_reader::<_, Check>(io::stdin().lock()) else {
        return;
    };
    let Ok(expected) = Version::parse(&check.expected) else {
        return;
    };
    let Ok(source) = std::env::current_exe() else {
        return;
    };
    if check.original != current_version().to_string()
        || expected <= current_version()
        || !check.exe.is_absolute()
        || source == check.exe
        || check
            .exe
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case("exe"))
        || !source
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("pult-agent-"))
    {
        return;
    }
    let target_version = Version::new(expected.major, expected.minor, expected.patch);
    for _ in 0..120 {
        std::thread::sleep(Duration::from_secs(1));
        if healthy(&check) {
            return;
        }
    }
    let matches_target = || {
        !healthy(&check)
            && version(&check.exe).ok().as_ref() == Some(&target_version)
            && check.exe.symlink_metadata().is_ok_and(|m| m.is_file())
            && fs::read(&check.exe).ok() != fs::read(&source).ok()
    };
    if !matches_target() {
        return;
    }
    crate::language::set_language(&check.language, "en");
    let message = label("Pult did not confirm startup. Close Pult and restore the previous executable? Your database and installer records will stay unchanged.",
      "Pult не подтвердил запуск. Закройте Pult. Вернуть предыдущий EXE? База данных и сведения установщика останутся без изменений.",
      "Pult 未确认启动。请关闭 Pult。是否恢复旧版程序？数据库和安装记录将保持不变。");
    if MessageDialog::new()
        .set_title("Pult")
        .set_description(format!(
            "{message}\n\n{} → {}\n{}",
            check.expected,
            check.original,
            check.exe.display()
        ))
        .set_level(MessageLevel::Warning)
        .set_buttons(MessageButtons::YesNo)
        .show()
        != MessageDialogResult::Yes
        || !matches_target()
    {
        return;
    }
    if replace(&source, &check.exe).is_ok() {
        let _ = Command::new(check.exe).spawn();
    } else {
        MessageDialog::new()
            .set_title("Pult")
            .set_level(MessageLevel::Error)
            .set_description(label(
                "Restore failed. Reinstall the previous version manually.",
                "Не удалось вернуть EXE. Установите предыдущую версию вручную.",
                "恢复失败。请手动重新安装上一个版本。",
            ))
            .show();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_exact_startup_counts_and_restore_is_atomic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let check = Check {
            exe: path.join("app.exe"),
            receipt: path.join("ready"),
            expected: "0.25.0".into(),
            original: "0.24.1".into(),
            language: "ru".into(),
        };
        for (exe, v, ok) in [
            ("app.exe", "0.24.1", false),
            ("other.exe", "0.25.0", false),
            ("app.exe", "0.25.0", true),
        ] {
            fs::write(
                &check.receipt,
                serde_json::to_vec(&(path.join(exe), v)).unwrap(),
            )
            .unwrap();
            assert_eq!(healthy(&check), ok);
        }
        let old = path.join("previous");
        fs::write(&old, b"original").unwrap();
        fs::write(&check.exe, b"new").unwrap();
        replace(&old, &check.exe).unwrap();
        assert_eq!(fs::read(check.exe).unwrap(), b"original");
    }
}
