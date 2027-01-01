//! ACP v1, one in-flight request plus zero or more server permission requests.
use super::{Connection, Input, ACCESS, AUTH, OFFLINE, PROTOCOL, STALE, TIMED_OUT};
use crate::{domain::Result, storage::Store};
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path, time::Duration};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    sync::mpsc::Receiver,
    time::{timeout, Instant},
};

const MAX_LINE: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Init,
    Open,
    Ready,
    Setting,
    Turn,
    Stopping,
}

pub(super) struct Client<'a> {
    req: &'a Connection,
    store: &'a Store,
    binding: String,
    stream: Channel<Value>,
    stage: Stage,
    seq: u64,
    id: String,
    options: Value,
    tickets: HashMap<String, (Value, String)>,
    bytes: usize,
}

fn packet(id: Value, choice: Option<String>) -> Value {
    let outcome = match choice {
        Some(id) => json!({"outcome":"selected","optionId":id}),
        None => json!({"outcome":"cancelled"}),
    };
    json!({"jsonrpc":"2.0","id":id,"result":{"outcome":outcome}})
}

fn choices(options: &Value, key: &str) -> Vec<(String, String)> {
    let mut list = Vec::new();
    if let Some(items) = options.as_array() {
        for item in items {
            if let Some(group) = item["options"].as_array() {
                list.extend(choices(&Value::Array(group.clone()), key));
            } else if let Some(v) = item["value"].as_str() {
                if key == "mode" && !matches!(v, "plan" | "default") {
                    continue;
                }
                list.push((v.into(), item["name"].as_str().unwrap_or(v).into()));
            }
        }
    }
    list
}

async fn write(out: &mut (impl AsyncWrite + Unpin), value: Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(&value).map_err(|_| PROTOCOL)?;
    bytes.push(b'\n');
    timeout(Duration::from_secs(8), out.write_all(&bytes))
        .await
        .map_err(|_| TIMED_OUT)?
        .map_err(|_| OFFLINE)
}

impl<'a> Client<'a> {
    pub(super) fn new(
        req: &'a Connection,
        store: &'a Store,
        binding: String,
        stream: Channel<Value>,
    ) -> Self {
        Self {
            req,
            store,
            binding,
            stream,
            stage: Stage::Init,
            seq: 0,
            id: String::new(),
            options: Value::Null,
            tickets: HashMap::new(),
            bytes: 0,
        }
    }

    fn emit(&self, v: Value) -> Result<()> {
        self.stream.send(v).map_err(|_| OFFLINE)
    }

    fn request(&mut self, stage: Stage, method: &str, params: Value) -> Value {
        self.seq += 1;
        self.stage = stage;
        json!({"jsonrpc":"2.0","id":self.seq,"method":method,"params":params})
    }
    fn check(&self) -> Result<()> {
        if self.req.validate(self.store)?.0 != self.binding {
            return Err(ACCESS);
        }
        Ok(())
    }
    fn picker(&self, key: &str) -> Option<&Value> {
        self.options.as_array()?.iter().find(|o| o["id"] == key)
    }
    fn settings(&self) -> Result<()> {
        let options: Vec<Value> = ["model", "thought_level", "mode"]
            .iter()
            .filter_map(|&id| {
                let o = self.picker(id)?;
                let values = choices(&o["options"], id);
                if values.is_empty() {
                    return None;
                }
                Some(json!({"key":id,"current":o["currentValue"],"values":values}))
            })
            .collect();
        self.emit(json!({"type":"settings","options":options}))
    }
    fn safe_mode(&self) -> bool {
        self.picker("mode")
            .is_none_or(|o| matches!(o["currentValue"].as_str(), Some("plan" | "default")))
    }

