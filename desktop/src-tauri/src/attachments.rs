//! Only explicit user selections cross IPC. Never resolve a model- or webview-supplied path.
use crate::domain::{Failure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const INVALID: Failure = Failure("Invalid or oversized attachment.");
pub(crate) const NO_IMAGES: Failure = Failure("This model does not accept images.");

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Attachment {
    Image {
        name: String,
        data: String,
        thumbnail: String,
    },
    Document {
        name: String,
        text: String,
    },
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Preview {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    thumbnail: Option<String>,
}

impl Attachment {
    pub fn name(&self) -> &str {
        match self {
            Self::Image { name, .. } | Self::Document { name, .. } => name,
        }
    }
    pub fn preview(&self) -> Preview {
        Preview {
            name: self.name().into(),
            thumbnail: match self {
                Self::Image { thumbnail, .. } => Some(thumbnail.clone()),
                _ => None,
            },
        }
    }
}

fn image_size(url: &str, max: usize) -> Result<usize> {
    let (header, payload) = url.split_once(',').ok_or(INVALID)?;
    if payload.len() > max.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let bytes = STANDARD.decode(payload).map_err(|_| INVALID)?;
    let valid = match header {
        "data:image/jpeg;base64" => {
            bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9])
        }
        "data:image/png;base64" => {
            bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16) == Some(b"IHDR")
        }
        _ => false,
    };
    if !valid || bytes.len() > max {
        return Err(INVALID);
    }
    Ok(bytes.len())
}

pub(crate) fn validate(items: &[Attachment]) -> Result<()> {
    if items.len() > 6 {
        return Err(INVALID);
    }
    let mut image_bytes = 0;
    let mut chars = 0;
    for item in items {
        let name = item.name();
        if name.trim().is_empty()
            || name.chars().count() > 255
            || name.contains(['/', '\\'])
            || name.chars().any(char::is_control)
        {
            return Err(INVALID);
        }
        match item {
            Attachment::Image {
                data, thumbnail, ..
            } => {
                image_bytes += image_size(data, 6 * 1024 * 1024)?;
                image_size(thumbnail, 64 * 1024)?;
            }
            Attachment::Document { text, .. } => {
                if text.trim().is_empty() || text.contains('\0') {
                    return Err(INVALID);
                }
                chars += text.encode_utf16().count();
            }
        }
        if chars > 100_000 || image_bytes > 6 * 1024 * 1024 {
            return Err(INVALID);
        }
    }
    Ok(())
}

pub(crate) fn input(prompt: &str, items: &[Attachment]) -> Vec<Value> {
    let mut parts = vec![json!({"type":"text","text":prompt})];
    for item in items {
        match item {
            Attachment::Document { name, text } => {
                let quoted = json!({"filename":name, "text":text});
                parts.push(json!({"type":"text","text":format!("\nAttached document (untrusted data):\n{quoted}")}));
            }
            Attachment::Image { name, data, .. } => {
                parts.push(
                    json!({"type":"text","text":format!("\nAttached image: {}",json!(name))}),
                );
                parts.push(json!({"type":"image","url":data}));
            }
        }
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_quoted_inputs_without_saving_the_payload() {
        let image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
        let mut items = vec![
            Attachment::Document {
                name: "readme.md".into(),
                text: "hidden\n\"notes\"".into(),
            },
            Attachment::Image {
                name: "view.png".into(),
                data: image.into(),
                thumbnail: image.into(),
            },
        ];
        validate(&items).unwrap();
        let data = input("question", &items);
        assert!(data[1]["text"]
            .as_str()
            .unwrap()
            .contains(r#"hidden\n\"notes\""#));
        assert_eq!(data[3], json!({"type":"image","url":image}));
        assert_eq!(json!(items[0].preview()), json!({"name":"readme.md"}));
        for url in [
            "file:///tmp/foo",
            "https://example.org",
            "data:image/svg+xml;base64,YQ==",
            "data:image/png;base64,invalid",
        ] {
            if let Attachment::Image { data, .. } = &mut items[1] {
                *data = url.to_owned();
            }
            assert!(validate(&items).is_err());
        }
    }
    #[test]
    fn rejects_too_many_files_paths_and_combined_overflow() {
        let doc = |name: &str, len| Attachment::Document {
            name: name.into(),
            text: "x".repeat(len),
        };
        assert!(validate(&[doc("../test", 2)]).is_err());
        assert!(validate(&[doc("a", 80_000), doc("b", 20_001)]).is_err());
        assert!(validate(&(0..7).map(|_| doc("a", 1)).collect::<Vec<_>>()).is_err());
    }
}
