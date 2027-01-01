use super::*;
use flate2::{write::GzEncoder, Compression};

fn bundle(files: &[(&str, &str)]) -> Vec<u8> {
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    for (name, body) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(body.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        tar.append_data(
            &mut header,
            format!("repo-snapshot/{name}"),
            body.as_bytes(),
        )
        .unwrap();
    }
    let mut link = tar::Header::new_gnu();
    link.set_entry_type(tar::EntryType::Symlink);
    link.set_size(0);
    tar.append_link(
        &mut link,
        "repo-snapshot/one/scripts/escape",
        "../../../../outside",
    )
    .unwrap();
    tar.into_inner().unwrap().finish().unwrap()
}

const EXAMPLE: &str =
    "---\nname: pult-shared-test\ndescription: >-\n  Check shared\n  discovery\n---\nTest body\n";
const OTHER: &str = "---\r\nname: 'other'\r\ndescription: Simple\r\n---\r\nOther text";
const FIRST: &str = "one/SKILL.md";

#[test]
fn preview_keeps_skill_data_but_not_unrelated_assets() {
    let bytes = bundle(&[
        (FIRST, EXAMPLE),
        ("one/data/fonts.csv", "test"),
        ("one/scripts/search.py", "sample"),
        ("web/assets/logo.png", "ignored"),
        ("web/data/copy.csv", "ignored"),
    ]);
    let snapshot = archive::parse(&bytes).unwrap();
    assert_eq!(snapshot.resources.len(), 2);
    assert_eq!(
        snapshot.candidates[0].files,
        ["data/fonts.csv", "scripts/search.py"]
    );
}

pub(crate) fn fixture(data: &Path) {
    install(data, &preview(), &[FIRST.into()]).unwrap();
}

pub(crate) fn add_second(data: &Path) {
    install(data, &preview(), &["two/SKILL.md".into()]).unwrap();
}

#[test]
fn replacing_a_search_cancels_the_download_and_reissues_cached_tickets() {
    let mut slot = Browser::default();
    let (send, mut cancelled) = tokio::sync::oneshot::channel();
    slot.pending = Some(("old".into(), send));
    slot.discard("unrelated", true);
    assert!(slot.pending.is_some());
    slot.discard("old", true);
    assert!(matches!(
        cancelled.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Closed)
    ));
    let request = slot.start();
    slot.publish(request, preview()).unwrap();
    slot.discard("ticket", true);
    assert!(slot.selection("ticket").is_err());
    let new = slot.reuse("owner/repo").unwrap();
    assert_ne!(new.ticket, "ticket");
    assert!(slot.reuse("owner/repo").is_none());
}

pub(super) fn preview() -> Preview {
    let bytes = bundle(&[
        (FIRST, EXAMPLE),
        ("one/references/test.md", "notes"),
        ("one/scripts/tool.py", "sample"),
        ("one/.git/config", "ignored"),
        ("two/SKILL.md", OTHER),
        ("three/SKILL.md", "no metadata"),
        ("outside.md", "ignored"),
    ]);
    Preview {
        repo: "owner/repo".into(),
        revision: "f".repeat(40),
        ticket: "ticket".into(),
        snapshot: archive::parse(&bytes).unwrap(),
    }
}

#[test]
fn removal_checks_the_snapshot_and_leaves_profile_files_alone() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    fixture(data);
    let sibling = data.join("chat-workdir/.agents/skills/other");
    fs::create_dir(&sibling).unwrap();
    fs::write(sibling.join("SKILL.md"), OTHER).unwrap();
    assert!(uninstall(data, "owner/repo", "outdated").is_err());
    assert!(uninstall(data, "../other", &"f".repeat(40)).is_err());
    assert_eq!(installed(data).unwrap().len(), 1);
    let previous = installed(data).unwrap().remove(0);
    uninstall(data, "owner/repo", &previous.revision).unwrap();
    assert!(installed(data).unwrap().is_empty());
    assert_eq!(fs::read_to_string(sibling.join("SKILL.md")).unwrap(), OTHER);
    install(data, &preview(), &["two/SKILL.md".into()]).unwrap();
    assert!(uninstall(data, "owner/repo", &previous.revision).is_err());
    assert_eq!(installed(data).unwrap()[0].skills[0].name, "other");
}

