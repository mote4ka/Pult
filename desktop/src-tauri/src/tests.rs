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
fn draft_scope_is_stable_and_separates_starter_chats() {
    let (_first_dir, first) = fixture();
    let (_other_dir, other) = fixture();
    let snapshot = first.workspace().unwrap();
    let scope = snapshot.draft_scope;
    assert_eq!(scope, first.workspace().unwrap().draft_scope);
    assert_ne!(scope, other.workspace().unwrap().draft_scope);
    assert_eq!(scope.len(), 64);
}

#[test]
fn each_chat_restores_only_its_last_bound_login_after_reopening() {
    let (_dir, store) = fixture();
    let db = store.open().unwrap();
    db.execute_batch(
        "INSERT INTO profiles(id,name,provider,enabled) VALUES('plus','Plus','codex',1);
         INSERT INTO profile_logins VALUES('codex','pro-login'),('plus','plus-login');
         INSERT INTO chats(id,project) VALUES('other','first'),('empty','first'),('imported','first');
         INSERT INTO turns(project,profile,identity,text,context,answer,state,error,created,chat) VALUES
         ('first','codex','pro-login','1','','','done','',7,'first'),
         ('first','plus','plus-login','2','','','done','',7,'first'),
         ('first','codex','pro-login','3','','','stopped','',7,'other'),
         ('first','plus','unbound','4','','','done','',7,'imported');",
    )
    .unwrap();
    drop(db);
    let snapshot = store.workspace().unwrap();
    let chat = |id: &str| snapshot.chats.iter().find(|c| c.id == id).unwrap();
    let recipient = chat("first").recipient.as_ref().unwrap();
    assert_eq!(recipient.id, "plus");
    assert_eq!(recipient.identity, "plus-login");
    assert!(!chat("first").interrupted);
    assert_eq!(chat("other").recipient.as_ref().unwrap().id, "codex");
    assert!(chat("other").interrupted);
    assert!(chat("empty").recipient.is_none());
    assert!(chat("imported").recipient.is_none());
}

