use super::*;

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Language {
    #[default]
    Ru,
    En,
    #[serde(rename = "zh-CN")]
    Zh,
}

pub(super) const LANGUAGES: [(Language, &str, &str); 3] = [
    (Language::Ru, "Русский", "ru"),
    (Language::En, "English", "en"),
    (Language::Zh, "简体中文", "zh"),
];

impl Language {
    pub fn t(self, ru: &'static str, en: &'static str, zh: &'static str) -> &'static str {
        match self {
            Self::Ru => ru,
            Self::En => en,
            Self::Zh => zh,
        }
    }

    pub fn notice(self, name: &str) -> &'static str {
        NOTICES
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, [ru, en, zh])| self.t(ru, en, zh))
            .unwrap_or_default()
    }

    pub fn home(self) -> [[&'static str; 3]; 4] {
        [
            [
                self.t("📁 Проекты", "📁 Projects", "📁 项目"),
                self.t("💬 Чаты", "💬 Chats", "💬 聊天"),
                self.t("📖 История", "📖 History", "📖 历史"),
            ],
            [
                self.t("📊 Лимиты", "📊 Quotas", "📊 额度"),
                self.t("📋 Задачи", "📋 Tasks", "📋 任务"),
                self.t("🟢 Статус", "🟢 Status", "🟢 状态"),
            ],
            [
                self.t("⚙️ Настройки", "⚙️ Settings", "⚙️ 设置"),
                self.t("🌐 Язык", "🌐 Language", "🌐 语言"),
                self.t("❓ Помощь", "❓ Help", "❓ 帮助"),
            ],
            [
                self.t("👤 Аккаунт", "👤 Account", "👤 账号"),
                self.t("🧠 Модель", "🧠 Model", "🧠 模型"),
                self.t("👥 Субагенты", "👥 Subagents", "👥 子代理"),
            ],
        ]
    }
    pub fn next(self) -> &'static str {
        self.t("Далее →", "Next →", "下一页 →")
    }
    pub fn unavailable(self) -> &'static str {
        self.t(
            "Действие недоступно. Проверьте проект, права и аккаунт в Pult.",
            "Action unavailable. Check the project, permissions and account in Pult.",
            "操作不可用。请在 Pult 中检查项目、权限和账号。",
        )
    }
}

// Older Telegram keyboards can remain visible after changing the language.
// Match only complete button captions so ordinary prompts are never rewritten.
pub(super) fn shortcut(text: &str) -> &str {
    const COMMANDS: [&str; 12] = [
        "/projects",
        "/chats",
        "/history",
        "/limits",
        "/tasks",
        "/status",
        "/settings",
        "/language",
        "/help",
        "/account",
        "/model",
        "/subagents",
    ];
    for (lang, _, _) in LANGUAGES {
        if let Some(i) = lang.home().iter().flatten().position(|v| *v == text) {
            return COMMANDS[i];
        }
    }
    text
}