#[test]
fn validate_repositories_and_platform_paths() {
    assert_eq!(
        repository("https://github.com/Test-Org/Repo.git/").unwrap(),
        "test-org/repo"
    );
    for invalid in [
        "./a",
        "org/..",
        "org/CON",
        "org/repo#frag",
        "a/b/c",
        "//host/x",
        "https://evil.org/a/b",
        "a/b%2f",
        "a/b?x",
    ] {
        assert!(repository(invalid).is_err(), "{invalid}");
    }
    for bad in [
        "..",
        ".",
        ".git",
        "a:b",
        r"..\outside",
        "NUL.txt",
        "foo.",
        "foo ",
        "aux",
        "com1.py",
    ] {
        assert!(!component(bad), "{bad}");
    }
}

#[test]
fn bounded_snapshot_ignores_links_and_requires_skills() {
    let snapshot = preview().snapshot;
    assert_eq!(snapshot.skipped, 1);
    assert_eq!(snapshot.candidates.len(), 2);
    let skill = &snapshot.candidates[1];
    assert_eq!(skill.description, "Check shared discovery");
    assert_eq!(skill.files, ["references/test.md", "scripts/tool.py"]);
    assert!(
        matches!(archive::parse(&bundle(&[("README.md", OTHER)])), Err(e) if e.0 == archive::EMPTY.0)
    );
    assert!(archive::parse(&bundle(&[(FIRST, EXAMPLE), (FIRST, OTHER)])).is_err());
    assert!(archive::parse(&bundle(&[(
        "SKILL.md",
        &format!("{EXAMPLE}{}", "a".repeat(131072))
    )]))
    .is_err());
    let mut broken = bundle(&[("SKILL.md", OTHER)]);
    broken.truncate(broken.len() - 6);
    assert!(archive::parse(&broken).is_err());
    assert!(archive::parse(&bundle(&[(".claude/skills/demo/SKILL.md", OTHER)])).is_ok());
}

#[test]
fn reserved_manifest_name_does_not_break_install_all() {
    let bad = EXAMPLE.replace("pult-shared-test", "Pult.json");
    let mut review = preview();
    review.snapshot = archive::parse(&bundle(&[("bad/SKILL.md", &bad), (FIRST, EXAMPLE)])).unwrap();
    assert_eq!(review.snapshot.skipped, 1);
    let paths: Vec<_> = review
        .snapshot
        .candidates
        .iter()
        .map(|s| s.path.clone())
        .collect();
    let data = tempfile::tempdir().unwrap();
    install(data.path(), &review, &paths).unwrap();
    assert_eq!(installed(data.path()).unwrap()[0].skills.len(), 1);
}

#[test]
fn too_many_editor_copies_request_a_selective_preview() {
    let files = (0..150)
        .flat_map(|i| {
            [".agents", ".claude"].map(move |editor| {
                (
                    format!("{editor}/skills/s{i}/SKILL.md"),
                    EXAMPLE.as_bytes().to_vec(),
                )
            })
        })
        .collect();
    assert!(matches!(archive::from_files(files, 0), Err(err) if err.0 == github::LARGE.0));
}

#[test]
fn distinguishes_exhausted_decompression_budget_from_bad_archives() {
    let bytes = bundle(&[(FIRST, EXAMPLE), ("site/demo.txt", &"x".repeat(8192))]);
    assert!(matches!(archive::parse_limited(&bytes, 2048), Err(err) if err.0 == github::LARGE.0));
    assert!(archive::parse(&bytes).is_ok());
    assert!(matches!(archive::parse(b"bad"), Err(err) if err.0 != github::LARGE.0));
}

#[test]
fn curated_root_retains_references_without_hidden_skill_aliases() {
    let snapshot = archive::parse(&bundle(&[
        ("skills/.curated/demo/SKILL.md", EXAMPLE),
        ("skills/.curated/demo/references/guide.md", "notes"),
        ("skills/.curated/demo/references/skill.md", OTHER),
        ("skills/.curated/demo/scripts/Skill.md", OTHER),
    ]))
    .unwrap();
    assert_eq!(snapshot.candidates[0].files, ["references/guide.md"]);
    assert_eq!(snapshot.skipped, 2);
}

