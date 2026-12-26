"""Exercise the actual packaged app on a new, disposable CI data directory."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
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


def verify(database, previous):
    if not database.is_file():
        return False
    with sqlite3.connect(database, timeout=1) as db:
        if db.execute("PRAGMA user_version").fetchone()[0] != 9:
            return False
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
    executable, root = map(lambda value: Path(value).resolve(), sys.argv[1:])
    for folder, version in (("clean", 0), ("upgrade", 2), ("upgrade-v8", 8), ("upgrade-v9", 9)):
        try:
            launch(executable, root / folder, version)
        except Exception as error:
            if os.environ.get("GITHUB_ACTIONS") == "true":
                print("::error file=desktop/scripts/test-installed.py::"
                      f"Packaged startup failed in {folder} ({type(error).__name__})", flush=True)
            raise
