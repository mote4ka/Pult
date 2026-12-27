use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use serde::Serialize;

#[derive(Clone, Serialize)]
pub(super) struct Entity {
    #[serde(rename = "type")]
    kind: &'static str,
    offset: usize,
    length: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

#[derive(Default)]
pub(super) struct Message {
    pub text: String,
    pub entities: Vec<Entity>,
    pub rows: Vec<Vec<(String, String)>>,
    units: usize,
}

impl From<&str> for Message {
    fn from(text: &str) -> Self {
        Self::from(text.to_owned())
    }
}
impl From<String> for Message {
    fn from(text: String) -> Self {
        Self {
            units: text.encode_utf16().count(),
            text,
            ..Self::default()
        }
    }
}

impl Message {
    pub fn heading(title: &str) -> Self {
        let mut m = Self::default();
        m.bold(title);
        m
    }
    pub fn button(&mut self, label: impl Into<String>, command: impl Into<String>) {
        self.rows.push(vec![(label.into(), command.into())]);
    }
    pub fn navigation(
        &mut self,
        l: super::Language,
        cmd: &str,
        start: usize,
        size: usize,
        more: bool,
    ) {
        let mut row = vec![];
        if start > 0 {
            row.push((
                l.t("← Назад", "← Back", "← 上一页").into(),
                format!("/{cmd}_{}", start.saturating_sub(size)),
            ));
        }
        if more {
            row.push((
                l.next().into(),
                format!("/{cmd}_{}", start.saturating_add(size)),
            ));
        }
        if !row.is_empty() {
            self.rows.push(row)
        }
    }
    pub fn plain(&mut self, text: &str) {
        self.units += text.encode_utf16().count();
        self.text.push_str(text);
    }
    pub fn bold(&mut self, text: &str) {
        let start = self.units;
        self.plain(text);
        self.span("bold", start, None);
    }
    fn span(&mut self, kind: &'static str, offset: usize, url: Option<String>) {
        if self.units > offset && self.entities.len() < 4096 {
            self.entities.push(Entity {
                kind,
                offset,
                length: self.units - offset,
                url,
            });
        }
    }

    // Only assistant answers are Markdown. Keep project names, prompts and raw
    // HTML literal. Telegram offsets count UTF-16 code units, not bytes.
    pub fn markdown(&mut self, source: &str) {
        let mut list = Vec::<Option<u64>>::new();
        let mut styles = Vec::new();
        let mut gap = 0;
        let mut pre = false;
        let options = Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
        for event in Parser::new_ext(source, options) {
            if gap > 0 && !matches!(event, Event::End(_)) {
                if !self.text.ends_with('\n') {
                    self.plain("\n");
                }
                if gap > 1 && !self.text.ends_with("\n\n") {
                    self.plain("\n");
                }
                gap = 0;
            }
            match event {
                Event::Start(Tag::List(start)) => {
                    if !list.is_empty() {
                        gap = 1;
                    }
                    list.push(start);
                }
                Event::Start(Tag::Item) => {
                    self.plain(&"  ".repeat(list.len().saturating_sub(1).min(10)));
                    if let Some(Some(n)) = list.last_mut() {
                        self.plain(&format!("{n}. "));
                        *n = n.saturating_add(1);
                    } else {
                        self.plain("• ");
                    }
                }
                Event::End(TagEnd::List(_)) => {
                    list.pop();
                    gap = if list.is_empty() { 2 } else { 1 };
                }
                Event::End(TagEnd::Item) => gap = 1,
                Event::Start(Tag::BlockQuote(_)) => self.plain("│ "),
                Event::Start(Tag::Heading { .. } | Tag::Strong) => styles.push(("bold", None)),
                Event::Start(Tag::Emphasis) => styles.push(("italic", None)),
                Event::Start(Tag::Strikethrough) => styles.push(("strikethrough", None)),
                Event::Start(Tag::Link { dest_url, .. }) => {
                    let url = reqwest::Url::parse(&dest_url)
                        .ok()
                        .filter(|url| {
                            matches!(url.scheme(), "https" | "http")
                                && url.has_host()
                                && url.as_str().len() <= 2048
                        })
                        .map(|url| url.to_string());
                    styles.push(("text_link", url));
                }
                Event::End(
                    tag @ (TagEnd::Strong
                    | TagEnd::Emphasis
                    | TagEnd::Strikethrough
                    | TagEnd::Link
                    | TagEnd::Heading(_)),
                ) => {
                    styles.pop();
                    if matches!(tag, TagEnd::Heading(_)) {
                        gap = 2;
                    }
                }
                Event::Start(Tag::CodeBlock(_)) => pre = true,
                Event::End(TagEnd::CodeBlock) => {
                    pre = false;
                    gap = 2;
                }
                Event::End(TagEnd::Paragraph | TagEnd::HtmlBlock) => {
                    gap = if list.is_empty() { 2 } else { 1 }
                }
                Event::Text(text) if pre => {
                    let start = self.units;
                    self.plain(&text);
                    self.span("pre", start, None);
                }
                Event::Text(text) | Event::Html(text) | Event::InlineHtml(text) => {
                    let start = self.units;
                    self.plain(&text);
                    for (i, (kind, url)) in styles.iter().enumerate() {
                        if (*kind != "text_link" || url.is_some())
                            && !styles[..i].iter().any(|(s, _)| s == kind)
                        {
                            self.span(kind, start, url.clone());
                        }
                    }
                }
                Event::Code(text) => {
                    let start = self.units;
                    self.plain(&text);
                    self.span("code", start, None);
                }
                Event::Rule => {
                    self.plain("────");
                    gap = 2;
                }
                Event::SoftBreak | Event::HardBreak => self.plain("\n"),
                Event::TaskListMarker(done) => self.plain(if done { "☑ " } else { "☐ " }),
                _ => (),
            }
        }
    }

