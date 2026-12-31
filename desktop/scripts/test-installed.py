"""Exercise the actual packaged app on a new, disposable CI data directory."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
from contextlib import closing
import subprocess
import sys
import time


# Version 0.21 already used schema 9. Simulate a pre-existing, restricted
# project and a received excerpt whose source is the first completed turn.
RIGHTS = ("read write delete outside terminal install build gitRead gitWrite gitPublish "
          "githubRead githubWrite network mcp").split()
RULES = {key: "allow" if key == "read" else "deny" for key in RIGHTS}
SESSION = hashlib.sha256(b"test-session").hexdigest()
RECEIPT = {"shared": [{"id": 1, "shortened": True}], "window": [25, 100]}
OLD_QUEUE = {"goal": "Keep this task", "memory": "project note", "tasks": [{
    "id": "task-85", "role": "Editor", "input": "pending", "expected": "review",
    "model": {"name": "test", "digest": "version-85"}, "state": "queued",
    "memory": True, "previous": False, "answer": "", "error": "",
}]}


def seed_beta85(directory):
    directory.mkdir(parents=True, exist_ok=False)
    db = sqlite3.connect(directory / "desktop.sqlite")
    try:
        migrations = Path(__file__).resolve().parents[1] / "src-tauri" / "migrations"
        # Beta 85 also created the local document table outside numbered migrations.
        for sql in [*sorted(migrations.glob("00[1-9]_*.sql")), migrations / "profile_proxies.sql"]:
            db.executescript(sql.read_text(encoding="utf-8"))
        db.executescript("""
            CREATE TABLE local_documents (
                project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                section TEXT NOT NULL CHECK(section IN ('chat','agents')),
                version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project,section));
            INSERT INTO profiles(id,name,provider,enabled) VALUES('secondary','Second','codex',0);
            INSERT INTO projects(id,name,note,restricted) VALUES('other','Other','private',1);
            INSERT INTO access VALUES('other','secondary');
            INSERT INTO chats(id,project,title) VALUES('second','other','Prior chat');
            INSERT INTO turns(project,profile,identity,text,context,answer,state,error,created,chat)
                VALUES('other','secondary','test','request','','partial','stopped','',1,'second');
        """)
        db.execute("INSERT INTO local_documents VALUES('other','agents',7,?)", (json.dumps(OLD_QUEUE),))
        db.commit()
    finally:
        db.close()
    assert not verify(directory / "desktop.sqlite", "beta85")


NOTES = [
    ("first", "same-id", "v1", "CSV готов\n\nСледующий шаг\nПроверить", "Фрагмент Codex Web", "Web 1"),
    ("other", "same-id", "v2", "Review layout", "Project note", "Web 2"),
]
LOCAL_REPLIES = [("unknown", None), ("weights-A", "a" * 64), ("weights-B", "b" * 64)]


def seed_local(source, directory):
    """Make a separate fixture from the synthetic, already migrated Beta 85 workspace."""
    assert verify(source / "desktop.sqlite", "beta85")
    directory.mkdir(parents=True, exist_ok=False)
    database = directory / "desktop.sqlite"
    with closing(sqlite3.connect(source / "desktop.sqlite")) as original, closing(sqlite3.connect(database)) as db:
        original.backup(db)
        db.execute("PRAGMA foreign_keys=ON")
        # Wait for an actual app startup by omitting an empty optional table from this copy.
        assert not db.execute("SELECT * FROM web_slots").fetchall()
        db.execute("DROP TABLE web_slots")
        db.executemany("""
            INSERT INTO project_memory(project,id,version,decision,source,author,created,updated,visibility)
            VALUES(?,?,?,?,?,?,1,2,'project')
        """, NOTES)
        db.execute("INSERT INTO profiles(id,name,provider,enabled) VALUES('external:history','','claude',0)")
        for index, (reply, digest) in enumerate(LOCAL_REPLIES, start=2):
            turn = db.execute("""
                INSERT INTO turns(project,chat,profile,identity,text,answer,context,state,error,created,model)
                VALUES('first','first','external:history','ollama:qwen','prompt',?,'','done','',?,'qwen')
            """, (reply, index))
            if digest:
                db.execute("INSERT INTO ollama_turn_digests VALUES(?,?)", (turn.lastrowid, digest))
        db.commit()
    assert not verify(database, "local")


def verify(database, previous):
    if not database.is_file():
        return False
    with sqlite3.connect(database, timeout=1) as db:
        if db.execute("PRAGMA user_version").fetchone()[0] != 9:
            return False
        if previous == "local":
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='web_slots'").fetchone():
                return False
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            assert not db.execute("PRAGMA foreign_key_check").fetchall()
            assert db.execute("""
                SELECT project,id,version,decision,source,author FROM project_memory
                WHERE visibility='project' ORDER BY project
            """).fetchall() == NOTES
            assert db.execute("""
                SELECT t.answer,d.digest FROM turns t LEFT JOIN ollama_turn_digests d ON d.turn=t.id
                WHERE t.project='first' AND t.chat='first' AND t.model='qwen'
                AND t.identity='ollama:qwen' AND t.state='done' ORDER BY t.id
            """).fetchall() == LOCAL_REPLIES
            assert db.execute("SELECT project,section,version,body FROM local_documents").fetchall() == [
                ("other", "agents", 7, json.dumps(OLD_QUEUE))]
            assert db.execute("SELECT chat,answer,state FROM turns WHERE project='other'").fetchall() == [
                ("second", "partial", "stopped")]
            return True
        if previous == "beta85":
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            assert not db.execute("PRAGMA foreign_key_check").fetchall()
            assert db.execute("SELECT id,enabled FROM profiles ORDER BY id").fetchall() == [
                ("codex", 1), ("secondary", 0)]
            assert db.execute("SELECT id,note,restricted FROM projects ORDER BY id").fetchall() == [
                ("first", "", 0), ("other", "private", 1)]
            assert db.execute("SELECT project,profile FROM access").fetchall() == [("other", "secondary")]
            assert db.execute("SELECT id,project,title FROM chats ORDER BY id").fetchall() == [
                ("first", "first", ""), ("second", "other", "Prior chat")]
            assert db.execute("SELECT chat,profile,answer,state FROM turns").fetchall() == [
                ("second", "secondary", "partial", "stopped")]
            assert db.execute("SELECT project,section,version,body FROM local_documents").fetchall() == [
                ("other", "agents", 7, json.dumps(OLD_QUEUE))]
            return db.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND "
                              "name IN ('project_memory','ollama_turn_digests')").fetchone() == (2,)
        # Old v9 fixtures already report 9 before the app has even started.
        # Wait for the transaction that adds the device-local tables and project documents to commit.
        if db.execute("""
            SELECT COUNT(*) FROM sqlite_master WHERE type='table'
            AND name IN ('project_extra_roots', 'profile_proxies', 'local_documents', 'project_memory', 'ollama_turn_digests')
        """).fetchone() != (5,):
            return False
        assert db.execute("SELECT COUNT(*) FROM project_memory").fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM local_documents").fetchone() == (0,)
        assert db.execute("SELECT id, provider, enabled FROM profiles").fetchall() == [("codex", "codex", 1)]
        assert db.execute("SELECT id FROM projects").fetchall() == [("first",)]
        assert db.execute("SELECT COUNT(*) FROM project_extra_roots").fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM profile_proxies").fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM agent_defaults").fetchone() == (0,)
        expected = 1 if previous == 9 else 0
        assert db.execute("SELECT COUNT(*) FROM agent_projects").fetchone() == (expected,)
        assert db.execute("SELECT COUNT(*) FROM turn_context_info").fetchone() == (expected,)
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        assert db.execute("SELECT id FROM chats").fetchone() == ("first",)
        if previous:
            assert db.execute("SELECT answer FROM turns WHERE chat='first' AND id=1").fetchone() == ("preserved",)
            assert db.execute("SELECT session FROM chat_sessions WHERE chat='first'").fetchone() == ("test-session",)
        if previous == 9:
            rules, = db.execute("SELECT rules FROM agent_projects WHERE project='first'").fetchone()
            assert json.loads(rules) == RULES
            session, info = db.execute("SELECT session_hash, info FROM turn_context_info WHERE turn=2").fetchone()
            assert session == SESSION and json.loads(info) == RECEIPT
            assert db.execute("SELECT seen FROM chat_sessions WHERE chat='first'").fetchone() == (2,)
        if previous >= 8:
            assert db.execute("SELECT root FROM project_files WHERE project='first'").fetchone() == ("test-folder",)
            assert db.execute("SELECT steps FROM turn_details WHERE turn=1").fetchone() == ("[]",)
    return True


def launch(binary, directory, previous):
    directory.mkdir(parents=True, exist_ok=False)
    database = directory / "desktop.sqlite"
    if previous:
        sql = Path(__file__).resolve().parents[1] / "src-tauri" / "migrations"
        with sqlite3.connect(database) as db:
            for filename in ("001_workspace.sql", "002_chat.sql"):
                db.executescript((sql / filename).read_text(encoding="utf-8"))
            db.executescript("""
                INSERT INTO turns VALUES(1,'first','codex','test','hello','','preserved','done','',1);
                INSERT INTO chat_sessions VALUES('first','codex','test','test-session',1);
            """)
            for version in range(3, previous + 1):
                # The 0.26.0 schema predates extra roots, profile proxies and local documents.
                migration, = (p for p in sql.glob(f"{version:03d}_*.sql") if p.name != "009_extra_roots.sql")
                db.executescript(migration.read_text(encoding="utf-8"))
            if previous >= 8:
                db.execute("INSERT INTO project_files VALUES('first','test-folder','test-id')")
                db.execute("INSERT INTO turn_details VALUES(1,42,123,'[]')")
            if previous == 9:
                db.execute("INSERT INTO agent_projects VALUES('first',?)", (json.dumps(RULES),))
                db.execute("""
                    INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created,chat)
                    VALUES(2,'first','codex','test','continue','excerpt','second','done','',2,'first')
                """)
                db.execute("UPDATE chat_sessions SET seen=2")
                db.execute("INSERT INTO turn_context_info VALUES(2,?,?)", (SESSION, json.dumps(RECEIPT)))
            assert db.execute("PRAGMA user_version").fetchone() == (previous,)
        db.close()
        assert not verify(database, previous), "Pre-upgrade fixture already considered ready"

    run_app(binary, directory, previous)


def run_app(binary, directory, previous):
    database = directory / "desktop.sqlite"
    # Never point the test app at the developer's conversations or CLI profile.
    env = dict(os.environ, PULT_DESKTOP_DATA_DIR=str(directory),
               PULT_DATA_DIR=str(directory / "legacy"), CODEX_HOME=str(directory / ".codex"),
               HOME=str(directory), USERPROFILE=str(directory),
               WEBVIEW2_USER_DATA_FOLDER=str(directory / "webview"))
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    app = subprocess.Popen([binary], env=env, creationflags=flags, stderr=subprocess.PIPE)
    try:
        for _ in range(45):
            time.sleep(1)
            if app.poll() is not None:
                detail = app.stderr.read(2048).decode("utf-8", errors="replace")
                raise RuntimeError(f"Unexpected exit: {app.returncode}. {detail}")
            if verify(database, previous):
                time.sleep(2)
                assert app.poll() is None
                assert verify(database, previous)
                if previous == "beta85":
                    print("Verified Beta 85 profiles, access, chats, interrupted turn and local queue", flush=True)
                elif previous == "local":
                    print("Verified two project memories, Ollama digests, interrupted turn and queue", flush=True)
                else:
                    print("Verified", f"upgrade from schema v{previous}" if previous else "first launch", flush=True)
                break
        else:
            raise TimeoutError("Webview did not initialize the workspace")
    finally:
        if app.poll() is None:
            app.terminate()
            try:
                app.wait(timeout=8)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()


if __name__ == "__main__":
    if sys.argv[1] == "--seed-local":
        seed_local(Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve())
        sys.exit(0)
    if sys.argv[1] == "--verify-local":
        run_app(Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve(), "local")
        sys.exit(0)
    if sys.argv[1] == "--seed-beta85":
        seed_beta85(Path(sys.argv[2]).resolve())
        sys.exit(0)
    if sys.argv[1] == "--verify-beta85":
        run_app(Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve(), "beta85")
        sys.exit(0)
    executable, root = map(lambda value: Path(value).resolve(), sys.argv[1:])
    for folder, version in (("clean", 0), ("upgrade", 2), ("upgrade-v8", 8), ("upgrade-v9", 9)):
        try:
            launch(executable, root / folder, version)
        except Exception as error:
            if os.environ.get("GITHUB_ACTIONS") == "true":
                print("::error file=desktop/scripts/test-installed.py::"
                      f"Packaged startup failed in {folder} ({type(error).__name__})", flush=True)
            raise
