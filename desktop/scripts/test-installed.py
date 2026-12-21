"""Exercise the actual packaged app on a new, disposable CI data directory."""
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time


def verify(database, existing):
    if not database.is_file():
        return False
    with sqlite3.connect(database, timeout=1) as db:
        if db.execute("PRAGMA user_version").fetchone()[0] != 8:
            return False
        assert db.execute("SELECT COUNT(*) FROM turn_context_info").fetchone() == (0,)
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        assert db.execute("SELECT id FROM chats").fetchone() == ("first",)
        if existing:
            assert db.execute("SELECT answer FROM turns WHERE chat='first'").fetchone() == ("preserved",)
            assert db.execute("SELECT session FROM chat_sessions WHERE chat='first'").fetchone() == ("test-session",)
    return True


def launch(binary, directory, existing):
    directory.mkdir(parents=True, exist_ok=False)
    database = directory / "desktop.sqlite"
    if existing:
        sql = Path(__file__).resolve().parents[1] / "src-tauri" / "migrations"
        with sqlite3.connect(database) as db:
            for filename in ("001_workspace.sql", "002_chat.sql"):
                db.executescript((sql / filename).read_text(encoding="utf-8"))
            db.executescript("""
                INSERT INTO turns VALUES(1,'first','codex','test','hello','','preserved','done','',1);
                INSERT INTO chat_sessions VALUES('first','codex','test','test-session',1);
            """)
        db.close()

    env = dict(os.environ, PULT_DESKTOP_DATA_DIR=str(directory))
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    app = subprocess.Popen([binary], env=env, creationflags=flags)
    try:
        for _ in range(45):
            time.sleep(1)
            if app.poll() is not None:
                raise RuntimeError(f"Unexpected exit: {app.returncode}")
            if verify(database, existing):
                time.sleep(2)
                assert app.poll() is None
                print("Verified", "upgrade from schema v2" if existing else "first launch", flush=True)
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
    launch(executable, root / "clean", False)
    launch(executable, root / "upgrade", True)
