//! Independent, text-only Codex sessions. No parent cursor, tools or implicit transfer.
use super::*;

#[derive(Default)]
pub(crate) struct Consent(Approvals);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PlanStep {
    id: String,
    revision: i64,
}

impl PlanStep {
    // The local document's compare-and-swap is the claim. A restored document,
    // edited step or competing window must not be able to reuse this attempt.
    fn verify(&self, store: &Store, request: &Request) -> Result<()> {
        if self.id.is_empty() || self.revision < 0 || request.context.trim().is_empty() {
            return Err(STALE);
        }
        let body: String = store
            .open()?
            .query_row(
                "SELECT body FROM local_documents WHERE project=?1 AND section='agents'",
                [&request.project],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(STALE)?;
        let plan: serde_json::Value = serde_json::from_str(&body).map_err(|_| STALE)?;
        let step = plan["tasks"]
            .as_array()
            .and_then(|tasks| tasks.iter().find(|t| t["id"] == self.id))
            .ok_or(STALE)?;
        let attempt = step["attempts"]
            .as_array()
            .and_then(|items| items.last())
            .ok_or(STALE)?;
        let target = &step["model"];
        if plan["project"] != request.project
            || plan["revision"] != self.revision
            || step["state"] != "running"
            || attempt["state"] != "running"
            || attempt["revision"] != self.revision
            || attempt["operation"] != request.operation
            || &attempt["model"] != target
            || target["provider"] != "codex"
            || target["profile"] != request.profile
            || target["identity"] != request.identity
            || target["version"] != request.version
            || target["name"] != request.generation.model
            || target["effort"] != serde_json::json!(request.generation.effort)
        {
            return Err(STALE);
        }
        Ok(())
    }
}

fn check_plan_quota(account: &Account, now: i64) -> Result<()> {
    if account.windows.is_empty()
        || account.windows.iter().any(|w| {
            !(w.left > 0.0 && w.left <= 100.0) || w.reset.is_some_and(|reset| reset <= now)
        })
    {
        return Err(Failure("Обновите лимиты Codex перед запуском шага."));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn approve_consultation(
    state: State<'_, Store>,
    consent: State<'_, Consent>,
    review: Review,
) -> Result<String> {
    if !review.fresh || !review.shared.is_empty() {
        return Err(STALE);
    }
    let approvals = consent.0.clone();
    crate::worker(state, move |db| approvals.issue(&db, review)).await
}

pub(super) fn check(store: &Store, request: &Request) -> Result<()> {
    if !request.fresh
        || request.subagents
        || !request.attachments.is_empty()
        || request.text.trim().is_empty()
    {
        return Err(STALE);
    }
    let db = store.open()?;
    if !permitted(&db, &request.project, &request.profile, true)?
        || !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM chats c JOIN projects p ON c.project=p.id
         WHERE c.id=?1 AND p.id=?2 AND c.archived=0 AND
         ?3 BETWEEN max(p.policy,c.task_revision) AND (SELECT revision FROM workspace)
         AND NOT EXISTS(SELECT 1 FROM context_blocks WHERE project=p.id AND profile=?4)
         AND NOT EXISTS(SELECT 1 FROM profile_logins WHERE profile=?4 AND identity<>?5))",
            params![
                request.chat,
                request.project,
                request.revision,
                request.profile,
                request.identity
            ],
            |row| row.get::<_, bool>(0),
        )?
    {
        return Err(UNAVAILABLE);
    }
    if !request.context.is_empty() {
        request.review.as_ref().ok_or(STALE)?.check(&db)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn consult(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    consent: State<'_, Consent>,
    request: Request,
    stream: Channel<Event>,
    plan: Option<PlanStep>,
    plan_run: Option<String>,
) -> Result<String> {
    let _lease = match (&plan, plan_run) {
        (Some(_), Some(token)) => Some(runtime.plans.hold(&token, &request.project)?),
        (None, None) => None,
        _ => return Err(STALE),
    };
    run(&state, &runtime, &consent, request, stream, plan).await
}

async fn run(
    state: &Store,
    runtime: &Runtime,
    consent: &Consent,
    mut request: Request,
    stream: Channel<Event>,
    plan: Option<PlanStep>,
) -> Result<String> {
    let _activity = state.activity(false)?;
    if request.generation.service_tier.is_some() {
        return Err(STALE);
    }
    request.authorize_context(&consent.0)?;
    let prompt = request.prompt()?;
    check(state, &request)?;
    if let Some(step) = &plan {
        step.verify(state, &request)?;
    }
    let _profile = queue::profile_guard(state, &request.profile, false)?;
    let slot = format!("consult:{}", request.operation);
    let (_registration, mut stop) =
        runtime.register_chat(&slot, &request.profile, &request.operation)?;
    let mut cfg = state.login_config(&request.project, &request.profile)?;
    cfg.ephemeral = true;
    cfg.diagnostics = Some(stream.clone());
    let mut client = tokio::select! {
        biased;
        _ = &mut stop => return Err(STOP),
        result = connect_for_send(runtime, &cfg, &request, None) => result?,
    };
    let mut progress = Progress::default();
    let result = tokio::select! {
        biased;
        _ = &mut stop => Err(STOP),
        result = async {
            check(state, &request)?;
            if let Some(stamp) = request.review.as_ref().and_then(|v| v.stamp.clone()) {
                let project = request.project.clone();
                let db = state.clone();
                tauri::async_runtime::spawn_blocking(move || db.verify_repository(&project,&stamp))
                    .await.map_err(|_| STALE)??;
                check(state, &request)?;
            }
            if let Some(step) = &plan {
                step.verify(state, &request)?;
                check_plan_quota(&client.status, crate::providers::now())?;
            }
            progress.skills = client.skill_inputs(&cfg, &request.text).await?;
            client.chat(&cfg, None, &prompt, &request.generation, &mut progress, &stream).await
        } => result,
    };
    client.close(result.is_err()).await;
    sound::foreground(&state.file, result.is_ok());
    result.map(|(answer, _)| answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Change;

    fn running_plan(r: &Request) -> serde_json::Value {
        let target = serde_json::json!({"provider":"codex","name":r.generation.model,
            "effort":r.generation.effort,"profile":r.profile,"identity":r.identity,"version":r.version});
        serde_json::json!({"project":r.project,"revision":4,
            "tasks":[{"id":"B","model":target,"state":"running","attempts":[
                {"model":target,"operation":r.operation,"revision":4,"state":"running"}]}]})
    }

    // The test runner must supply its own isolated HOME and offline agent_fixture.
    #[tokio::test]
    #[ignore = "requires the isolated Mac CI fixture"]
    async fn offline_plan_step() {
        let root = std::path::PathBuf::from(std::env::var_os("PULT_PLAN_FIXTURE").unwrap());
        assert!(root.is_absolute() && root.join("codex").is_file());
        assert_eq!(std::env::var_os("PATH").unwrap(), root.as_os_str());
        assert_eq!(std::env::home_dir().unwrap(), root);
        let store = Store {
            file: root.join("plan.sqlite"),
            source: root.join("unused"),
        };
        std::fs::write(store.file.with_extension("sound"), r#""off""#).unwrap();
        let cfg = store.config("codex").unwrap();
        for marker in ["finish", "night-test", "plan-test"] {
            std::fs::write(cfg.cwd.join(marker), "").unwrap();
        }
        let account = inspect(&cfg).await.unwrap();
        assert!(account.ready);
        assert_eq!(account.version, "0.1.0");
        let runtime = Runtime::default();
        let consent = Consent::default();
        let mut r = super::super::tests::request();
        r.fresh = true;
        r.generation.effort = None;
        r.context = "chosen-plan-input".into();
        r.identity = account.identity.clone();
        r.version = account.version.clone();
        runtime
            .cache
            .lock()
            .unwrap()
            .insert(r.profile.clone(), account);
        let db = store.open().unwrap();
        db.execute(
            "INSERT INTO local_documents(project,section,version,body)
            VALUES('first','agents',1,?1)",
            [running_plan(&r).to_string()],
        )
        .unwrap();
        let review = Review {
            profile: r.profile.clone(),
            project: r.project.clone(),
            chat: r.chat.clone(),
            identity: r.identity.clone(),
            version: r.version.clone(),
            fresh: true,
            context: r.context.clone(),
            revision: r.revision,
            stamp: None,
            shared: vec![],
            memory: None,
        };
        r.approval = Some(consent.0.issue(&store, review).unwrap());
        let replay: Request = serde_json::from_value(serde_json::to_value(&r).unwrap()).unwrap();
        let step = || {
            Some(PlanStep {
                id: "B".into(),
                revision: 4,
            })
        };
        let stream = || Channel::new(|_| Ok(()));
        let answer = run(&store, &runtime, &consent, r, stream(), step())
            .await
            .unwrap();
        assert_eq!(answer, "offline result");
        assert!(run(&store, &runtime, &consent, replay, stream(), step())
            .await
            .is_err());
        assert!(store.history("first").unwrap().is_empty());
        let log = std::fs::read_to_string(cfg.cwd.join("starts.jsonl")).unwrap();
        assert_eq!(log.lines().count(), 1);
        assert!(log.contains("chosen-plan-input"));
    }

    #[test]
    fn plan_attempt_must_still_own_the_step_and_recipient() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        let mut r = super::super::tests::request();
        r.context = "Reviewed step".into();
        let step = PlanStep {
            id: "B".into(),
            revision: 4,
        };
        let mut plan = running_plan(&r);
        let db = store.open().unwrap();
        let save = |value: &serde_json::Value| {
            db.execute(
                "INSERT OR REPLACE INTO local_documents(project,section,version,body)
              VALUES('first','agents',1,?1)",
                [value.to_string()],
            )
            .unwrap();
        };
        assert!(step.verify(&store, &r).is_err());
        save(&plan);
        step.verify(&store, &r).unwrap();
        let original = r.identity.clone();
        r.identity = "different".into();
        assert!(step.verify(&store, &r).is_err());
        r.identity = original;
        plan["tasks"][0]["attempts"][0]["state"] = serde_json::json!("interrupted");
        save(&plan);
        assert!(step.verify(&store, &r).is_err());
        plan["tasks"][0]["attempts"][0]["state"] = serde_json::json!("running");
        plan["revision"] = serde_json::json!(5);
        save(&plan);
        assert!(step.verify(&store, &r).is_err());
    }

    #[test]
    fn plan_requires_known_and_unexpired_quota() {
        let mut account = Account::default();
        assert!(check_plan_quota(&account, 100).is_err());
        account.windows.push(crate::providers::Window {
            label: "week".into(),
            left: 1.0,
            reset: Some(110),
            duration_mins: None,
        });
        check_plan_quota(&account, 100).unwrap();
        assert!(check_plan_quota(&account, 110).is_err());
        account.windows[0].left = 0.0;
        assert!(check_plan_quota(&account, 100).is_err());
    }

    #[test]
    fn independent_sessions_must_be_fresh_and_cannot_reuse_parent_consent() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("db"),
            source: dir.path().join("source"),
        };
        let mut r = super::super::tests::request();
        assert!(check(&db, &r).is_err());
        r.fresh = true;
        check(&db, &r).unwrap();
        r.subagents = true;
        assert!(check(&db, &r).is_err());
        r.subagents = false;
        r.context = "Reviewed".into();
        assert!(check(&db, &r).is_err());
        let review = || Review {
            project: r.project.clone(),
            chat: r.chat.clone(),
            profile: r.profile.clone(),
            identity: r.identity.clone(),
            version: r.version.clone(),
            fresh: true,
            context: r.context.clone(),
            memory: None,
            shared: vec![],
            revision: r.revision,
            stamp: None,
        };
        let parent = Approvals::default();
        let consent = Consent::default();
        r.approval = Some(parent.issue(&db, review()).unwrap());
        let token = consent.0.issue(&db, review()).unwrap();
        assert!(r.authorize_context(&consent.0).is_err());
        r.approval = Some(token);
        r.authorize_context(&consent.0).unwrap();
        check(&db, &r).unwrap();
        assert!(r.authorize_context(&consent.0).is_err());
        let original = r.identity.clone();
        r.identity = "B".into();
        assert!(r.authorize_context(&consent.0).is_err());
        r.identity = original;
        db.apply(
            0,
            Change::Access {
                project: "first".into(),
                restricted: false,
                allowed: vec![],
                blocked: vec!["codex".into()],
            },
        )
        .unwrap();
        assert!(check(&db, &r).is_err());
    }
}
