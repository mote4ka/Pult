//! Independent, text-only Codex sessions. No parent cursor, tools or implicit transfer.
use super::*;

#[derive(Default)]
pub(crate) struct Consent(Approvals);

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
    mut request: Request,
    stream: Channel<Event>,
) -> Result<String> {
    let _activity = state.activity(false)?;
    if request.generation.service_tier.is_some() {
        return Err(STALE);
    }
    request.authorize_context(&consent.0)?;
    let prompt = request.prompt()?;
    check(&state, &request)?;
    let _profile = queue::profile_guard(&state, &request.profile, false)?;
    let slot = format!("consult:{}", request.operation);
    let (_registration, mut stop) =
        runtime.register_chat(&slot, &request.profile, &request.operation)?;
    let mut cfg = state.login_config(&request.project, &request.profile)?;
    cfg.ephemeral = true;
    cfg.diagnostics = Some(stream.clone());
    let mut client = tokio::select! {
        biased;
        _ = &mut stop => return Err(STOP),
        result = connect_for_send(&runtime, &cfg, &request, None) => result?,
    };
    let mut progress = Progress::default();
    let result = tokio::select! {
        biased;
        _ = &mut stop => Err(STOP),
        result = async {
            check(&state, &request)?;
            if let Some(stamp) = request.review.as_ref().and_then(|v| v.stamp.clone()) {
                let project = request.project.clone();
                crate::worker(state.clone(), move |db| db.verify_repository(&project,&stamp)).await?;
                check(&state, &request)?;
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