#[test]
fn install_publishes_only_the_selected_files_and_rejects_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    let review = preview();
    for invalid in [
        vec![],
        vec![FIRST.into(), "../other".into()],
        vec![FIRST.into(), FIRST.into()],
    ] {
        assert!(install(data, &review, &invalid).is_err());
        assert!(installed(data).unwrap().is_empty());
    }
    fixture(data);
    assert!(install(data, &review, &[FIRST.into()]).is_err());
    let packs = installed(data).unwrap();
    assert_eq!(packs[0].repo, "owner/repo");
    assert_eq!(packs[0].skills.len(), 1);
    let skill = root(data, false)
        .unwrap()
        .unwrap()
        .join("owner+repo/pult-shared-test");
    assert!(skill.join("references/test.md").is_file());
    assert!(!skill.join("scripts/escape").exists());
    assert!(!skill.join(".git").exists());
    assert!(!skill.join("outside.md").exists());
    let text = local_context(data, "$pult-shared-test $pult-shared-test go").unwrap();
    assert_eq!(text.matches("Test body").count(), 1);
    assert!(!text.contains("notes"));
    assert!(local_context(data, "Previous reply: $pult-shared-test")
        .unwrap()
        .is_empty());
    assert!(local_context(data, "$other hello").unwrap().is_empty());
    fs::write(skill.join("SKILL.md"), "changed").unwrap();
    assert!(local_context(data, "$pult-shared-test").is_err());
}

#[test]
fn separate_clicks_add_to_the_same_pack_without_another_download() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    let mut browser = Browser::default();
    let stale = browser.start();
    let request = browser.start();
    browser.publish(request, preview()).unwrap();
    assert!(browser.publish(stale, preview()).is_err());
    assert!(browser.selection("expired").is_err());
    install(data, browser.selection("ticket").unwrap(), &[FIRST.into()]).unwrap();
    let before = installed(data).unwrap().remove(0);
    install(
        data,
        browser.selection("ticket").unwrap(),
        &["two/SKILL.md".into()],
    )
    .unwrap();
    let packs = installed(data).unwrap();
    assert_eq!(packs.len(), 1);
    let pack = &packs[0];
    assert_eq!(pack.skills.len(), 2);
    assert_ne!(before.revision, pack.revision);
    assert!(uninstall(data, &before.repo, &before.revision).is_err());
    let context = local_context(data, "$other $pult-shared-test go").unwrap();
    assert!(context.contains("Test body") && context.contains("Other text"));
    assert_eq!(
        fs::read_to_string(
            root(data, false)
                .unwrap()
                .unwrap()
                .join("owner+repo/pult-shared-test/references/test.md")
        )
        .unwrap(),
        "notes"
    );
    uninstall(data, &pack.repo, &pack.revision).unwrap();
}

#[test]
fn extend_legacy_pack_without_replacing_files_or_the_source_commit() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    fixture(data);
    let pack = root(data, false).unwrap().unwrap().join("owner+repo");
    let path = pack.join("pult.json");
    let mut legacy: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    legacy["revision"] = serde_json::json!("f".repeat(40));
    legacy["skills"][0]
        .as_object_mut()
        .unwrap()
        .remove("commit");
    let original = serde_json::to_vec(&legacy).unwrap();
    fs::write(&path, &original).unwrap();
    let mut next = preview();
    next.revision = "a".repeat(40);
    let second = "two/SKILL.md";
    for invalid in [
        vec![second.into(), FIRST.into()],
        vec![second.into(), "bogus".into()],
    ] {
        assert!(install(data, &next, &invalid).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(!pack.join("other").exists());
    }
    install(data, &next, &[second.into()]).unwrap();
    let updated = read_pack(&pack).unwrap();
    assert_eq!(updated.skills[0].commit, "f".repeat(40));
    assert_eq!(updated.skills[1].commit, "a".repeat(40));
    next.repo = "other/repo".into();
    next.snapshot.candidates[0].name = "OTHER".into();
    assert!(install(data, &next, &[second.into()]).is_err());
    assert_eq!(installed(data).unwrap().len(), 1);
}

#[test]
fn failed_manifest_publish_rolls_back_only_new_folders() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    fixture(data);
    let dest = root(data, false).unwrap().unwrap().join("owner+repo");
    let temp = tempfile::tempdir_in(data).unwrap();
    fs::create_dir(temp.path().join("other")).unwrap();
    let entry = Entry {
        name: "other".into(),
        description: String::new(),
        hash: String::new(),
        commit: String::new(),
        files: Vec::new(),
    };
    // Deliberately omit the staged manifest to simulate the last rename failing.
    assert!(append(temp.path(), &dest, &[entry]).is_err());
    assert!(temp.path().join("other").is_dir());
    assert!(!dest.join("other").exists());
    assert_eq!(read_pack(&dest).unwrap().skills.len(), 1);
}

#[cfg(unix)]
#[test]
fn reject_redirected_library() {
    let data = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(external.path(), data.path().join("chat-workdir")).unwrap();
    assert!(install(data.path(), &preview(), &[FIRST.into()]).is_err());
    assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
}