    pub fn preview(&mut self, source: &str, budget: usize) {
        let limit = self.units + budget;
        self.markdown(source);
        self.truncate(limit);
    }

    // Split rendered text, including a code span crossing the page boundary.
    // The cursor is a UTF-8 byte offset into the complete rendered answer.
    pub fn page(&mut self, start: usize, budget: usize) -> Option<usize> {
        let tail = &self.text[start..];
        let mut length = 0;
        let end = tail.char_indices().find_map(|(i, ch)| {
            if length + ch.len_utf16() > budget {
                return Some(start + i);
            }
            length += ch.len_utf16();
            None
        });
        let offset = self.text[..start].encode_utf16().count();
        self.entities.retain_mut(|entity| {
            let from = entity.offset.max(offset);
            let until = (entity.offset + entity.length).min(offset + length);
            if from >= until {
                return false;
            }
            entity.offset = from - offset;
            entity.length = until - from;
            true
        });
        self.entities
            .sort_by_key(|e| (e.offset, std::cmp::Reverse(e.length)));
        self.entities.truncate(95);
        if let Some(i) = end {
            self.text.truncate(i);
        }
        self.text.drain(..start);
        self.units = length;
        end
    }

    pub fn truncate(&mut self, limit: usize) {
        if self.page(0, limit).is_some() {
            self.plain("…");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn headings_lists_links_and_code_use_telegram_offsets() {
        let mut m = Message::from("✅ Pult\n");
        m.markdown("### Аккаунты\n\n1. **Тест** & *🚀*\n2. [Help](https://example.org)\n\n- ~~old~~\n- `x < y`\n\n```rs\n**raw**\n```");
        assert_eq!(
            m.text,
            "✅ Pult\nАккаунты\n\n1. Тест & 🚀\n2. Help\n\n• old\n• x < y\n\n**raw**\n"
        );
        let u: Vec<_> = m.text.encode_utf16().collect();
        let spans = m
            .entities
            .iter()
            .map(|e| {
                (
                    e.kind,
                    String::from_utf16(&u[e.offset..e.offset + e.length]).unwrap(),
                )
            })
            .collect::<Vec<_>>();
        for (kind, label) in [
            ("bold", "Аккаунты"),
            ("bold", "Тест"),
            ("italic", "🚀"),
            ("text_link", "Help"),
            ("code", "x < y"),
            ("pre", "**raw**\n"),
        ] {
            assert!(spans.contains(&(kind, label.into())));
        }
    }

    #[test]
    fn ignores_unsafe_links_and_preserves_surrogate_pairs_across_pages() {
        let mut m = Message::default();
        m.markdown("[a](javascript:bad) `🚀🚀x`");
        let mut second = Message::default();
        second.markdown("[a](javascript:bad) `🚀🚀x`");
        let next = m.page(0, 5).unwrap();
        assert_eq!(m.text, "a 🚀");
        assert_eq!(m.entities.len(), 1);
        assert_eq!(m.entities[0].length, 2);
        second.page(next, 5);
        assert_eq!(second.text, "🚀x");
        assert_eq!(second.entities[0].offset, 0);
        assert_eq!(second.entities[0].length, 3);
    }
}