    fn permission(&mut self, id: Value, p: &Value) -> Result<Option<Value>> {
        let tool = &p["toolCall"];
        let detail = serde_json::to_string_pretty(tool).map_err(|_| PROTOCOL)?;
        let once = p["options"]
            .as_array()
            .and_then(|list| list.iter().find(|o| o["kind"] == "allow_once"))
            .and_then(|o| o["optionId"].as_str());
        if self.req.folder
            && self.stage == Stage::Turn
            && p["sessionId"] == self.id
            && detail.len() <= 32768
            && self.tickets.len() < 12
        {
            if let Some(option) = once {
                self.check()?;
                let ticket = uuid::Uuid::new_v4().to_string();
                self.emit(json!({"type":"permission","ticket":ticket,"title":tool["title"],"detail":detail}))?;
                self.tickets.insert(ticket, (id, option.into()));
                return Ok(None);
            }
        }
        self.emit(json!({"type":"denied"}))?;
        Ok(Some(packet(id, None)))
    }

    fn update(&mut self, p: &Value) -> Result<()> {
        let expected = if self.id.is_empty() {
            self.req.session.as_deref()
        } else {
            Some(self.id.as_str())
        };
        if expected.is_some() && p["sessionId"].as_str() != expected {
            return Ok(());
        }
        let u = &p["update"];
        match u["sessionUpdate"].as_str().unwrap_or("") {
            kind @ ("user_message_chunk" | "agent_message_chunk") => {
                if let Some(text) = u["content"]["text"].as_str() {
                    let user = kind == "user_message_chunk";
                    if user && self.stage != Stage::Open {
                        return Ok(());
                    }
                    self.bytes += text.len();
                    if self.bytes > 12 * 1024 * 1024 {
                        return Err(PROTOCOL);
                    }
                    self.emit(json!({"type":"text","user":user,"text":text}))?;
                }
            }
            "tool_call" | "tool_call_update" => {
                self.emit(json!({"type":"tool","id":u["toolCallId"],"title":u["title"],"status":u["status"]}))?;
            }
            "current_mode_update" => {
                if !matches!(u["currentModeId"].as_str(), Some("plan" | "default")) {
                    return Err(ACCESS);
                }
            }
            "config_option_update" if u["configOptions"].is_array() => {
                self.options = u["configOptions"].clone();
                if self.stage == Stage::Turn && !self.safe_mode() {
                    return Err(ACCESS);
                }
                self.settings()?;
            }
            _ => (),
        }
        Ok(())
    }

    fn incoming(&mut self, v: Value, cwd: &Path) -> Result<Option<Value>> {
        let p = &v["params"];
        if let Some(method) = v["method"].as_str() {
            if let Some(id) = v.get("id") {
                if method == "session/request_permission" {
                    return self.permission(id.clone(), p);
                }
                // Never provide client filesystem, terminal or other unexpected capabilities.
                return Ok(Some(
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported"}}),
                ));
            }
            if method == "session/update" {
                self.update(p)?
            }
            return Ok(None);
        }
        if v["id"].as_u64() != Some(self.seq) || self.stage == Stage::Ready {
            return Ok(None);
        }
        if !v["error"].is_null() {
            return Err(match v["error"]["code"].as_i64() {
                Some(-32000) => AUTH,
                Some(-32002) => STALE,
                _ => PROTOCOL,
            });
        }
        let r = &v["result"];
        match self.stage {
            Stage::Init => {
                if r["protocolVersion"] != 1 {
                    return Err(PROTOCOL);
                }
                let mut params = json!({"cwd":cwd,"mcpServers":[]});
                let method = if let Some(id) = &self.req.session {
                    if r["agentCapabilities"]["loadSession"] != true {
                        return Err(STALE);
                    }
                    params["sessionId"] = json!(id);
                    "session/load"
                } else {
                    "session/new"
                };
                return Ok(Some(self.request(Stage::Open, method, params)));
            }
            Stage::Open | Stage::Setting => {
                if self.stage == Stage::Open {
                    self.id = self
                        .req
                        .session
                        .clone()
                        .or_else(|| r["sessionId"].as_str().map(String::from))
                        .filter(|s| !s.is_empty() && s.len() <= 256)
                        .ok_or(PROTOCOL)?;
                }
                if r["configOptions"].is_array() {
                    self.options = r["configOptions"].clone();
                }
                // Legacy ACP clients can advertise a mode without a config picker.
                if self.picker("mode").is_none()
                    && !r["modes"].is_null()
                    && !matches!(
                        r["modes"]["currentModeId"].as_str(),
                        Some("plan" | "default")
                    )
                {
                    return Err(ACCESS);
                }
                if !self.safe_mode() {
                    if self.stage == Stage::Setting {
                        return Err(ACCESS);
                    }
                    return Ok(Some(self.request(
                        Stage::Setting,
                        "session/set_config_option",
                        json!({"sessionId":self.id,"configId":"mode","value":"default"}),
                    )));
                }
                self.settings()?;
                self.emit(json!({"type":"ready"}))?;
            }
            Stage::Turn | Stage::Stopping => {
                let reason = if self.stage == Stage::Stopping {
                    "cancelled"
                } else {
                    r["stopReason"].as_str().ok_or(PROTOCOL)?
                };
                self.tickets.clear();
                self.emit(json!({"type":"finished","reason":reason}))?;
            }
            Stage::Ready => (),
        }
        self.stage = Stage::Ready;
        Ok(None)
    }

