//! Opt-in end-to-end test. Only synthetic strings are sent. Never copy CLI credentials.
use super::*;
use rusqlite::{Connection, OpenFlags};

#[tokio::test]
#[ignore = "Uses three requests across two real, enabled Codex accounts"]
async fn two_profile_handoff() {
    let root = std::path::PathBuf::from(
        std::env::var_os("PULT_HANDOFF_DATA")
            .expect("Set PULT_HANDOFF_DATA to an existing Pult data directory"),
    );
    let dir = tempfile::tempdir().unwrap();
    let db = Store {
        file: dir.path().join("test.sqlite"),
        source: dir.path().join("unused"),
    };
    let real = Connection::open_with_flags(
        root.join("desktop.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let ids = real
        .prepare(
            "SELECT id FROM profiles WHERE provider='codex' AND enabled=1 ORDER BY id='codex' DESC",
        )
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert!(
        ids.len() == 2 && ids[0] == "codex",
        "Expected the default profile and one enabled secondary profile"
    );
    db.open()
        .unwrap()
        .execute(
            "INSERT INTO profiles(id,name,provider,enabled) VALUES(?1,'B','codex',1)",
            [&ids[1]],
        )
        .unwrap();
    let mut profiles = vec![];
    for id in &ids {
        let p = db
            .workspace()
            .unwrap()
            .profiles
            .into_iter()
            .find(|p| &p.id == id)
            .unwrap();
        let cfg = Config::new(&p, &root).unwrap();
        let status = inspect(&cfg).await.unwrap();
        assert!(
            status.ready,
            "Profile {} unavailable: {}",
            profiles.len() + 1,
            status.reason
        );
        assert!(
            !real
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM profile_logins WHERE profile=?1 AND identity<>?2)",
                    params![id, status.identity],
                    |r| r.get::<_, bool>(0)
                )
                .unwrap(),
            "Login changed"
        );
        profiles.push((cfg, status));
    }
    drop(real);
    let a = &profiles[0].1;
    let b = &profiles[1].1;
    assert!(
        a.identity != b.identity
            && (a.user.is_empty() || b.user.is_empty() || !a.user.eq_ignore_ascii_case(&b.user)),
        "Need two distinct accounts"
    );
    let model = a
        .models
        .iter()
        .find(|m| m.default && b.models.iter().any(|other| m.id == other.id))
        .or_else(|| {
            a.models
                .iter()
                .find(|m| b.models.iter().any(|other| m.id == other.id))
        })
        .expect("No shared model");
    let generation = Generation {
        service_tier: None,
        model: model.id.clone(),
        effort: model
            .efforts
            .iter()
            .find(|e| e.as_str() == "low")
            .cloned()
            .or_else(|| model.preferred.clone()),
    };
    generation.check(b).unwrap();
    println!(
        "Two distinct accounts ready, CLI {} shared model {}",
        a.version, model.id
    );
    let tag = || uuid::Uuid::new_v4().simple().to_string()[..10].to_owned();
    let (shared, private, receipt) = (tag(), tag(), tag());
    let grants = Approvals::default();
    let mut sessions = Vec::new();
    for (i, index) in [0, 1, 0].into_iter().enumerate() {
        let (cfg, status) = &profiles[index];
        let revision = db.workspace().unwrap().revision;
        let choice = Selection {
            project: "first".into(),
            profile: ids[index].clone(),
            identity: status.identity.clone(),
            version: status.version.clone(),
            revision,
            remember: false,
            memory: None,
        };
        db.select_verified(&choice, status).unwrap();
        grants.revoke("first").unwrap();
        let history = db.history("first").unwrap();
        let (text,context,expected)=match i {
            0=>(format!("Remember two test labels. Shared={shared}. Private={private}. Reply only OK."),String::new(),"OK".to_string()),
            1=>(format!("Read the quoted context. Your Receipt={receipt}. Reply exactly Shared|Private|Receipt using the corresponding values only. Substitute NONE for any missing value, no spaces."),format!("Вы: {}\nОтвет: {}",history[0].text.replace(&format!(" Private={private}."),""),history[0].answer),format!("{shared}|NONE|{receipt}")),
            _=>("Use the original test labels from our first exchange and the Receipt from the quoted background. Reply only with the values of Shared|Private|Receipt separated by pipes, no spaces.".into(),format!("Вы: {}\nОтвет: {}",history[1].text,history[1].answer),format!("{shared}|{private}|{receipt}")),
        };
        let mut r = Request {
            personal: false,
            helper: None,
            subagents: false,
            max_subagents: None,
            project: "first".into(),
            chat: "first".into(),
            generation: generation.clone(),
            profile: ids[index].clone(),
            revision,
            identity: status.identity.clone(),
            version: status.version.clone(),
            operation: uuid::Uuid::new_v4().to_string(),
            context,
            text,
            attachments: vec![],
            approval: None,
            review: None,
            fresh: false,
        };
        if !r.context.is_empty() {
            r.approval = Some(
                grants
                    .issue(
                        &db,
                        Review {
                            project: r.project.clone(),
                            chat: r.chat.clone(),
                            profile: r.profile.clone(),
                            identity: r.identity.clone(),
                            version: r.version.clone(),
                            fresh: false,
                            context: r.context.clone(),
                            memory: None,
                            shared: vec![],
                            revision,
                            stamp: None,
                        },
                    )
                    .unwrap(),
            );
            r.authorize_context(&grants).unwrap();
        }
        let prompt = r.prompt().unwrap();
        assert!(i == 0 || !prompt.contains(&private));
        let cursor = db.cursor(&r).unwrap();
        assert!(if i == 2 {
            cursor.as_ref() == sessions.first()
        } else {
            cursor.is_none()
        });
        let mut client = Client::connect(cfg, &status.servers, true, cursor.as_deref())
            .await
            .unwrap();
        client.status.authorize(&r.identity).unwrap();
        generation.check(&client.status).unwrap();
        let id = db.begin(&r).unwrap();
        let mut progress = Progress::default();
        let start = std::time::Instant::now();
        let result = timeout(
            Duration::from_secs(120),
            client.chat(
                cfg,
                cursor.as_deref(),
                &prompt,
                &generation,
                &mut progress,
                &Channel::new(|_| Ok(())),
            ),
        )
        .await
        .unwrap();
        let elapsed = start.elapsed().as_millis() as i64;
        client.close(result.is_err()).await;
        db.complete(id, &result, &progress, elapsed).unwrap();
        let (answer, session) = result.unwrap();
        println!(
            "Turn {} resumed={} elapsed_ms={} tokens={:?} exact_answer={}",
            i + 1,
            cursor.is_some(),
            elapsed,
            progress.tokens,
            answer.trim() == expected
        );
        assert!(
            answer.trim() == expected,
            "Unexpected response format or missing context"
        );
        if i == 1 {
            assert!(session != sessions[0])
        }
        sessions.push(session);
    }
    assert!(sessions[0] == sessions[2]);
    assert_eq!(db.history("first").unwrap().len(), 3);
}
