use crate::{
    domain::{Change::*, Subscription as Event},
    storage::Store,
};
use rusqlite::Connection;
use tempfile::TempDir;

fn fixture() -> (TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store {
        file: dir.path().join("desktop.sqlite"),
        source: dir.path().join("chat.sqlite"),
    };
    (dir, store)
}

fn legacy(store: &Store) -> Connection {
    let src = Connection::open(&store.source).unwrap();
    src.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
    src.execute_batch(include_str!("../tests/fixtures/stage0.sql"))
        .unwrap();
    src
}

#[test]
fn pin_respects_explicit_access_even_for_direct_commands() {
    let (_dir, s) = fixture();
    let extra = s
        .apply(
            0,
            CreateProfile {
                provider: "codex".into(),
                name: "Второй".into(),
            },
        )
        .unwrap()
        .profiles[1]
        .id
        .clone();
    let snapshot = s
        .apply(
            1,
            CreateProject {
                name: "Forma".into(),
            },
        )
        .unwrap();
    let project = snapshot.projects[1].id.clone();
    s.apply(
        2,
        Access {
            blocked: vec![],
            project: project.clone(),
            restricted: true,
            allowed: vec!["codex".into()],
        },
    )
    .unwrap();
    let pin = |id: &str| Pin {
        project: project.clone(),
        profile: Some(id.into()),
    };
    assert!(s.apply(3, pin(&extra)).is_err());
    s.apply(3, pin("codex")).unwrap();
    let both = s
        .apply(
            4,
            Pin {
                project: "first".into(),
                profile: Some(extra),
            },
        )
        .unwrap();
    assert_eq!(both.projects[1].pinned.as_deref(), Some("codex"));
    let revoked = s
        .apply(
            5,
            Access {
                blocked: vec![],
                project: project.clone(),
                restricted: true,
                allowed: vec![],
            },
        )
        .unwrap();
    assert!(revoked.projects[1].pinned.is_none());
    assert!(s.apply(6, pin("codex")).is_err());
    let new_profile = s
        .apply(
            6,
            CreateProfile {
                provider: "codex".into(),
                name: "Третий".into(),
            },
        )
        .unwrap();
    assert!(s.apply(7, pin(&new_profile.profiles[2].id)).is_err());
}

#[test]
fn empty_pool_and_paused_pin_survive_restart() {
    let (_dir, s) = fixture();
    s.apply(
        0,
        Pin {
            project: "first".into(),
            profile: Some("codex".into()),
        },
    )
    .unwrap();
    assert!(s
        .apply(
            1,
            Pool {
                profile: "claude".into(),
                enabled: true
            }
        )
        .is_err());
    s.apply(
        1,
        Pool {
            profile: "codex".into(),
            enabled: false,
        },
    )
    .unwrap();
    let fresh = s.clone().workspace().unwrap();
    assert!(fresh.profiles.iter().all(|p| !p.enabled));
    assert_eq!(fresh.projects[0].pinned.as_deref(), Some("codex"));
    assert!(s
        .apply(
            2,
            Pin {
                project: "first".into(),
                profile: Some("claude".into())
            }
        )
        .is_err());
    assert!(
        s.apply(
            2,
            Pool {
                profile: "codex".into(),
                enabled: true
            }
        )
        .unwrap()
        .profiles[0]
            .enabled
    );
}

#[test]
fn stale_writes_and_invalid_dates_are_rejected() {
    let (_dir, s) = fixture();
    let date = |value: &str| Subscription {
        profile: "codex".into(),
        event: Some(Event {
            kind: "renewal".into(),
            date: value.into(),
        }),
    };
    assert!(s.apply(0, date("2027-02-29")).is_err());
    s.apply(0, date("2028-02-29")).unwrap();
    assert!(s
        .apply(
            0,
            RenameProfile {
                id: "codex".into(),
                name: "Stale".into()
            }
        )
        .is_err());
    assert_eq!(
        s.workspace().unwrap().profiles[0].event_date.as_deref(),
        Some("2028-02-29")
    );
    assert!(s
        .apply(
            1,
            Subscription {
                profile: "codex".into(),
                event: None
            }
        )
        .unwrap()
        .profiles[0]
        .event_date
        .is_none());
    assert!(s.apply(2, CreateProject { name: "   ".into() }).is_err());
}

