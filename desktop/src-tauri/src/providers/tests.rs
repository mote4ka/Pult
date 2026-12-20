use super::*;

#[test]
fn codex_requires_included_usage_and_checks_all_windows() {
    let auth = json!({"userId":"a","account":{"email":"a@example.org","type":"chatgpt","planType":"plus"}});
    let mut usage = json!({"ordinaryUsageAllowed":true,"accountId":"first","rateLimitsByLimitId":{"codex":{
        "primary":{"usedPercent":37,"windowDurationMins":300},"secondary":{"usedPercent":50,"windowDurationMins":10080}}}});
    let a = codex::account(&auth, &usage);
    assert!(a.ready);
    assert_eq!(a.windows[0].left, 63.0);
    usage["accountId"] = json!("second");
    assert!(codex::account(&auth, &usage)
        .authorize(&a.identity)
        .is_err());
    usage["rateLimitsByLimitId"]["codex"]["secondary"]["usedPercent"] = json!(100);
    assert!(!codex::account(&auth, &usage).ready);
    assert!(!codex::account(&auth, &json!({})).ready);
    assert!(!codex::account(&json!({"account":{"type":"apiKey"}}), &usage).ready);
}

#[test]
fn missing_cli_is_a_serializable_status_without_sign_in() {
    let account = Account::missing_cli();
    let wire = serde_json::to_value(&account).unwrap();
    assert_eq!(wire["missingCli"].as_bool(), Some(true));
    assert_eq!(wire["ready"].as_bool(), Some(false));
    assert!(wire["login"].is_null());
    assert!(!account.reason.is_empty());
    assert!(!account.requires_login());
    assert!(account.authorize("").is_err());
}

#[test]
fn sign_in_is_not_a_repair_for_an_existing_account() {
    let mut account = Account::blocked(NO_USAGE);
    assert!(!account.requires_login());
    account.login = Some("codex login".into());
    assert!(account.requires_login());
    account.identity = "existing".into();
    assert!(!account.requires_login());
    account.ready = true;
    assert!(!account.requires_login());
}

#[test]
fn validate_model_and_effort_together() {
    let mut account = Account {
        models: codex::model_list(&json!({"data":[
            {"model":"main","displayName":"Visible","isDefault":true,"defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}]},
            {"model":"hidden","hidden":true}
        ]})),
        ..Account::default()
    };
    assert_eq!(account.models.len(), 1);
    let mut choice = Generation {
        model: "main".into(),
        effort: Some("medium".into()),
    };
    assert!(choice.check(&account).is_ok());
    choice.effort = Some("unknown".into());
    assert!(choice.check(&account).is_err());
    account.models.clear();
    assert!(choice.check(&account).is_err());
}
