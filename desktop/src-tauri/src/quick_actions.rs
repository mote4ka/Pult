//! Machine-local project shortcuts. A proposal can only save a recipe. Only the
//! desktop UI can start an accepted recipe, by opaque id, with fresh grants.
use crate::{
    chat::Runtime,
    domain::{Failure, FolderLink, Result},
    files::{allowed, FileArea},
    permissions::{Mode, Right},
    providers::{checks, digest, Account, Event, Progress},
    storage::{linked_roots, Store},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{ipc::Channel, State};
use uuid::Uuid;

pub(crate) const RULES: &str = "When suggest_project_action is available, proactively propose a useful reusable shortcut for a recurring project test, build or validation you have verified. Only the parent may suggest. Use the actual relative directory and check ids, with a concise title in the user's language. Successful pult-checks batches are already proposed by Pult. Never propose publishing, installation, secrets or one-off tasks. A suggestion is not permission to run it.";
const INVALID: Failure = Failure("Invalid or outdated quick action. Check the project and folder.");
const FULL: Failure = Failure("Quick action limit reached.");
const NO_TASK: Failure = Failure("A prerequisite did not succeed. Nothing was run.");

fn first() -> usize {
    1
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Recipe {
    title: String,
    #[serde(default = "first")]
    folder: usize,
    cwd: String,
    checks: Vec<String>,
}

impl Recipe {
    fn validate(&self, roots: &[FolderLink]) -> Result<()> {
        if self.folder == 0
            || self.folder > roots.len()
            || self.title.trim().is_empty()
            || self.title.chars().count() > 72
            || !crate::project_tools::visible(&self.title)
            || !crate::project_tools::visible(&self.cwd)
            || self.cwd.len() > 512
            || !(self.cwd == "." || self.cwd.split('/').all(allowed))
            || !(1..=6).contains(&self.checks.len())
            || self.checks.iter().enumerate().any(|(i, name)| {
                !checks::LOCAL.contains(&name.as_str()) || self.checks[..i].contains(name)
            })
        {
            return Err(INVALID);
        }
        Ok(())
    }

    fn key(&self) -> String {
        digest(&json!([self.folder, self.cwd, self.checks]).to_string())
    }
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    pending: bool,
    recipe: Recipe,
}

#[derive(Default, Serialize, Deserialize)]
struct Book {
    automatic: bool,
    items: Vec<Entry>,
    dismissed: Vec<String>,
}

impl Book {
    fn add(&mut self, recipe: Recipe, manual: bool) -> Result<()> {
        let key = recipe.key();
        if let Some(item) = self.items.iter_mut().find(|e| e.recipe.key() == key) {
            if manual {
                item.pending = false;
                item.recipe.title = recipe.title;
            }
            return Ok(());
        }
        if !manual && self.dismissed.contains(&key) {
            return Ok(());
        }
        if self.items.len() >= 64
            || (!manual && self.items.iter().filter(|e| e.pending).count() >= 8)
        {
            return Err(FULL);
        }
        self.items.push(Entry {
            id: Uuid::new_v4().to_string(),
            pending: !manual && !self.automatic,
            recipe,
        });
        Ok(())
    }

    fn ready(&self, id: &str) -> Result<Recipe> {
        self.items
            .iter()
            .find(|e| e.id == id && !e.pending)
            .map(|e| e.recipe.clone())
            .ok_or(INVALID)
    }
}

// Include paths, order and filesystem identities. A re-linked root cannot
// silently inherit another directory's shortcuts or opt-in.
fn scope(project: &str, roots: &[FolderLink]) -> String {
    let folders: Vec<_> = roots.iter().map(|r| (&r.path, &r.fingerprint)).collect();
    digest(&json!([project, folders]).to_string())
}

fn book(
    store: &Store,
    key: &str,
    update: Option<impl FnOnce(&mut Book) -> Result<()>>,
) -> Result<Book> {
    let path = store.file.with_extension("actions");
    if update.is_none() && !path.exists() {
        return Ok(Book::default());
    }
    let mut db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS actions(scope TEXT PRIMARY KEY, payload TEXT NOT NULL)",
    )?;
    let tx = db.transaction_with_behavior(if update.is_some() {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    })?;
    let raw: Option<String> = tx
        .query_row("SELECT payload FROM actions WHERE scope=?1", [key], |r| {
            r.get(0)
        })
        .optional()?;
    let mut items: Book = match raw {
        None => Book::default(),
        Some(s) => serde_json::from_str(&s).map_err(|_| INVALID)?,
    };
    if let Some(edit) = update {
        edit(&mut items)?;
        tx.execute(
            "INSERT OR REPLACE INTO actions VALUES(?1,?2)",
            params![key, json!(items).to_string()],
        )?;
    }
    tx.commit()?;
    Ok(items)
}

fn list(store: &Store, key: &str) -> Result<Book> {
    book(store, key, None::<fn(&mut Book) -> Result<()>>)
}

pub(crate) fn suggest(area: &FileArea, args: Value) -> Result<&'static str> {
    let recipe: Recipe = serde_json::from_value(args).map_err(|_| INVALID)?;
    let grant = &area.grant;
    recipe.validate(&grant.roots)?;
    checks::check_access(area)?;
    let rules = grant.check(&grant.store.open()?)?;
    if grant.operation.is_empty()
        || recipe.checks.iter().any(|name| {
            let required: &[Right] = if name == "pytest" {
                &[Right::Terminal]
            } else {
                &[Right::Build, Right::Read, Right::Write]
            };
            required
                .iter()
                .any(|r| !matches!(rules.get(r), Some(Mode::Allow | Mode::Ask)))
        })
    {
        return Err(INVALID);
    }
    book(
        &grant.store,
        &scope(&grant.project, &grant.roots),
        Some(|b: &mut Book| b.add(recipe, false)),
    )?;
    Ok("Suggestion processed. Existing or dismissed actions are unchanged. Nothing was run.")
}

