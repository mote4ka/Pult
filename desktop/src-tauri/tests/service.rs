//! A dispatcher is local to one workspace and never keeps the UI alive.
use rusqlite::Connection;
use std::{
    process::{Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

#[test]
fn dispatcher_has_one_owner_and_exits_when_disabled() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("desktop.sqlite");
    let db = Connection::open(file.with_extension("night")).unwrap();
    db.execute_batch(
        "CREATE TABLE host(id INTEGER PRIMARY KEY,version TEXT,epoch TEXT,ping INTEGER);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO host VALUES(1,?1,'test',0)",
        [env!("CARGO_PKG_VERSION")],
    )
    .unwrap();
    let launch = || {
        let mut child = Command::new(env!("CARGO_BIN_EXE_pult-desktop"))
            .arg("--pult-service")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        serde_json::to_writer(
            child.stdin.take().unwrap(),
            &serde_json::json!({
                "file":file, "source":dir.path().join("legacy.sqlite")
            }),
        )
        .unwrap();
        child
    };
    let mut workers = [launch(), launch()];
    let start = Instant::now();
    let ready = loop {
        if start.elapsed() > Duration::from_secs(12) {
            break false;
        }
        let count = workers
            .iter_mut()
            .filter_map(|p| p.try_wait().unwrap())
            .count();
        let ping: i64 = db
            .query_row("SELECT ping FROM host", [], |row| row.get(0))
            .unwrap();
        if count == 1 && ping > 0 {
            break true;
        }
        sleep(Duration::from_millis(100));
    };
    db.execute("UPDATE host SET epoch=''", []).unwrap();
    let shutdown = Instant::now();
    let mut stopped = true;
    for worker in &mut workers {
        while worker.try_wait().unwrap().is_none() {
            if shutdown.elapsed() > Duration::from_secs(8) {
                stopped = false;
                worker.kill().unwrap();
                break;
            }
            sleep(Duration::from_millis(50));
        }
        worker.wait().unwrap();
    }
    assert!(ready && stopped);
}
