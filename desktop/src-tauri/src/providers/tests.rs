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
fn claude_requires_first_party_login_and_real_usage() {
    let mut auth = json!({"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"a@example.org","subscriptionType":"Max"});
    let mut a = claude::account(&auth);
    assert!(!a.ready);
    claude::limits(
        &mut a,
        &json!({"rate_limits_available":true,"rate_limits":{"five_hour":{
        "utilization":12.5,"resets_at":"2099-01-01T00:00:00Z"},"seven_day":null}}),
    );
    assert!(a.ready);
    assert_eq!(a.windows[0].left, 87.5);
    assert!(a.windows[0].reset.unwrap() > now());
    auth["apiProvider"] = json!("bedrock");
    assert!(claude::account(&auth).identity.is_empty());
}

#[test]
fn missing_cli_is_a_serializable_status_without_sign_in() {
    for name in ["codex", "claude"] {
        let account = Account::missing_cli(name);
        let wire = serde_json::to_value(&account).unwrap();
        assert_eq!(wire["missingCli"].as_bool(), Some(true));
        assert_eq!(wire["ready"].as_bool(), Some(false));
        assert!(wire["login"].is_null());
        assert!(!account.reason.is_empty());
        assert!(!account.requires_login());
        assert!(account.authorize("").is_err());
    }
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
