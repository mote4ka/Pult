//! DeepSeek Chat Completions. Deliberately exclude private reasoning.
use crate::domain::{Failure, Result};
use serde_json::{json, Value};

const INVALID: Failure = Failure("Unexpected response from DeepSeek.");

pub(crate) fn body(model: &str, text: &str) -> Value {
    json!({"model":model,"messages":[{"role":"user","content":text}],
      "thinking":{"type":"disabled"},"stream":false,"max_tokens":1024})
}

pub(crate) fn catalogue(data: &Value) -> Result<Vec<String>> {
    let mut models = vec![];
    for model in data["data"].as_array().ok_or(INVALID)? {
        if let Some(id) = model["id"].as_str().filter(|id| {
            !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        }) {
            if !models.iter().any(|m| m == id) {
                models.push(id.to_owned());
            }
        }
    }
    if models.is_empty() {
        return Err(INVALID);
    }
    Ok(models)
}

pub(crate) fn answer(data: &Value) -> Result<String> {
    let choice = &data["choices"][0];
    if choice["finish_reason"] == "length" {
        return Err(Failure("DeepSeek reached the response length limit."));
    }
    if choice["finish_reason"] != "stop" || choice["message"]["role"] != "assistant" {
        return Err(INVALID);
    }
    choice["message"]["content"]
        .as_str()
        .filter(|text| !text.trim().is_empty() && text.len() <= 64 * 1024)
        .map(str::to_owned)
        .ok_or(INVALID)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_listed_models_and_final_text_are_accepted() {
        let models = catalogue(
            &json!({"data":[{"id":"deepseek-x"},{"id":"deepseek-x"},{"id":"bad\nname"}]}),
        )
        .unwrap();
        assert_eq!(models, ["deepseek-x"]);
        assert!(catalogue(&json!({"data":[]})).is_err());
        let mut data = json!({"choices":[{"finish_reason":"stop","message":{"role":"assistant","reasoning_content":"private","content":"ok"}}]});
        assert_eq!(answer(&data).unwrap(), "ok");
        for invalid in ["length", "tool_calls", "content_filter"] {
            data["choices"][0]["finish_reason"] = json!(invalid);
            assert!(answer(&data).is_err());
        }
        assert_eq!(body("example", "test")["thinking"]["type"], "disabled");
    }
}
