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