    fn input(&mut self, input: Input) -> Result<Option<Value>> {
        let v = match input {
            Input::Prompt { text }
                if self.stage == Stage::Ready
                    && !text.trim().is_empty()
                    && text.chars().count() <= 32000 =>
            {
                self.check()?;
                if !self.safe_mode() {
                    return Err(ACCESS);
                }
                self.req
                    .remember(self.store, &self.binding, &self.id, &text)?;
                self.bytes = 0;
                self.request(
                    Stage::Turn,
                    "session/prompt",
                    json!({"sessionId":self.id,"prompt":[{"type":"text","text":text}]}),
                )
            }
            Input::Select { key, value }
                if self.stage == Stage::Ready
                    && matches!(key.as_str(), "model" | "mode" | "thought_level") =>
            {
                self.check()?;
                let option = self.picker(&key).ok_or(PROTOCOL)?;
                if !choices(&option["options"], &key)
                    .iter()
                    .any(|(v, _)| v == &value)
                {
                    return Err(PROTOCOL);
                }
                self.request(
                    Stage::Setting,
                    "session/set_config_option",
                    json!({"sessionId":self.id,"configId":key,"value":value}),
                )
            }
            Input::Respond { ticket, allow } => {
                let Some((id, option)) = self.tickets.remove(&ticket) else {
                    return Ok(None);
                };
                if allow {
                    self.check()?
                }
                packet(id, allow.then_some(option))
            }
            Input::Stop if self.stage == Stage::Turn => {
                self.stage = Stage::Stopping;
                json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":self.id}})
            }
            _ => return Ok(None),
        };
        Ok(Some(v))
    }

