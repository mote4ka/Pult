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
fn display(w: &Sample, l: Language) -> String {
    let reset = w
        .reset
        .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
        .map(|t| {
            format!(
                " · {} {} UTC",
                l.t("сброс", "reset", "重置"),
                t.format("%d.%m %H:%M")
            )
        })
        .unwrap_or_default();
    format!("{} · {:.1}%{reset}", window_label(l, &w.label), w.left)
}
fn changes(prev: &Sample, w: &Sample, at: i64, elapsed: i64) -> Vec<&'static str> {
    let mut list = Vec::new();
    if prev.reset.is_some_and(|t| t <= at) && prev.reset != w.reset {
        list.push("reset");
    }
    if prev.left <= 0. && w.left > 0. {
        list.push("recovery")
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
                        for key in changes(prev, &sample, at, at - old.at) {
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
pub(super) fn render(store: &Store, l: Language, kind: &str, key: &str) -> Result<Option<String>> {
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
    // Older queued alerts stored the formatted label directly.
    let detail = serde_json::from_str::<Sample>(&a.label)
        .map(|w| display(&w, l))
        .unwrap_or(a.label);
    Ok(Some(format!("🔔 {label} · {}\n{detail}", p.name)))
}
pub(super) fn summary(store: &Store, l: Language) -> Result<String> {
    let db = open(store)?;
    let mut lines = vec![l
        .t(
            "📊 Остаток лимитов Codex",
            "📊 Codex quota remaining",
            "📊 Codex 剩余额度",
        )
        .to_owned()];
    for p in store.workspace()?.profiles.iter().filter(|p| p.enabled) {
        let s = report(&db, &p.id)?;
        if s.at == 0 {
            lines.push(format!(
                "\n{} · {}",
                p.name,
                l.t("нет данных", "no data", "暂无数据")
            ));
            continue;
        }
        let age = (now() - s.at).max(0) / 60;
        lines.push(format!(
            "\n{} · {age} {}{}",
            p.name,
            l.t("мин назад", "min ago", "分钟前"),
            if age > 10 {
                l.t(" · устарело", " · stale", " · 已过期")
            } else {
                ""
            }
        ));
        for w in s.windows {
            lines.push(if w.reset.is_some_and(|t| t <= now()) {
                format!(
                    "{} · {}",
                    window_label(l, &w.label),
                    l.t("ожидаю обновления", "refresh pending", "等待刷新")
                )
            } else {
                display(&w, l)
            })
        }
    }
    Ok(lines.join("\n"))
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
    fn detect_real_changes_not_timer_or_repeated_polls() {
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
            vec!["reset", "recovery"]
        );
        assert_eq!(
            changes(&w(65., 9000), &w(50., 9000), 600, 300),
            vec!["forecast"]
        );
    }
}
