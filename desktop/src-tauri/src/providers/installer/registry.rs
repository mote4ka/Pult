//! Resolve npm's stable channel. Only the version and signed digest cross the
//! trust boundary. The registry cannot provide download URLs or install scripts.
use super::{Package, Result, INVALID, NETWORK, VERSION};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1};
use semver::Version;
use serde_json::Value;
use std::time::Duration;

// Registry signing key from https://registry.npmjs.org/-/npm/v1/keys (SEC1 point).
// A new signing key requires a Pult update.
const KEY_ID: &str = "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U";
const KEY: &str =
    "BGOmGu1vvu2lD87zE63sx+mHMd3PhzimAnDRsmyWUgiav33e0GvLrgCrXSJFELUIhChEYQJhOZTDCYT/DpAzmto=";
const LIMIT: usize = 512 * 1024;

async fn metadata(tag: &str) -> Result<Value> {
    let mut response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| NETWORK)?
        .get(format!("https://registry.npmjs.org/@openai%2fcodex/{tag}"))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(INVALID);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID)
}

fn stable(value: &Value) -> Result<String> {
    let raw = value["version"].as_str().ok_or(INVALID)?;
    let v = Version::parse(raw).map_err(|_| INVALID)?;
    if value["name"] != "@openai/codex"
        || !v.pre.is_empty()
        || !v.build.is_empty()
        || v < Version::parse(VERSION).map_err(|_| INVALID)?
    {
        return Err(INVALID);
    }
    Ok(v.to_string())
}

pub(super) async fn latest() -> Result<String> {
    stable(&metadata("latest").await?)
}

fn verify(value: &Value, release: &str) -> Result<String> {
    if value["name"] != "@openai/codex" || value["version"] != release {
        return Err(INVALID);
    }
    let dist = &value["dist"];
    let digest = dist["integrity"]
        .as_str()
        .and_then(|v| v.strip_prefix("sha512-"))
        .ok_or(INVALID)?;
    if STANDARD.decode(digest).map_err(|_| INVALID)?.len() != 64 {
        return Err(INVALID);
    }
    let key = UnparsedPublicKey::new(
        &ECDSA_P256_SHA256_ASN1,
        STANDARD.decode(KEY).map_err(|_| INVALID)?,
    );
    let payload = format!("@openai/codex@{release}:sha512-{digest}");
    let signed = dist["signatures"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .any(|entry| {
            entry["keyid"] == KEY_ID
                && entry["sig"]
                    .as_str()
                    .and_then(|s| STANDARD.decode(s).ok())
                    .is_some_and(|sig| key.verify(payload.as_bytes(), &sig).is_ok())
        });
    if !signed {
        return Err(INVALID);
    }
    Ok(digest.into())
}

pub(super) async fn resolve(mut pkg: Package, version: &str) -> Result<Package> {
    if version != latest().await? {
        return Err(super::CHANGED);
    }
    let release = format!("{version}-{}", pkg.variant);
    let digest = verify(&metadata(&release).await?, &release)?;
    if version == VERSION && digest != pkg.integrity {
        return Err(INVALID);
    }
    pkg.version = version.into();
    pkg.integrity = digest;
    Ok(pkg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_stable_codex_releases_from_the_supported_line_or_newer() {
        for version in ["0.179.0", "0.181.0-beta.1", "1.2.3+build", "../latest", ""] {
            assert!(stable(&json!({"name":"@openai/codex","version":version})).is_err());
        }
        assert_eq!(
            stable(&json!({"name":"@openai/codex","version":VERSION})).unwrap(),
            VERSION
        );
    }

    #[test]
    fn registry_signature_binds_platform_version_package_and_hash() {
        let version = "0.180.0-win32-x64";
        let digest = "d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==";
        let mut metadata = json!({"name":"@openai/codex", "version":version, "dist":{
            "integrity":format!("sha512-{digest}"), "signatures":[{"keyid":"old"},
            {"keyid":KEY_ID,"sig":"MEYCIQDrGOdQVJFNNWIp2OPgpzlmlWVXz0wfCk5RTkDKqDkMxAIhAI0s8/CQzok3KD62sFsZz7ikDn1XKoj3tZt24XTMpOyN"}]}});
        assert_eq!(verify(&metadata, version).unwrap(), digest);
        assert!(verify(&metadata, "0.180.0-linux-x64").is_err());
        metadata["name"] = json!("another-package");
        assert!(verify(&metadata, version).is_err());
        metadata["name"] = json!("@openai/codex");
        metadata["dist"]["integrity"] = json!(format!("sha512-{}", STANDARD.encode([0; 64])));
        assert!(verify(&metadata, version).is_err());
    }
}