    pub(super) async fn run(
        &mut self,
        reader: impl AsyncRead + Unpin,
        mut out: impl AsyncWrite + Unpin,
        mut rx: Receiver<Input>,
        cwd: &Path,
    ) -> Result<()> {
        let mut reader = BufReader::new(reader);
        let mut line = Vec::new();
        let mut check = tokio::time::interval(Duration::from_secs(5));
        check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut last = Instant::now();
        write(
            &mut out,
            self.request(
                Stage::Init,
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"Pult","version":env!("CARGO_PKG_VERSION")}}),
            ),
        )
        .await?;
        loop {
            let mut bounded = (&mut reader).take((MAX_LINE - line.len()) as u64);
            let next = tokio::select! {
                biased;
                input=rx.recv()=>{
                    let Some(input)=input else {return Ok(())};
                    if matches!(input,Input::Close){return Ok(())}
                    last=Instant::now();
                    self.input(input)?
                }
                _=check.tick()=>{
                    self.check()?;
                    let limit=match self.stage {
                        Stage::Turn=>600,Stage::Stopping=>8,Stage::Ready=>continue,_=>60,
                    };
                    if last.elapsed()>Duration::from_secs(limit){return Err(TIMED_OUT)}
                    continue
                }
                n=bounded.read_until(b'\n',&mut line)=>{
                    if n.map_err(|_|OFFLINE)?==0 {return Err(OFFLINE)}
                    if line.len()>=MAX_LINE{return Err(PROTOCOL)}
                    if line.iter().all(u8::is_ascii_whitespace){line.clear();continue}
                    let value=serde_json::from_slice(&line).map_err(|_|PROTOCOL)?;
                    line.clear();
                    if self.stage!=Stage::Stopping{last=Instant::now();}
                    self.incoming(value,cwd)?
                }
            };
            if let Some(v) = next {
                let sent = (v["method"] == "session/prompt")
                    .then(|| v["params"]["prompt"][0]["text"].clone());
                write(&mut out, v).await?;
                if self.stage == Stage::Stopping {
                    for (_, (id, _)) in self.tickets.drain() {
                        write(&mut out, packet(id, None)).await?;
                    }
                }
                if let Some(text) = sent {
                    self.emit(json!({"type":"text","text":text,"user":true}))?;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Change;
    fn fixture() -> (tempfile::TempDir, Store, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let db = Store {
            file: dir.path().join("test.sqlite"),
            source: dir.path().join("legacy"),
        };
        let policy = db.workspace().unwrap().projects[0].policy;
        (
            dir,
            db,
            Connection {
                operation: "test".into(),
                project: "first".into(),
                policy,
                session: None,
                folder: false,
                consent: true,
            },
        )
    }

    #[test]
    fn restoring_requires_load_support_and_checks_legacy_modes() {
        let (dir, db, mut req) = fixture();
        req.session = Some("previous".into());
        let mut client = Client::new(&req, &db, "empty".into(), Channel::new(|_| Ok(())));
        let init = |load| json!({"id":0,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":load}}});
        assert!(client.incoming(init(false), dir.path()).is_err());
        let load = client.incoming(init(true), dir.path()).unwrap().unwrap();
        assert_eq!(load["method"], "session/load");
        assert_eq!(load["params"]["sessionId"], "previous");
        let reply = |mode: &str| json!({"id":1,"result":{"modes":{"currentModeId":mode}}});
        assert!(client.incoming(reply("unsafe"), dir.path()).is_err());
        assert!(client.incoming(reply("plan"), dir.path()).is_ok());
        let change = json!({"sessionId":"previous",
            "update":{"sessionUpdate":"current_mode_update","currentModeId":"unsafe"}});
        assert!(client.update(&change).is_err());
    }

    #[tokio::test]
    async fn handshake_select_prompt_and_cancel_without_credentials() {
        let (dir, db, req) = fixture();
        let mut client = Client::new(&req, &db, "empty".into(), Channel::new(|_| Ok(())));
        // A permission request from a linked folder may still await a UI decision.
        client
            .tickets
            .insert("pending".into(), (json!(8), "yes".into()));
        let (mut fake, reader) = tokio::io::duplex(8192);
        let (out, wire) = tokio::io::duplex(8192);
        let (tx, rx) = tokio::sync::mpsc::channel(10);
        let mock = async {
            let mut lines = BufReader::new(wire).lines();
            macro_rules! read {
                () => {
                    serde_json::from_str::<Value>(&lines.next_line().await.unwrap().unwrap())
                        .unwrap()
                };
            }
            assert_eq!(read!()["method"], "initialize");
            write(&mut fake, json!({"id":1,"result":{"protocolVersion":1}}))
                .await
                .unwrap();
            assert_eq!(read!()["method"], "session/new");
            write(&mut fake,json!({"id":2,"result":{"sessionId":"abc","configOptions":[{"id":"model","currentValue":"a","options":[{"name":"B","value":"b"}]}]}})).await.unwrap();
            // The barrier verifies the ready response was processed before a UI action.
            write(&mut fake, json!({"id":77,"method":"fs/read_text_file"}))
                .await
                .unwrap();
            assert_eq!(read!()["error"]["code"], -32601);
            tx.send(Input::Select {
                key: "model".into(),
                value: "b".into(),
            })
            .await
            .unwrap();
            assert_eq!(read!()["params"]["value"], "b");
            write(&mut fake, json!({"id":3,"result":{"configOptions":[]}}))
                .await
                .unwrap();
            write(&mut fake, json!({"id":78,"method":"terminal/create"}))
                .await
                .unwrap();
            assert_eq!(read!()["error"]["code"], -32601);
            tx.send(Input::Prompt {
                text: "Привет".into(),
            })
            .await
            .unwrap();
            let turn = read!();
            assert_eq!(
                turn["params"]["prompt"],
                json!([{"type":"text","text":"Привет"}])
            );
            write(&mut fake,json!({"method":"session/update","params":{"sessionId":"abc","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Ответ"}}}})).await.unwrap();
            write(&mut fake,json!({"method":"session/request_permission","id":9,"params":{"sessionId":"abc","options":[{"kind":"allow_once","optionId":"yes"}]}})).await.unwrap();
            assert_eq!(read!()["result"]["outcome"]["outcome"], "cancelled");
            tx.send(Input::Stop).await.unwrap();
            assert_eq!(read!()["method"], "session/cancel");
            let cancelled = read!();
            assert_eq!(cancelled["id"], 8);
            assert_eq!(cancelled["result"]["outcome"]["outcome"], "cancelled");
            tx.send(Input::Close).await.unwrap();
        };
        let (res, ()) = timeout(Duration::from_secs(8), async {
            tokio::join!(client.run(reader, out, rx, dir.path()), mock)
        })
        .await
        .unwrap();
        res.unwrap();
        assert_eq!(client.bytes, "Ответ".len());
        assert_eq!(
            super::super::saved(&db, "first", None).unwrap()[0].title,
            "Привет"
        );
    }

    #[test]
    fn ask_requires_consent_and_revocation_stops_even_an_unlinked_chat() {
        let (_dir, db, mut req) = fixture();
        req.consent = false;
        assert!(req.validate(&db).is_err());
        req.consent = true;
        assert!(req.validate(&db).is_ok());
        let client = Client::new(&req, &db, "empty".into(), Channel::new(|_| Ok(())));
        let mut rules = crate::permissions::effective(&db.open().unwrap(), "first").unwrap();
        rules.insert(
            crate::permissions::Right::Network,
            crate::permissions::Mode::Deny,
        );
        db.open()
            .unwrap()
            .execute(
                "INSERT INTO agent_defaults VALUES(1,?1)",
                [serde_json::to_string(&rules).unwrap()],
            )
            .unwrap();
        assert!(client.check().is_err());
    }

    #[test]
    fn history_bound_to_scope_and_current_project() {
        let (_dir, db, mut req) = fixture();
        req.session = Some("unknown".into());
        assert!(req.validate(&db).is_err());
        req.remember(&db, "empty", "unknown", "My task").unwrap();
        assert!(req.validate(&db).is_ok());
        req.folder = true;
        assert!(req.validate(&db).is_err());
        req.folder = false;
        let next = db
            .apply(
                0,
                Change::CreateProject {
                    name: "Another".into(),
                },
            )
            .unwrap();
        req.project = next.projects[1].id.clone();
        req.policy = next.projects[1].policy;
        assert!(req.validate(&db).is_err());
    }

    #[test]
    fn removing_system_profile_retains_turns_and_forgets_identity() {
        let (_dir, db, _req) = fixture();
        db.open().unwrap().execute_batch("INSERT INTO profile_logins VALUES('codex','owner');
            UPDATE projects SET pinned='codex';
            INSERT INTO access VALUES ('first','codex');
            INSERT INTO turns(id,project,chat,profile,identity,text,context,answer,state,error,created)
            VALUES(1,'first','first','codex','owner','question','','answer','done','',0);
            INSERT INTO chat_sessions VALUES('first','codex','owner','test',1);").unwrap();
        let after = db
            .apply(0, Change::DeleteProfile { id: "codex".into() })
            .unwrap();
        assert!(after.profiles.is_empty());
        assert!(after.projects[0].pinned.is_none());
        assert!(after.projects[0].allowed.is_empty());
        let again = db
            .apply(
                1,
                Change::RestoreSystemProfile {
                    name: "Codex".into(),
                },
            )
            .unwrap();
        assert!(again.chats[0].recipient.is_none());
        assert_eq!(again.profiles.len(), 1);
        assert!(db
            .open()
            .unwrap()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM turns WHERE answer='answer' AND profile<>'codex')",
                [],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
    }
}
