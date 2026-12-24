//! A device preference shared with detached workers. Only fixed OS alert sounds
//! are playable. A bad setting or missing audio device must never fail a turn.
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
    process::{Command, Stdio},
};
use tauri::State;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Sound {
    Off,
    #[default]
    Ding,
    Pop,
    Chimes,
    Notify,
}

const SETTINGS: Failure = Failure("Не удалось прочитать или сохранить звук завершения.");
const PLAY: Failure = Failure("Не удалось воспроизвести системный звук.");

// Use the same directory as the workspace without including this device's
// preference in backups, or requiring a migration for running workers.
fn preference(database: &Path, change: Option<Sound>) -> Result<Sound> {
    let path = database.with_extension("sound");
    if let Some(sound) = change {
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(SETTINGS)?)
            .map_err(|_| SETTINGS)?;
        serde_json::to_writer(&mut tmp, &sound).map_err(|_| SETTINGS)?;
        tmp.persist(path).map_err(|_| SETTINGS)?;
        return Ok(sound);
    }
    match File::open(path) {
        Ok(file) => serde_json::from_reader(file.take(64)).map_err(|_| SETTINGS),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Sound::default()),
        Err(_) => Err(SETTINGS),
    }
}

#[tauri::command]
pub(crate) async fn completion_sound(
    state: State<'_, Store>,
    sound: Option<Sound>,
) -> Result<Sound> {
    crate::worker(state, move |db| preference(&db.file, sound)).await
}

#[tauri::command]
pub(crate) async fn preview_completion_sound(sound: Sound) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || play(sound))
        .await
        .map_err(|_| PLAY)?
        .map_err(|_| PLAY)
}

fn selected(database: &Path, success: bool) -> Option<Sound> {
    if !success {
        return None;
    }
    preference(database, None).ok().filter(|s| *s != Sound::Off)
}

// Called only at the origin of the result, never by stream observers or replay.
pub(super) fn foreground(database: &Path, success: bool) {
    let path = database.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(sound) = selected(&path, success) {
            let _ = play(sound);
        }
    });
}

pub(super) fn background(database: &Path, success: bool) {
    let Some(sound) = selected(database, success) else {
        return;
    };
    // The parent awaits worker exit. A separate player allows the sound to
    // finish even when the window is gone, without delaying the next task.
    #[cfg(windows)]
    let player = std::env::current_exe().map(|exe| {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new(exe);
        cmd.creation_flags(0x08000000)
            .arg("--pult-play-completion")
            .arg(serde_json::to_string(&sound).expect("unit enum"));
        cmd
    });
    #[cfg(not(windows))]
    let player = player(sound);
    if let Ok(mut cmd) = player {
        let _ = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }
}

#[cfg(windows)]
pub(crate) fn play_worker_sound() {
    if let Some(sound) = std::env::args_os()
        .nth(2)
        .and_then(|v| serde_json::from_str::<Sound>(v.to_str()?).ok())
    {
        let _ = play(sound);
    }
}

#[cfg(windows)]
fn play(sound: Sound) -> io::Result<()> {
    use std::{
        ffi::OsString,
        os::windows::ffi::{OsStrExt, OsStringExt},
        path::PathBuf,
    };
    use windows_sys::Win32::{
        Media::Audio::{PlaySoundW, SND_FILENAME, SND_NODEFAULT, SND_SYNC},
        System::SystemInformation::GetSystemWindowsDirectoryW,
    };
    let name = match sound {
        Sound::Off => return Ok(()),
        Sound::Ding => "ding.wav",
        Sound::Pop => "Windows Pop-up Blocked.wav",
        Sound::Chimes => "chimes.wav",
        Sound::Notify => "notify.wav",
    };
    let mut buffer = [0u16; 512];
    // SAFETY: the buffer is writable for exactly the specified number of WCHARs.
    let len =
        unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if len == 0 || len >= buffer.len() {
        return Err(io::Error::last_os_error());
    }
    let file = PathBuf::from(OsString::from_wide(&buffer[..len]))
        .join("Media")
        .join(name);
    let path: Vec<u16> = file.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: PlaySoundW is synchronous and the path stays NUL-terminated and live.
    if unsafe {
        PlaySoundW(
            path.as_ptr(),
            std::ptr::null_mut(),
            SND_FILENAME | SND_NODEFAULT | SND_SYNC,
        )
    } == 0
    {
        return Err(io::Error::other("System sound unavailable"));
    }
    Ok(())
}

#[cfg(not(windows))]
fn player(sound: Sound) -> io::Result<Command> {
    #[cfg(target_os = "macos")]
    let (binary, folder, name) = (
        "/usr/bin/afplay",
        "/System/Library/Sounds",
        match sound {
            Sound::Ding => "Ping.aiff",
            Sound::Pop => "Pop.aiff",
            Sound::Chimes => "Glass.aiff",
            Sound::Notify => "Tink.aiff",
            Sound::Off => return Err(io::ErrorKind::InvalidInput.into()),
        },
    );
    #[cfg(not(target_os = "macos"))]
    let (binary, folder, name) = (
        ["/usr/bin/pw-play", "/usr/bin/paplay"]
            .into_iter()
            .find(|p| Path::new(p).is_file())
            .ok_or(io::ErrorKind::NotFound)?,
        "/usr/share/sounds/freedesktop/stereo",
        match sound {
            Sound::Ding => "bell.oga",
            Sound::Pop => "audio-volume-change.oga",
            Sound::Chimes => "complete.oga",
            Sound::Notify => "message.oga",
            Sound::Off => return Err(io::ErrorKind::InvalidInput.into()),
        },
    );
    let mut cmd = Command::new(binary);
    cmd.arg(Path::new(folder).join(name));
    Ok(cmd)
}

#[cfg(not(windows))]
fn play(sound: Sound) -> io::Result<()> {
    if sound == Sound::Off || player(sound)?.status()?.success() {
        return Ok(());
    }
    Err(io::Error::other("System sound unavailable"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completion_uses_current_device_choice_only_for_success() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("desktop.sqlite");
        assert_eq!(selected(&db, true), Some(Sound::Ding));
        assert_eq!(selected(&db, false), None);
        for sound in [Sound::Pop, Sound::Chimes, Sound::Notify, Sound::Off] {
            preference(&db, Some(sound)).unwrap();
            assert_eq!(preference(&db, None).unwrap(), sound);
            assert_eq!(selected(&db, true), (sound != Sound::Off).then_some(sound));
            assert_eq!(selected(&db, false), None);
        }
        assert!(!db.exists());
    }

    #[test]
    fn unknown_or_corrupt_choices_are_silent_and_can_be_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("desktop.sqlite");
        for bad in [r#""../test.wav""#, r#""unrecognized""#, ""] {
            std::fs::write(db.with_extension("sound"), bad).unwrap();
            assert!(preference(&db, None).is_err());
            assert_eq!(selected(&db, true), None);
        }
        preference(&db, Some(Sound::Ding)).unwrap();
        assert_eq!(selected(&db, true), Some(Sound::Ding));
    }

    #[test]
    #[ignore = "Plays the installed system notification sounds on an audio-capable desktop"]
    fn preview_system_sounds() {
        for sound in [Sound::Ding, Sound::Pop, Sound::Chimes, Sound::Notify] {
            play(sound).unwrap();
        }
    }
}
