//! Bind evidence to the exact selected files, their contents and the base snapshot.
use super::*;
use crate::providers::{digest, now};

pub(super) const FILES: &str = "files";
pub(super) const REQUIRED: Failure = Failure("Check the selected files again before applying.");
const MAX_CHECKS: usize = 6;

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Report {
    pub(super) check: String,
    pub(super) cwd: String,
    pub(super) paths: Vec<String>,
    proof: String,
    pub(super) ok: bool,
    exit: Option<i64>,
    summary: String,
    at: i64,
}

fn signature(stamp: &str, edits: &[Edit]) -> String {
    let set = edits
        .iter()
        .map(|e| (&e.path, digest(&e.body)))
        .collect::<Vec<_>>();
    digest(&json!([stamp, set]).to_string())
}

pub(super) fn ready(reports: &[Report], stamp: &str, edits: &[Edit]) -> bool {
    let proof = signature(stamp, edits);
    !reports.is_empty() && reports.iter().all(|r| r.ok && r.proof == proof)
}

pub(super) fn select(edits: &[Edit], paths: Option<Vec<String>>) -> Result<Vec<Edit>> {
    let Some(paths) = paths else {
        return Ok(edits.to_vec());
    };
    let count = paths.len();
    let paths: BTreeSet<_> = paths.into_iter().collect();
    let selected: Vec<_> = edits
        .iter()
        .filter(|e| paths.contains(&e.path))
        .cloned()
        .collect();
    if selected.is_empty() || selected.len() != count {
        return Err(INVALID);
    }
    Ok(selected)
}

pub(super) fn record(reports: &mut Vec<Report>, report: Report) {
    reports.retain(|r| r.check != FILES && (r.check != report.check || r.cwd != report.cwd));
    reports.push(report);
}

pub(super) fn structural(source: &Source, edits: &[Edit]) -> Report {
    Report {
        check: FILES.to_owned(),
        cwd: ".".into(),
        paths: edits.iter().map(|e| e.path.clone()).collect(),
        proof: signature(&source.stamp, edits),
        ok: true,
        exit: None,
        summary: String::new(),
        at: now(),
    }
}

pub(super) struct Review<'a> {
    pub job: &'a Job,
    pub area: &'a FileArea,
    pub stream: &'a Channel<Value>,
    pub edits: &'a [Edit],
    pub prior: &'a [Report],
}

impl Review<'_> {
    pub async fn run(&self, source: Source, check: String, cwd: String) -> Result<Report> {
        source.preflight(self.area, self.edits)?;
        let mut report = structural(&source, self.edits);
        if check == FILES {
            if self.prior.iter().any(|r| r.check != FILES) {
                return Err(REQUIRED);
            }
            return Ok(report);
        }
        let (program, args) = crate::providers::checks::proposal_command(&check)?;
        if cwd.len() > 512
            || !crate::project_tools::visible(&cwd)
            || !(cwd == "." || cwd.split('/').all(crate::files::allowed))
            || (self.prior.len() >= MAX_CHECKS
                && !self.prior.iter().any(|r| r.check == check && r.cwd == cwd))
        {
            return Err(INVALID);
        }
        let edits = self.edits.to_vec();
        let copy = tauri::async_runtime::spawn_blocking(move || source.test_copy(&edits))
            .await
            .map_err(|_| INVALID)??;
        // Invalid folders, missing manifests and missing executables never become
        // required checks. A failed command that actually ran must be repeated.
        let command = crate::project_tools::prepare_proposal(copy.dir.path(), &cwd, &check)?;
        let detail = format!(
            "{} {}\n{}\n{} · {}\n{}",
            program,
            args.join(" "),
            copy.dir.path().join(&cwd).display(),
            &report.proof[..12],
            report.paths.len(),
            report.paths.join("\n")
        );
        let channel = stream_for(self.stream, 0);
        self.area
            .grant
            .confirm_proposal(detail, program == "python", &channel)
            .await?;
        let guard = || {
            self.job.validate(&self.area.grant.store)?;
            access(self.area, true)
        };
        let copy = tauri::async_runtime::spawn_blocking(move || {
            if copy.unchanged() {
                Ok(copy)
            } else {
                Err(INVALID)
            }
        })
        .await
        .map_err(|_| INVALID)??;
        guard()?;
        report.check = check;
        report.cwd = cwd;
        match command.run().await {
            Ok((ok, exit, summary)) => {
                report.exit = Some(exit);
                report.ok = ok;
                report.summary = summary;
                if ok
                    && !tauri::async_runtime::spawn_blocking(move || copy.unchanged())
                        .await
                        .map_err(|_| INVALID)?
                {
                    report.ok = false;
                    report.summary = "The check modified the proposed sources.".into();
                }
            }
            Err(e) => {
                report.ok = false;
                report.summary = e.0.into();
            }
        }
        guard()?;
        report.at = now();
        Ok(report)
    }
}
