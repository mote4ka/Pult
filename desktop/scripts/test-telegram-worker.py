"""Offline test of the actual detached Telegram worker and revocation boundary."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import uuid


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def check(binary, fixture, root):
    root.mkdir(parents=True, exist_ok=False)
    shutil.copy2(fixture, root / ("codex.exe" if os.name == "nt" else "codex"))
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR") if k in os.environ}
    for key in ("PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"):
        env[key] = str(root)
    file = root / "desktop.sqlite"
    file.with_suffix(".sound").write_text('"off"', encoding="utf-8")
    (root / "chat-workdir").mkdir()
    (root / "chat-workdir" / "finish").touch()
    identity = digest('["codex","fixture",null,null,null]')
    db = sqlite3.connect(file)
    for sql in sorted((Path(__file__).resolve().parents[1] / "src-tauri" / "migrations").glob("*.sql")):
        db.executescript(sql.read_text(encoding="utf-8"))
    db.execute("INSERT INTO profile_logins VALUES('codex', ?)", (identity,))
    db.commit()

    # Synthetic local approval. No token, internet request or real Telegram user.
    tg = sqlite3.connect(file.with_suffix(".telegram"))
    tg.execute("CREATE TABLE bridge(id INTEGER PRIMARY KEY,body TEXT NOT NULL,sealed BLOB)")
    config = {"scope": "test", "run": "run", "active": True, "owner": 123, "notices": ["done"],
              "access": {"control": True, "projects": ["first"]}}
    tg.execute("INSERT INTO bridge(id,body) VALUES(1,?)", (json.dumps(config),))
    tg.commit()
    rights = {k: "allow" if k in ("read", "write", "gitRead") else "deny" if k in ("outside", "mcp") else "ask"
              for k in "read write delete outside terminal install build gitRead gitWrite gitPublish githubRead githubWrite network mcp".split()}
    permit = {"scope": "test", "run": "run", "rights": digest(json.dumps(rights, separators=(",", ":")))}

    def submit(limit=None):
        op = str(uuid.uuid4())
        packet = {"file": str(file), "source": str(root / "legacy.sqlite"), "language": "ru", "remote": permit,
                  "review": None, "request": {"chat": "first", "project": "first", "text": "offline",
                  "generation": {"model": "test", "effort": None}, "revision": db.execute("SELECT revision FROM workspace").fetchone()[0],
                  "fresh": False, "profile": "codex", "identity": identity, "version": "0.1.0", "context": "",
                  "approval": None, "operation": op}}
        if limit is not None:
            packet["request"].update(subagents=True, maxSubagents=limit)
            packet["remote"] = dict(permit, limit=limit)
        subprocess.run([binary, "--pult-agent"], cwd=root, env=env, input=(json.dumps(packet) + "\n").encode(),
                       stdout=subprocess.DEVNULL, check=True, timeout=30)
        return op

    first = submit()
    assert db.execute("SELECT state, answer FROM turns").fetchall() == [("done", "offline result")]
    assert tg.execute("SELECT kind,ref FROM events").fetchall() == [("done", first)]
    # A worker cannot opt into delegation without the matching per-chat approval.
    submit(3)
    assert db.execute("SELECT COUNT(*) FROM turns").fetchone()[0] == 1
    config["targets"] = {"first": {"project": "first", "profile": "codex", "identity": identity, "limit": 3}}
    tg.execute("UPDATE bridge SET body=?", (json.dumps(config),))
    tg.commit()
    second = submit(3)
    assert db.execute("SELECT state, answer FROM turns ORDER BY rowid").fetchall() == [
        ("done", "offline result"), ("done", "offline agents=3 result")]
    assert tg.execute("SELECT kind,ref FROM events ORDER BY rowid").fetchall() == [("done", first), ("done", second)]
    config["access"]["control"] = False
    tg.execute("UPDATE bridge SET body=?", (json.dumps(config),))
    tg.commit()
    submit()
    submit(3)
    assert db.execute("SELECT COUNT(*) FROM turns").fetchone()[0] == 2
    assert tg.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 2
    tg.close()
    db.close()
    print("Verified detached remote submission, subagent limit, completion events and revoked permission without network access")


if __name__ == "__main__":
    check(*(Path(arg).resolve() for arg in sys.argv[1:]))
