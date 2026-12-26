"""Exercise the real dispatcher and background worker with an offline Codex fixture."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid


def until(predicate, seconds=25):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.1)
    raise AssertionError("Timed out waiting for night task")


def check(binary, fixture, root):
    root.mkdir(parents=True, exist_ok=False)
    shutil.copy2(fixture, root / ("codex.exe" if os.name == "nt" else "codex"))
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR") if k in os.environ}
    for key in ("PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"):
        env[key] = str(root)
    file = root / "desktop.sqlite"
    file.with_suffix(".sound").write_text('"off"', encoding="utf-8")
    work = root / "chat-workdir"
    work.mkdir()
    (work / "finish").touch()
    (work / "night-test").touch()
    desktop = Path(__file__).resolve().parents[1]
    version = json.loads((desktop / "package.json").read_text(encoding="utf-8"))["version"]
    db = sqlite3.connect(file)
    for sql in sorted((desktop / "src-tauri" / "migrations").glob("*.sql")):
        db.executescript(sql.read_text(encoding="utf-8"))
    db.commit()
    host = sqlite3.connect(file.with_suffix(".night"))
    host.execute("CREATE TABLE host(id INTEGER PRIMARY KEY, version TEXT,epoch TEXT,ping INTEGER)")
    host.execute("INSERT INTO host VALUES(1,?,'test',0)", (version,))
    host.commit()
    boot = {"file": str(file), "source": str(root / "legacy.sqlite")}
    opts = dict(cwd=root, env=env, text=True, encoding="utf-8")
    service = subprocess.Popen([binary, "--pult-service"], stdin=subprocess.PIPE, **opts)
    try:
        service.stdin.write(json.dumps(boot))
        service.stdin.close()
        until(lambda: host.execute("SELECT ping FROM host").fetchone()[0] > 0)
        identity = hashlib.sha256(b'["codex","fixture",null,null,null]').hexdigest()
        packet = {**boot, "language": "en", "review": None,
                  "night": {"Watch": {"epoch": "test", "deadline": int(time.time()) + 120}},
                  "request": {"chat": "first", "project": "first", "text": "night-fixture",
                              "generation": {"model": "test", "effort": None}, "revision": 0,
                              "fresh": False, "profile": "codex", "identity": identity,
                              "version": "0.1.0", "context": "", "approval": None,
                              "operation": str(uuid.uuid4())}}
        result = subprocess.run([binary, "--pult-agent"], input=json.dumps(packet) + "\n",
                                timeout=25, capture_output=True, check=True, **opts)
        assert host.execute("SELECT state FROM waits").fetchall() == [("waiting",)], result.stdout
        assert db.execute("SELECT state FROM turns").fetchall() == [("failed",)]
        until(lambda: db.execute("SELECT state FROM turns ORDER BY id").fetchall() ==
              [("failed",), ("done",)])
        assert not host.execute("SELECT 1 FROM waits").fetchone()
        ping = host.execute("SELECT ping FROM host").fetchone()[0]
        until(lambda: host.execute("SELECT ping FROM host").fetchone()[0] > ping)
        starts = [json.loads(line) for line in (work / "starts.jsonl").read_text().splitlines()]
        assert len(starts) == 2 and starts[0][0] == starts[1][0], starts
        assert starts[0][1] == "night-fixture" and starts[1][1].startswith("Continue the previous")
        assert db.execute("SELECT COUNT(*) FROM operations").fetchone()[0] == 2
        print("Verified quota wait, detached dispatch, same thread and a single continuation")
    finally:
        host.execute("UPDATE host SET epoch=''")
        host.commit()
        service.wait(timeout=12)
        host.close()
        db.close()


if __name__ == "__main__":
    check(*(Path(arg).resolve() for arg in sys.argv[1:]))
