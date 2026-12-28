use super::*;
use crate::{domain::Profile, providers::Account};
use tokio::time::{sleep, timeout};

#[derive(Serialize, Deserialize, Clone)]
struct Sample {
    label: String,
    left: f64,
    reset: Option<i64>,
    duration: Option<i64>,
    #[serde(default)]
    forecasted: bool,
}
#[derive(Default, Serialize, Deserialize)]
struct Report {
    // Do not store addresses, credentials or profile session identifiers.
    identity: String,
    at: i64,
    windows: Vec<Sample>,
    subscription: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Alert {
    profile: String,
    label: String,
    stamp: i64,
}

fn report(db: &Connection, id: &str) -> Result<Report> {
    let s: Option<String> = db
        .query_row("SELECT body FROM observations WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(s.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}
fn window_label(l: Language, label: &str) -> String {
    match label {
        "Неделя" => l.t("Неделя", "Week", "每周").into(),
        "Основной" => l.t("Основной", "Primary", "主要").into(),
        "Второй" => l.t("Второй", "Secondary", "次要").into(),
        _ => label
            .replace(" ч", l.t(" ч", " h", " 小时"))
            .replace(" мин", l.t(" мин", " min", " 分钟")),
    }
}
fn window(m: &mut Message, w: &Sample, l: Language, at: i64) {
    m.plain(&format!("\n{}  ", window_label(l, &w.label)));
    if w.reset.is_some_and(|t| t <= at) {
        m.plain(l.t("ожидаю обновления", "refresh pending", "等待刷新"));
        return;
    }
    // Keep a sliver of available quota visible without rounding it to zero.
    let filled = if w.left <= 0. {
        0
    } else if w.left >= 100. {
        10
    } else {
        ((w.left / 10.).round() as usize).clamp(1, 9)
    };
    m.plain(&format!(
        "{}{}  ",
        "▰".repeat(filled),
        "▱".repeat(10 - filled)
    ));
    let percent = if w.left > 0. && w.left < 0.1 {
        "<0.1%".into()
    } else if w.left.fract() == 0. {
        format!("{}%", w.left)
    } else {
        format!("{:.1}%", w.left)
    };
    m.bold(&percent);
    if let Some(t) = w
        .reset
        .and_then(|ts| chrono::DateTime::from_timestamp(ts, 0))
    {
        let mins = (t.timestamp() - at + 59) / 60;
        let remaining = if mins >= 1440 {
            format!(
                "{}{} {}{}",
                mins / 1440,
                l.t(" д", "d", "天"),
                mins % 1440 / 60,
                l.t(" ч", "h", "小时")
            )
        } else if mins >= 60 {
            format!(
                "{}{} {}{}",
                mins / 60,
                l.t(" ч", "h", "小时"),
                mins % 60,
                l.t(" мин", "m", "分钟")
            )
        } else {
            format!("{mins}{}", l.t(" мин", "m", "分钟"))
        };
        m.plain(&format!(
            "\n↻ {} {remaining} · {} UTC",
            l.t("через", "in", "剩余"),
            t.format("%d.%m %H:%M")
        ));
    }
}

fn changes(prev: &Sample, w: &Sample, at: i64, elapsed: i64, c: &Config) -> Vec<&'static str> {
    let mut list = Vec::new();
    // A reset can restore an exhausted window. Prefer the more specific enabled
    // notification without suppressing a reset-only subscription.
    if prev.left <= 0. && w.left > 0. && c.notice("recovery") {
        list.push("recovery");
    } else if prev.reset.is_some_and(|t| t <= at) && prev.reset != w.reset && c.notice("reset") {
        list.push("reset");
    }
    if prev.reset != w.reset {
        return list;
    }
    for (level, key) in [(0., "exhausted"), (5., "critical"), (20., "warning")] {
        if prev.left > level && w.left <= level {
            list.push(key);
            break;
        }
    }
    if (120..=1800).contains(&elapsed) && w.left > 5. && prev.left > w.left {
        let eta = w.left * elapsed as f64 / (prev.left - w.left);
        if eta < 3600. && w.reset.is_none_or(|t| t - at > eta.ceil() as i64) {
            list.push("forecast")
        }
    }
    list
}
fn recent_date(date: &str) -> bool {
    let Some(today) = chrono::DateTime::from_timestamp(now(), 0) else {
        return false;
    };
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .is_ok_and(|d| (0..=3).contains(&(d - today.date_naive()).num_days()))
}
fn observe(store: &Store, cfg: &Config, p: &Profile, status: Option<&Account>) -> Result<()> {
    update(store, |c, db| {
        if !c.matches(cfg) || !c.access.limits {
            return Ok(());
        }
        let mut old = report(db, &p.id)?;
        let add = |kind: &str, label: String, stamp: i64| -> Result<()> {
            let key = serde_json::to_string(&Alert {
                profile: p.id.clone(),
                label,
                stamp,
            })
            .map_err(|_| INVALID)?;
            events::enqueue(db, c, "", kind, &key)
        };
        if let Some(date) = p.event_date.as_ref().filter(|d| recent_date(d)) {
            if old.subscription.as_ref() != Some(date) {
                add("subscription", date.clone(), 0)?;
                old.subscription = Some(date.clone());
            }
        }
        let at = now();
        if let Some(a) = status.filter(|a| !a.identity.is_empty() && !a.windows.is_empty()) {
            let identity = digest(&a.identity);
            let mut windows = Vec::new();
            for w in a.windows.iter().filter(|v| v.reset.is_none_or(|t| t > at)) {
                let mut sample = Sample {
                    label: w.label.clone(),
                    duration: w.duration_mins,
                    reset: w.reset,
                    left: w.left,
                    forecasted: false,
                };
                if old.identity == identity {
                    if let Some(prev) = old
                        .windows
                        .iter()
                        .find(|x| x.duration == sample.duration && x.label == sample.label)
                    {
                        sample.forecasted = prev.forecasted && prev.reset == sample.reset;
                        for key in changes(prev, &sample, at, at - old.at, c) {
                            if key == "forecast" {
                                if sample.forecasted {
                                    continue;
                                }
                                sample.forecasted = true;
                            }
                            add(
                                key,
                                serde_json::to_string(&sample).map_err(|_| INVALID)?,
                                at,
                            )?;
                        }
                    }
                }
                windows.push(sample)
            }
            if !windows.is_empty() {
                old.windows = windows;
                old.at = at;
                old.identity = identity;
            }
        }
        db.execute(
            "INSERT OR REPLACE INTO observations VALUES(?1,?2)",
            params![p.id, serde_json::to_string(&old).map_err(|_| INVALID)?],
        )?;
        Ok(())
    })
}
pub(super) fn render(store: &Store, l: Language, kind: &str, key: &str) -> Result<Option<Message>> {
    let Ok(a) = serde_json::from_str::<Alert>(key) else {
        return Ok(None);
    };
    let Some(p) = store
        .workspace()?
        .profiles
        .into_iter()
        .find(|p| p.id == a.profile && p.enabled)
    else {
        return Ok(None);
    };
    if kind == "subscription" && p.event_date.as_ref() != Some(&a.label) {
        return Ok(None);
    }
    if a.stamp > 0 && now() - a.stamp > 1800 {
        return Ok(None);
    }
    let label = l.notice(kind);
    if label.is_empty() {
        return Ok(None);
    }
    let icon = match kind {
        "recovery" => "🟢",
        "reset" => "🔄",
        "exhausted" => "🔴",
        "critical" | "warning" | "forecast" => "⚠️",
        "subscription" => "📅",
        _ => "🔔",
    };
    let mut m = Message::heading(&format!("{icon} {} · {label}", api::clip(&p.name, 64)));
    // Older queued alerts stored the formatted label directly.
    if let Ok(w) = serde_json::from_str::<Sample>(&a.label) {
        window(&mut m, &w, l, now());
    } else {
        m.plain(&format!("\n{}", a.label));
    }
    m.rows.push(vec![
        (l.home()[1][0].into(), "/limits".into()),
        (l.home()[2][0].into(), "/settings".into()),
    ]);
    Ok(Some(m))
}

pub(super) fn summary(store: &Store, l: Language, arg: &str) -> Result<Message> {
    const SIZE: usize = 4;
    let db = open(store)?;
    let profiles: Vec<_> = store
        .workspace()?
        .profiles
        .into_iter()
        .filter(|p| p.enabled)
        .collect();
    let start = arg
        .parse::<usize>()
        .ok()
        .filter(|v| *v < profiles.len() && v % SIZE == 0)
        .unwrap_or(0);
    let at = now();
    let mut m = Message::heading(l.t(
        "📊 Остаток лимитов Codex",
        "📊 Codex quota remaining",
        "📊 Codex 剩余额度",
    ));
    if profiles.is_empty() {
        m.plain(l.t(
            "\nНет активных аккаунтов.",
            "\nNo enabled accounts.",
            "\n没有已启用的账号。",
        ));
    }
    if profiles.len() > SIZE {
        m.plain(&format!(
            "   {}/{}",
            start / SIZE + 1,
            profiles.len().div_ceil(SIZE)
        ));
    }
    for p in profiles.iter().skip(start).take(SIZE) {
        let s = report(&db, &p.id)?;
        m.plain("\n\n");
        m.bold(&api::clip(&p.name, 64));
        if s.at == 0 {
            m.plain(l.t(" · нет данных", " · no data", " · 暂无数据"));
            continue;
        }
        let age = (at - s.at).max(0) / 60;
        if age == 0 {
            m.plain(l.t(" · только что", " · just now", " · 刚刚"));
        } else {
            m.plain(&format!(
                " · {age} {}{}",
                l.t("мин назад", "min ago", "分钟前"),
                if age > 10 {
                    l.t(" · устарело", " · stale", " · 已过期")
                } else {
                    ""
                }
            ));
        }
        for w in s.windows {
            window(&mut m, &w, l, at);
        }
    }
    m.navigation(l, "limits", start, SIZE, start + SIZE < profiles.len());
    m.rows.push(vec![
        (l.home()[1][2].into(), "/status".into()),
        (l.home()[2][0].into(), "/settings".into()),
    ]);
    Ok(m)
}
pub(super) async fn account(store: &Store, profile: &str) -> Result<Account> {
    let _guard = queue::profile_guard(store, profile, false)?;
    let cfg = store.config(profile)?;
    let mut status = timeout(Duration::from_secs(50), super::super::inspect(&cfg))
        .await
        .map_err(|_| INVALID)??;
    store.bind_status(profile, &mut status)?;
    if status.reason == super::super::DRIFT {
        return Err(INVALID);
    }
    Ok(status)
}

pub(super) async fn monitor(store: &Store, run: &str) -> Result<()> {
    let mut last = String::new();
    let mut due = 0;
    loop {
        sleep(Duration::from_secs(3)).await;
        let c = read(store)?;
        if !c.active || c.run != run {
            return Ok(());
        }
        if c.owner.is_none() || !c.access.limits || (last == c.scope && now() < due) {
            continue;
        }
        let profiles = match store.activity(false).and_then(|_guard| store.workspace()) {
            Ok(v) => v.profiles,
            Err(_) => continue,
        };
        due = now() + 300;
        last = c.scope.clone();
        for profile in profiles.iter().filter(|v| v.enabled) {
            if !read(store)?.matches(&c) {
                break;
            }
            let status = account(store, &profile.id).await.ok();
            let _ = observe(store, &c, profile, status.as_ref());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restored_quota_is_sent_once_per_window_and_respects_both_toggles() {
        for (notices, expected) in [
            (vec!["reset", "recovery"], Some("recovery")),
            (vec!["reset"], Some("reset")),
            (vec!["recovery"], Some("recovery")),
            (vec![], None),
        ] {
            let (_dir, store) = super::super::tests::fixture();
            let profile = store.workspace().unwrap().profiles.remove(0);
            let at = now();
            let old = Report {
                at: at - 300,
                identity: digest("example"),
                windows: vec![Sample {
                    label: "5 ч".into(),
                    duration: Some(300),
                    left: 0.,
                    reset: Some(at - 1),
                    forecasted: false,
                }],
                subscription: None,
            };
            update(&store, |c, db| {
                c.access.limits = true;
                c.notices = notices.iter().map(|s| s.to_string()).collect();
                db.execute(
                    "INSERT INTO observations VALUES(?1,?2)",
                    params![profile.id, serde_json::to_string(&old).unwrap()],
                )?;
                Ok(())
            })
            .unwrap();
            let c = read(&store).unwrap();
            let account = Account {
                identity: "example".into(),
                windows: vec![crate::providers::Window {
                    label: "5 ч".into(),
                    duration_mins: Some(300),
                    left: 100.,
                    reset: Some(at + 17999),
                }],
                ..Default::default()
            };
            for _ in 0..2 {
                observe(&store, &c, &profile, Some(&account)).unwrap();
            }
            let db = open(&store).unwrap();
            let count: i64 = db
                .query_row("SELECT count(*) FROM events", [], |row| row.get(0))
                .unwrap();
            assert_eq!(count, i64::from(expected.is_some()));
            if let Some(expected) = expected {
                let (kind, key): (String, String) = db
                    .query_row("SELECT kind,ref FROM events", [], |row| {
                        Ok((row.get(0)?, row.get(1)?))
                    })
                    .unwrap();
                assert_eq!(kind, expected);
                for (l, _, _) in language::LANGUAGES {
                    let msg = render(&store, l, &kind, &key).unwrap().unwrap();
                    assert!(msg.text.contains(l.notice(expected)));
                    assert!(msg.text.contains("100%") && msg.text.contains("UTC"));
                    assert_eq!(msg.rows[0][0].1, "/limits");
                    let stats = summary(&store, l, "").unwrap();
                    assert!(stats.text.contains(&"▰".repeat(10)));
                    assert!(stats.entities.len() >= 3);
                }
            }
        }
    }

    #[test]
    fn detect_real_changes_not_timer_or_repeated_polls() {
        let c = Config {
            notices: vec!["reset".into(), "recovery".into()],
            ..Default::default()
        };
        let changes = |prev: &Sample, w: &Sample, at, elapsed| changes(prev, w, at, elapsed, &c);
        let w = |left, reset| Sample {
            left,
            reset: Some(reset),
            duration: Some(300),
            forecasted: false,
            label: "5h".into(),
        };
        assert_eq!(
            changes(&w(50., 9000), &w(4., 9000), 500, 300),
            vec!["critical"]
        );
        assert_eq!(
            changes(&w(4., 9000), &w(0., 9000), 550, 300),
            vec!["exhausted"]
        );
        assert!(changes(&w(0., 500), &w(0., 500), 600, 300).is_empty());
        assert_eq!(
            changes(&w(0., 500), &w(100., 9000), 600, 300),
            vec!["recovery"]
        );
        assert_eq!(
            changes(&w(25., 500), &w(100., 9000), 600, 300),
            vec!["reset"]
        );
        assert_eq!(
            changes(&w(0., 9000), &w(35., 9000), 600, 300),
            vec!["recovery"]
        );
        assert_eq!(
            changes(&w(65., 9000), &w(50., 9000), 600, 300),
            vec!["forecast"]
        );
    }
}
