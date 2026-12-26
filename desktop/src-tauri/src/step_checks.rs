//! Offline Python checks. Only the reviewed buffers enter the container on stdin.
//! No host command, executable path, volume, image or flags come from the model.
use crate::domain::{Failure, Result};
use serde::Serialize;
use std::{
    io::{Read, Seek, Write},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const IMAGE: &str =
    "python@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e";
const UNAVAILABLE: Failure = Failure(
    "Проверьте Docker и локальный образ Python 3.13 в инструкции Pult. Проверка не выполнена.",
);
const TIMEOUT: Failure = Failure("Время проверки истекло. Повторите вручную.");
const PROGRAM: &str = r#"import json,sys
files, tests = json.load(sys.stdin)
programs = [compile(text, path, 'exec') for path, text in files]
if tests.strip():
    checks = compile(tests, 'checks.py', 'exec')
    if len(files) > 1:
        import os
        for path, text in files:
            dest = os.path.join('/work', path)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with open(dest, 'x', encoding='utf-8') as f:
                f.write(text)
        sys.path[:0] = ['/work', os.path.dirname(os.path.join('/work', files[0][0]))]
    scope = {'__name__': 'step', '__file__': files[0][0]}
    exec(programs[0], scope)
    exec(checks, scope)
"#;

#[derive(Debug, Serialize)]
pub(crate) struct Outcome {
    pub passed: bool,
    pub detail: String,
}

fn docker() -> Command {
    let mut command = Command::new("docker");
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
        .args(["--context", "default"])
        .env_remove("DOCKER_HOST")
        .env_remove("DOCKER_CONTEXT");
    command
}

fn read_log(pipe: impl Read + Send + 'static) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.take(8192).read_to_end(&mut bytes);
        bytes
    })
}

pub(crate) fn python(source: &str, tests: &str) -> Result<Outcome> {
    python_files(&[("step.py".into(), source.to_owned())], tests)
}

pub(crate) fn python_files(files: &[(String, String)], tests: &str) -> Result<Outcome> {
    if files.is_empty()
        || files.len() > 12
        || files.iter().any(|(path, source)| {
            !path.ends_with(".py")
                || path.len() > 1024
                || !path.split('/').all(crate::files::allowed)
                || source.contains('\0')
        })
        || tests.len() > 8192
        || files.iter().map(|(_, source)| source.len()).sum::<usize>() > 512 * 1024
        || tests.contains('\0')
    {
        return Err(UNAVAILABLE);
    }
    let name = format!("pult-check-{}", uuid::Uuid::new_v4());
    let mut input = tempfile::tempfile().map_err(|_| UNAVAILABLE)?;
    input
        .write_all(serde_json::json!([files, tests]).to_string().as_bytes())
        .map_err(|_| UNAVAILABLE)?;
    input.rewind().map_err(|_| UNAVAILABLE)?;
    let mut child = docker()
        .args([
            "run",
            "--rm",
            "--pull=never",
            "--name",
            &name,
            "--network=none",
            "--read-only",
            "--tmpfs",
            "/work:rw,noexec,nosuid,nodev,size=8m,mode=1777",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--pids-limit=32",
            "--memory=128m",
            "--user=65534:65534",
            "--ulimit",
            "cpu=5:6",
            "--log-driver=none",
            "--entrypoint=/usr/local/bin/python3",
            "-i",
            IMAGE,
            "-I",
            "-S",
            "-B",
            "-c",
            PROGRAM,
        ])
        .stdin(input)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let out = read_log(child.stdout.take().ok_or(UNAVAILABLE)?);
    let err = read_log(child.stderr.take().ok_or(UNAVAILABLE)?);
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(exit)) => break exit,
            Ok(None) if start.elapsed() < Duration::from_secs(30) => {
                std::thread::sleep(Duration::from_millis(50))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                if let Ok(mut cleanup) = docker()
                    .args(["rm", "-f", &name])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                {
                    std::thread::spawn(move || {
                        let _ = cleanup.wait();
                    });
                }
                return Err(TIMEOUT);
            }
        }
    };
    if matches!(status.code(), None | Some(125..=127)) {
        return Err(UNAVAILABLE);
    }
    let logs = [
        err.join().map_err(|_| UNAVAILABLE)?,
        out.join().map_err(|_| UNAVAILABLE)?,
    ]
    .concat();
    let log: String = String::from_utf8_lossy(&logs)
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(3000)
        .collect();
    Ok(Outcome {
        passed: status.success(),
        detail: format!(
            "Python 3.13 · {} · {}\n{}",
            if tests.trim().is_empty() {
                "компиляция"
            } else {
                "компиляция и тесты"
            },
            status,
            log
        ),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "requires local Docker and pinned offline Python image"]
    fn checks_broken_and_corrected_step_in_a_read_only_container() {
        let bundle = [
            (
                "run.py".to_owned(),
                "from helpers.add import add".to_owned(),
            ),
            (
                "helpers/add.py".to_owned(),
                "def add(x,y): return x+y".to_owned(),
            ),
        ];
        assert!(
            super::python_files(&bundle, "assert add(1,2)==3")
                .unwrap()
                .passed
        );
        assert!(
            !super::python_files(&bundle, "assert add(1,2)==4")
                .unwrap()
                .passed
        );
        let run = super::python;
        let tests = "assert add(2, 1) == 3";
        assert!(run("def add(a,b): return a+b", tests).unwrap().passed);
        let result = run("def add(a,b): return a-b", tests).unwrap();
        assert!(!result.passed && result.detail.contains("AssertionError"));
        assert!(!run("def :", "").unwrap().passed);
        assert!(run("import os\nassert os.geteuid() == 65534\nassert not os.path.exists('/workspace/Pult')","assert True").unwrap().passed);
    }
}