// This fallback works on existing threads whose tool schema predates suggestions.
pub(crate) fn after_checks(area: &FileArea, args: &Value, report: &Value) {
    let Some(rows) = report["checks"].as_array() else {
        return;
    };
    let names = rows
        .iter()
        .filter_map(|row| row["check"].as_str())
        .collect::<Vec<_>>();
    if names.is_empty()
        || names.len() != rows.len()
        || names.iter().any(|n| !checks::LOCAL.contains(n))
    {
        return;
    }
    let mut title = names.join(" → ");
    if title.chars().count() > 72 {
        title = format!("{} + {}", names[0], names.len() - 1);
    }
    let _ = suggest(
        area,
        json!({"title":title,"checks":names,"cwd":args["cwd"],"folder":area.slot}),
    );
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Edit {
    List,
    Create { recipe: Value },
    Approve { id: String, always: bool },
    Remove { id: String },
    Ask,
}

fn apply(store: &Store, project: &str, expected: Option<String>, edit: Edit) -> Result<Value> {
    let _active = store.activity(false)?;
    let roots = linked_roots(&store.open()?, project)?;
    if roots.is_empty() {
        return Err(INVALID);
    }
    let key = scope(project, &roots);
    let result = if matches!(edit, Edit::List) {
        list(store, &key)?
    } else {
        if expected.as_ref() != Some(&key) {
            return Err(INVALID);
        }
        book(
            store,
            &key,
            Some(|b: &mut Book| {
                match edit {
                    Edit::List => unreachable!(),
                    Edit::Create { recipe } => {
                        let recipe: Recipe = serde_json::from_value(recipe).map_err(|_| INVALID)?;
                        recipe.validate(&roots)?;
                        b.add(recipe, true)?;
                    }
                    Edit::Approve { id, always } => {
                        let e = b
                            .items
                            .iter_mut()
                            .find(|e| e.id == id && e.pending)
                            .ok_or(INVALID)?;
                        e.recipe.validate(&roots)?;
                        e.pending = false;
                        b.automatic |= always;
                    }
                    Edit::Remove { id } => {
                        let index = b.items.iter().position(|e| e.id == id).ok_or(INVALID)?;
                        let key = b.items.remove(index).recipe.key();
                        b.dismissed.retain(|v| v != &key);
                        b.dismissed.insert(0, key);
                        b.dismissed.truncate(128);
                    }
                    Edit::Ask => b.automatic = false,
                }
                Ok(())
            }),
        )?
    };
    Ok(
        json!({"scope":key,"items":result.items,"automatic":result.automatic,
        "roots":roots.iter().map(|root| &root.path).collect::<Vec<_>>(),
        "commands":checks::local_commands()}),
    )
}

#[tauri::command]
pub(crate) async fn quick_actions(
    state: State<'_, Store>,
    project: String,
    expected: Option<String>,
    edit: Edit,
) -> Result<Value> {
    crate::worker(state, move |store| apply(&store, &project, expected, edit)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Launch {
    project: String,
    profile: String,
    operation: String,
    id: String,
    scope: String,
    after: Vec<(String, String)>,
}

async fn run(
    store: &Store,
    runtime: &Runtime,
    request: Launch,
    stream: Channel<Event>,
) -> Result<Value> {
    let _active = store.activity(false)?;
    let Launch {
        project,
        profile,
        operation,
        id,
        scope: expected,
        after,
    } = request;
    if Uuid::parse_str(&operation).is_err() {
        return Err(INVALID);
    }
    let (_registration, stop) = runtime.register_quick(&project, &profile, &operation)?;
    let recipe = list(store, &expected)?.ready(&id)?;
    let mut area = store
        .file_area_at(&project, recipe.folder)?
        .ok_or(INVALID)?;
    recipe.validate(&area.grant.roots)?;
    if scope(&project, &area.grant.roots) != expected {
        return Err(INVALID);
    }
    if !after.is_empty() && !crate::completed_tasks(store, &project, &after)? {
        return Err(NO_TASK);
    }
    area.bind(&operation, &profile, runtime.prompts.clone());
    let mut progress = Progress {
        files: Some(area),
        checks: Some(checks::Delegate::new(
            checks::Helper::Direct,
            &runtime.assistants,
            &Account::default(),
            "",
            "",
        )?),
        ..Default::default()
    };
    let mut code = None;
    let args = json!({"program":"pult-checks",
        "cwd":recipe.cwd,"folder":recipe.folder,"args":recipe.checks});
    tokio::select! {
        biased;
        _ = stop => Err(crate::chat::STOP),
        batch = checks::batch(&mut progress, &args, &stream, &operation, &mut code) => {
            let report = batch?;
            Ok(json!({"ok":code == Some(0),"steps":report["checks"]}))
        }
    }
}

#[tauri::command]
pub(crate) async fn run_quick_action(
    state: State<'_, Store>,
    runtime: State<'_, Runtime>,
    request: Launch,
    stream: Channel<Event>,
) -> Result<Value> {
    run(&state, &runtime, request, stream).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{files::tests::fixture, permissions::Mode};

    fn plan(name: &str) -> Value {
        json!({"title":"Build","cwd":".","checks":[name]})
    }

    #[test]
    fn recipe_validation_matches_the_local_catalog() {
        let (_dir, store, _, project) = fixture();
        let roots = linked_roots(&store.open().unwrap(), &project).unwrap();
        assert_eq!(checks::local_commands().len(), checks::LOCAL.len());
        for v in [
            plan("git push"),
            plan("github:a/b:1:123"),
            plan("npm:publish"),
            json!({"title":"test","cwd":"../other","checks":["npm:test"]}),
            json!({"title":"test","cwd":".","checks":["npm:test","npm:test"]}),
            json!({"title":"test","folder":2,"cwd":".","checks":["npm:test"]}),
            json!({"title":"test","cwd":".","checks":["npm:test"],"shell":"echo"}),
        ] {
            assert!(
                serde_json::from_value::<Recipe>(v).map_or(true, |r| r.validate(&roots).is_err())
            );
        }
    }

    #[test]
    fn fallback_preserves_actual_order_and_excludes_remote_batches() {
        let (_dir, store, _, project) = fixture();
        let mut area = store.file_area(&project).unwrap().unwrap();
        area.bind("test", "codex", Default::default());
        let key = scope(&project, &area.grant.roots);
        let args = json!({"cwd":".","args":["npm:check","npm:test"]});
        let ids = [
            "npm:tauri:build",
            "cargo:release",
            "npm:build:web",
            "cargo:clippy",
            "cargo:check",
            "cargo:test",
        ];
        let report = json!({"checks":ids.map(|check|json!({"check":check}))});
        after_checks(&area, &args, &report);
        after_checks(&area, &args, &json!({"checks":[{"check":"github"}]}));
        let state = list(&store, &key).unwrap();
        assert_eq!(state.items.len(), 1);
        assert_eq!(state.items[0].recipe.checks, ids);
        assert!(state.items[0].pending);
    }

    #[tokio::test]
    async fn proposal_never_executes_and_always_only_allows_saving() {
        let (_dir, store, root, project) = fixture();
        std::fs::write(
            root.join("package.json"),
            r#"{"scripts":{"check":"node --version"}}"#,
        )
        .unwrap();
        let mut area = store.file_area(&project).unwrap().unwrap();
        area.bind("test", "codex", Default::default());
        let key = scope(&project, &area.grant.roots);
        let stream = || Channel::new(|_| Ok(()));
        let call = json!({"tool":"suggest_project_action","arguments":plan("npm:check")});
        assert_eq!(area.call(&call, &stream()).await.0["success"], true);
        after_checks(
            &area,
            &json!({"cwd":"."}),
            &json!({"checks":[{"check":"npm:check"}]}),
        );
        let state = list(&store, &key).unwrap();
        assert_eq!(state.items.len(), 1);
        let id = state.items[0].id.clone();
        let launch = || Launch {
            project: project.clone(),
            profile: "codex".into(),
            operation: Uuid::new_v4().to_string(),
            id: id.clone(),
            scope: key.clone(),
            after: vec![],
        };
        let runtime = Runtime::default();
        assert!(run(&store, &runtime, launch(), stream()).await.is_err());
        assert!(apply(
            &store,
            &project,
            Some("wrong".into()),
            Edit::Approve {
                id: id.clone(),
                always: true
            }
        )
        .is_err());
        let edit = |e| apply(&store, &project, Some(key.clone()), e).unwrap();
        edit(Edit::Approve {
            id: id.clone(),
            always: true,
        });
        suggest(&area, plan("npm:test")).unwrap();
        let state = list(&store, &key).unwrap();
        assert!(!state.items[1].pending);
        edit(Edit::Remove {
            id: state.items[1].id.clone(),
        });
        suggest(&area, plan("npm:test")).unwrap();
        assert_eq!(list(&store, &key).unwrap().items.len(), 1);
        edit(Edit::Ask);
        suggest(&area, plan("npm:build")).unwrap();
        assert!(list(&store, &key).unwrap().items[1].pending);
        let mut rules = crate::permissions::effective(&store.open().unwrap(), &project).unwrap();
        assert_eq!(rules[&Right::Build], Mode::Ask);
        rules.insert(Right::Build, Mode::Allow);
        store.change_rules(1, Some(&project), Some(&rules)).unwrap();
        let mut waiting = launch();
        waiting.after = vec![("other".into(), "missing".into())];
        assert!(run(&store, &runtime, waiting, stream()).await.is_err());
        let result = run(&store, &runtime, launch(), stream()).await.unwrap();
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["steps"][0]["exit"], 0);
        rules.insert(Right::Build, Mode::Deny);
        store.change_rules(2, Some(&project), Some(&rules)).unwrap();
        assert!(suggest(&area, plan("npm:check")).is_err());
        assert_eq!(
            run(&store, &runtime, launch(), stream()).await.unwrap()["ok"],
            false
        );
        assert!(store.workspace().unwrap().projects[0].turns == 0);
    }
}