#[test]
fn pin_respects_explicit_access_even_for_direct_commands() {
    let (_dir, s) = fixture();
    let extra = s
        .apply(
            0,
            CreateProfile {
                proxy: None,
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
                proxy: None,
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
fn import_archives_ollama_turns_and_keeps_local_work_before_first_codex_edit() {
    let (_dir, s) = fixture();
    let src = legacy(&s);
    src.execute_batch(
        "INSERT INTO profiles VALUES('ollama-fast','ollama','Fast',1,1);
         INSERT INTO turns VALUES(6,'forma','ollama-fast','digest','Hi','','Hello','done','',1);
         INSERT INTO sessions VALUES('forma','ollama-fast','digest','6',6);",
    )
    .unwrap();
    let db = s.open().unwrap();
    db.execute(
        "INSERT INTO local_documents VALUES('first','agents',1,'{}')",
        [],
    )
    .unwrap();
    let imported = s.apply(0, Import).unwrap();
    assert_eq!(imported.projects.len(), 3);
    assert!(imported.profiles.iter().all(|p| p.provider == "codex"));
    assert_eq!(s.history("legacy:forma").unwrap()[0].answer, "Hello");
    let count: i64 = db
        .query_row("SELECT count(*) FROM local_documents", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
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
        .execute_batch("PRAGMA user_version=10")
        .unwrap();
    assert!(s.workspace().is_err());
}

#[test]
fn blank_chat_reuses_latest_generation_and_never_resets_a_task() {
    let (_dir, store) = fixture();
    let reuse = || ReuseChat {
        group: None,
        project: "first".into(),
        id: "first".into(),
    };
    let snap = store
        .apply(
            0,
            CreateChat {
                group: None,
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

#[test]
fn backup_restores_wal_messages_and_keeps_a_reversible_safety_copy() {
    let (dir, store) = fixture();
    let db = store.open().unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
        INSERT INTO profile_logins VALUES('codex','test');
        INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
          VALUES(1,'first','codex','test','hello','','saved','done','',1,'first');
        INSERT INTO chat_sessions VALUES('first','codex','test','mutable',1);
        INSERT INTO operations VALUES('op',1);
        INSERT INTO context_blocks VALUES('first','codex');
        UPDATE projects SET note='before';
        UPDATE chats SET goal='goal';",
    )
    .unwrap();
    let copy = store.backup().unwrap().remove(0);
    assert!(copy.bytes > 0);
    db.execute_batch(
        "UPDATE projects SET note='after'; UPDATE turns SET answer='newer';
        UPDATE workspace SET revision=7;",
    )
    .unwrap();
    assert!(store.restore(&copy.id, 0).is_err());
    assert_eq!(store.copies().unwrap().len(), 1);
    store.restore(&copy.id, 7).unwrap();
    let restored = store.workspace().unwrap();
    assert_eq!(restored.revision, 8);
    assert_eq!(restored.projects[0].note, "before");
    assert_eq!(restored.projects[0].blocked, ["codex"]);
    assert_eq!(store.history("first").unwrap()[0].answer, "saved");
    assert_eq!(
        db.query_row("SELECT count(*) FROM chat_sessions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT identity FROM profile_logins", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "test"
    );
    assert!(store
        .apply(
            7,
            CreateProject {
                name: "stale".into()
            }
        )
        .is_err());
    let saved = store.copies().unwrap();
    assert_eq!(saved.len(), 2);
    let safety = saved.iter().find(|c| c.id != copy.id).unwrap();
    store.restore(&safety.id, 8).unwrap();
    assert_eq!(store.workspace().unwrap().projects[0].note, "after");
    assert_eq!(store.history("first").unwrap()[0].answer, "newer");
    assert_eq!(
        std::fs::read_dir(dir.path().join("backups"))
            .unwrap()
            .count(),
        3
    );
}

#[test]
fn update_backup_keeps_the_workspace_idle_until_install_finishes() {
    let (_dir, store) = fixture();
    let active = store.activity(false).unwrap();
    assert!(store.backup_for_update().is_err());
    drop(active);
    let installing = store.backup_for_update().unwrap();
    assert!(store.activity(false).is_err());
    assert_eq!(store.copies().unwrap().len(), 1);
    drop(installing);
    assert!(store.activity(false).is_ok());
}

#[test]
fn backup_rejects_bad_ids_corruption_and_concurrent_clients() {
    let (dir, store) = fixture();
    let copy = store.backup().unwrap().remove(0);
    let live = store.activity(false).unwrap();
    assert!(store.activity(false).is_ok());
    assert!(store.backup().is_err());
    assert!(store.restore(&copy.id, 0).is_err());
    drop(live);
    let restoring = store.activity(true).unwrap();
    assert!(store.activity(false).is_err());
    drop(restoring);
    assert!(store.restore("../desktop", 0).is_err());
    let path = dir
        .path()
        .join("backups")
        .join(format!("{}.sqlite", copy.id));
    std::fs::write(path, b"broken").unwrap();
    assert!(store.restore(&copy.id, 0).is_err());
    assert_eq!(store.workspace().unwrap().revision, 0);
    assert_eq!(store.copies().unwrap().len(), 1);
}

#[test]
fn restore_rolls_back_if_the_replacement_workspace_is_incomplete() {
    let (_dir, store) = fixture();
    let db = store.open().unwrap();
    // Structurally valid SQLite without the required singleton workspace row.
    db.execute("DELETE FROM workspace", []).unwrap();
    let copy = store.backup().unwrap().remove(0);
    db.execute(
        "INSERT INTO workspace(id,revision,imported,edited) VALUES(1,10,0,10)",
        [],
    )
    .unwrap();
    db.execute("UPDATE projects SET name='Current'", [])
        .unwrap();
    assert!(store.restore(&copy.id, 10).is_err());
    let current = store.workspace().unwrap();
    assert_eq!(current.projects[0].name, "Current");
    assert_eq!(current.revision, 10);
}

#[test]
fn folders_belong_to_one_project_and_deleting_them_keeps_chats() {
    let (_dir, s) = fixture();
    let project = s.workspace().unwrap().projects[0].id.clone();
    let grouped = s
        .apply(
            0,
            NewGroup {
                chat: None,
                project: project.clone(),
                name: "Геометрия".into(),
            },
        )
        .unwrap();
    assert!(s
        .apply(
            1,
            NewGroup {
                project: project.clone(),
                chat: None,
                name: "геометрия".into()
            }
        )
        .is_err());
    let group = grouped.projects[0].groups[0].id.clone();
    let created = s
        .apply(
            1,
            CreateChat {
                project: project.clone(),
                group: Some(group.clone()),
            },
        )
        .unwrap();
    let chat = created
        .chats
        .iter()
        .find(|c| c.group.as_ref() == Some(&group))
        .unwrap()
        .id
        .clone();
    let next = s
        .apply(
            2,
            CreateProject {
                name: "Другой".into(),
            },
        )
        .unwrap();
    let other = next
        .chats
        .iter()
        .find(|c| c.project != project)
        .unwrap()
        .id
        .clone();
    assert!(s
        .apply(
            3,
            MoveChat {
                id: other,
                group: Some(group.clone())
            }
        )
        .is_err());
    let copy = s.backup().unwrap().remove(0);
    let removed = s.apply(3, RemoveGroup { id: group.clone() }).unwrap();
    assert!(removed
        .chats
        .iter()
        .any(|c| c.id == chat && c.group.is_none()));
    s.restore(&copy.id, removed.revision).unwrap();
    assert!(s
        .workspace()
        .unwrap()
        .chats
        .iter()
        .any(|c| c.id == chat && c.group.as_ref() == Some(&group)));
}

#[test]
fn deletion_removes_owned_rows_and_preserves_other_chats_and_profiles() {
    let (_dir, store) = fixture();
    let db = store.open().unwrap();
    db.execute_batch(
        "INSERT INTO profile_logins VALUES('codex','test');
        INSERT INTO access VALUES('first','codex');
        INSERT INTO context_blocks VALUES('first','codex');
        INSERT INTO chat_folders VALUES('group','first','named');
        INSERT INTO chats(id,project,title,archived) VALUES('keep','first','archived',1);
        INSERT INTO chat_locations VALUES('first','group');
        INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
          VALUES(1,'first','codex','test','hello','','saved','done','',1,'first'),
                (2,'first','codex','test','other','','survives','done','',2,'keep');
        INSERT INTO turn_details VALUES(1,2,3,'[]');
        INSERT INTO archived_sessions VALUES('first','codex','test','old',1);
        INSERT INTO chat_sessions VALUES('first','codex','test','mutable',1);
        INSERT INTO operations VALUES('op',1);",
    )
    .unwrap();
    assert!(store.apply(10, DeleteChat { id: "first".into() }).is_err());
    let saved = store.apply(0, DeleteChat { id: "first".into() }).unwrap();
    assert_eq!(saved.chats.len(), 1);
    assert!(saved.chats[0].archived);
    assert_eq!(store.history("keep").unwrap()[0].answer, "survives");
    for table in [
        "operations",
        "turn_details",
        "chat_sessions",
        "archived_sessions",
        "chat_locations",
    ] {
        assert!(!db
            .prepare(&format!("SELECT 1 FROM {table}"))
            .unwrap()
            .exists([])
            .unwrap());
    }
    let fresh = store
        .apply(1, DeleteProject { id: "first".into() })
        .unwrap();
    assert_eq!(fresh.projects.len(), 1);
    assert_ne!(fresh.projects[0].id, "first");
    assert_eq!(fresh.chats.len(), 1);
    assert_eq!(fresh.chats[0].turns, 0);
    assert_eq!(fresh.profiles.len(), 1);
    assert!(db
        .prepare("SELECT 1 FROM profile_logins")
        .unwrap()
        .exists([])
        .unwrap());
    assert!(!db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .exists([])
        .unwrap());
}
