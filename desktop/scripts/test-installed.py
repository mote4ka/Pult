"""Exercise the actual packaged app on a new, disposable CI data directory."""
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time


def verify(database, previous):
    if not database.is_file():
        return False
    with sqlite3.connect(database, timeout=1) as db:
        if db.execute("PRAGMA user_version").fetchone()[0] != 9:
            return False
        assert db.execute("SELECT COUNT(*) FROM agent_defaults").fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM agent_projects").fetchone() == (0,)
        assert db.execute("SELECT COUNT(*) FROM turn_context_info").fetchone() == (0,)
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        assert db.execute("SELECT id FROM chats").fetchone() == ("first",)
        if previous:
            assert db.execute("SELECT answer FROM turns WHERE chat='first'").fetchone() == ("preserved",)
            assert db.execute("SELECT session FROM chat_sessions WHERE chat='first'").fetchone() == ("test-session",)
        if previous == 8:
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
                migration, = sql.glob(f"{version:03d}_*.sql")
                db.executescript(migration.read_text(encoding="utf-8"))
            if previous == 8:
                db.execute("INSERT INTO project_files VALUES('first','test-folder','test-id')")
                db.execute("INSERT INTO turn_details VALUES(1,42,123,'[]')")
            assert db.execute("PRAGMA user_version").fetchone() == (previous,)
        db.close()

    env = dict(os.environ, PULT_DESKTOP_DATA_DIR=str(directory))
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    app = subprocess.Popen([binary], env=env, creationflags=flags)
    try:
        for _ in range(45):
            time.sleep(1)
            if app.poll() is not None:
                raise RuntimeError(f"Unexpected exit: {app.returncode}")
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
    launch(executable, root / "clean", 0)
    launch(executable, root / "upgrade", 2)
    launch(executable, root / "upgrade-v8", 8)