#[test]
fn imports_wal_snapshot_once_without_modifying_source() {
    let (_dir, s) = fixture();
    let src = legacy(&s);
    let imported = s.apply(0, Import).unwrap();
    assert!(imported.imported);
    assert_eq!(imported.projects.len(), 2);
    assert_eq!(imported.projects[0].note, "Правила тестового проекта");
    assert_eq!(imported.projects[0].turns, 2);
    assert!(imported
        .projects
        .iter()
        .all(|p| p.restricted && p.allowed.is_empty()));
    assert_eq!(imported.profiles.len(), 1);
    assert_eq!(imported.profiles[0].provider, "codex");
    let rows = s.history("legacy:atlas").unwrap();
    assert_eq!(rows[0].context, "Проверить фильтры");
    assert_eq!(rows[1].state, "stopped");
    assert!(s.history("legacy:forma").unwrap().is_empty());
    assert!(s.apply(1, Import).is_err());
    assert_eq!(s.workspace().unwrap().revision, 1);
    let db = Connection::open(&s.file).unwrap();
    assert_eq!(
        db.query_row("SELECT seen FROM archived_sessions", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        src.query_row("SELECT state FROM turns WHERE id=5", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "pending"
    );
}

#[test]
fn broken_import_rolls_back_and_retry_keeps_user_edits() {
    let (_dir, s) = fixture();
    let src = legacy(&s);
    src.execute("UPDATE sessions SET seen=5", []).unwrap();
    assert!(s.apply(0, Import).is_err());
    let snapshot = s.workspace().unwrap();
    assert_eq!(snapshot.revision, 0);
    assert_eq!(snapshot.projects[0].id, "first");
    assert!(!snapshot.imported);
    s.apply(
        0,
        Note {
            project: "first".into(),
            text: "Оставить".into(),
        },
    )
    .unwrap();
    src.execute("UPDATE sessions SET seen=2", []).unwrap();
    let next = s.apply(1, Import).unwrap();
    assert_eq!(next.projects.len(), 3);
    assert_eq!(next.projects[0].note, "Оставить");
}

#[test]
fn newer_schema_is_never_downgraded() {
    let (_dir, s) = fixture();
    Connection::open(&s.file)
        .unwrap()
        .execute_batch("PRAGMA user_version=9")
        .unwrap();
    assert!(s.workspace().is_err());
}

#[test]
fn blank_chat_reuses_latest_generation_and_never_resets_a_task() {
    let (_dir, store) = fixture();
    let reuse = || ReuseChat {
        project: "first".into(),
        id: "first".into(),
    };
    let snap = store
        .apply(
            0,
            CreateChat {
                project: "first".into(),
            },
        )
        .unwrap();
    let second = snap.chats[0].id.clone();
    store
        .apply(
            1,
            SetModel {
                id: second,
                model: "test".into(),
                effort: Some("high".into()),
            },
        )
        .unwrap();
    let snap = store.apply(2, reuse()).unwrap();
    assert_eq!(snap.chats.len(), 2);
    let chat = snap.chats.iter().find(|c| c.id == "first").unwrap();
    assert_eq!(chat.model.as_deref(), Some("test"));
    assert_eq!(chat.effort.as_deref(), Some("high"));
    store
        .apply(
            3,
            PinChat {
                id: "first".into(),
                pinned: true,
            },
        )
        .unwrap();
    assert!(store.apply(4, reuse()).is_err());
    store
        .apply(
            4,
            PinChat {
                id: "first".into(),
                pinned: false,
            },
        )
        .unwrap();
    store
        .apply(
            5,
            TaskCard {
                id: "first".into(),
                task: crate::domain::Task {
                    goal: "Keep me".into(),
                    decisions: String::new(),
                    next: String::new(),
                },
            },
        )
        .unwrap();
    assert!(store.apply(6, reuse()).is_err());
    assert_eq!(store.workspace().unwrap().revision, 6);
}

#[test]
fn desktop_041_upgrade_preserves_pinned_login_chat_and_resume_cursor_twice() {
    let (_dir, store) = fixture();
    let db = Connection::open(&store.file).unwrap();
    db.execute_batch(include_str!("../migrations/001_workspace.sql"))
        .unwrap();
    db.execute_batch(include_str!("../migrations/002_chat.sql"))
        .unwrap();
    db.execute_batch(
        "UPDATE profiles SET enabled=0 WHERE id='codex';
         INSERT INTO profiles(id,name,provider,enabled) VALUES('extra','1','codex',1);
         UPDATE projects SET note='keep this',restricted=1,pinned='extra' WHERE id='first';
         INSERT INTO access VALUES('first','extra');
         INSERT INTO profile_logins VALUES('extra','login-1');
         INSERT INTO turns VALUES(1,'first','extra','login-1','question','context','answer','done','',100);
         INSERT INTO chat_sessions VALUES('first','extra','login-1','session-1',1);"
    ).unwrap();
    drop(db);
    for _ in 0..2 {
        let state = store.workspace().unwrap();
        assert_eq!(state.chats.len(), 1);
        assert_eq!(state.chats[0].id, "first");
        assert_eq!(state.projects[0].note, "keep this");
        assert_eq!(state.projects[0].pinned.as_deref(), Some("extra"));
        assert_eq!(state.projects[0].allowed, ["extra"]);
        assert!(state.profiles.iter().any(|p| p.name == "1" && p.enabled));
        let db = store.open().unwrap();
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM chat_sessions s JOIN profile_logins l USING(profile,identity)
             JOIN turns t ON t.id=s.seen AND t.chat=s.chat
             WHERE s.session='session-1' AND s.chat='first' AND s.identity='login-1'
             AND t.answer='answer' AND t.context='context'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert!(!db
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap());
    }
}

#[test]
fn failed_upgrade_leaves_old_database_at_its_original_revision() {
    let (_dir, store) = fixture();
    let db = Connection::open(&store.file).unwrap();
    db.execute_batch(include_str!("../migrations/001_workspace.sql"))
        .unwrap();
    db.execute_batch(include_str!("../migrations/002_chat.sql"))
        .unwrap();
    // Simulate a conflict during migration 005, after 003 and 004 have run.
    db.execute_batch("CREATE TABLE context_blocks (legacy TEXT);")
        .unwrap();
    assert!(store.open().is_err());
    let version: i64 = db
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, 2);
    assert!(db.prepare("SELECT project FROM chat_sessions").is_ok());
    assert!(db.prepare("SELECT * FROM chats").is_err());
}
