"""Exercise the real dispatcher and background worker with an offline Codex fixture."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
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
    raise AssertionError("Timed out waiting for the offline worker")


def check_suspension(binary, opts, db, work, boot, request):
    # Suspend only the disposable worker. A second window must not be able to
    # restart its operation, even if the fixture has already produced a reply.
    chat = str(uuid.uuid4())
    db.execute("INSERT INTO chats(id,project) VALUES(?,'first')", (chat,))
    db.commit()
    operation = str(uuid.uuid4())
    revision, = db.execute("SELECT revision FROM workspace").fetchone()
    request = dict(request, chat=chat, operation=operation, revision=revision, fresh=False, text="wake-fixture")
    data = json.dumps({**boot, "language": "en", "review": None, "request": request}) + "\n"
    finish = work / "finish"
    finish.unlink()
    log = work / "starts.jsonl"
    count = len(log.read_text().splitlines())
    agent = [binary, "--pult-agent"]
    worker = subprocess.Popen(agent, stdin=subprocess.PIPE, stdout=subprocess.PIPE, **opts)
    try:
        worker.stdin.write(data)
        worker.stdin.close()
        until(lambda: db.execute("SELECT state,answer FROM turns WHERE chat=?", (chat,)).fetchall()
              == [("stopped", "offline ")])
        worker.send_signal(signal.SIGSTOP)
        try:
            until(lambda: os.WIFSTOPPED(os.waitpid(worker.pid, os.WUNTRACED | os.WNOHANG)[1]), 5)
            finish.touch()
            duplicate = subprocess.run(agent, input=data, timeout=10, capture_output=True, check=True, **opts)
            assert json.loads(duplicate.stdout.splitlines()[-1]).get("End"), duplicate.stdout
        finally:
            worker.send_signal(signal.SIGCONT)
        assert worker.wait(timeout=15) == 0
        assert json.loads(worker.stdout.read().splitlines()[-1]) == {"End": None}
        starts = log.read_text().splitlines()[count:]
        assert len(starts) == 1 and json.loads(starts[0])[1] == "wake-fixture", starts
        assert db.execute("SELECT profile,identity,state,answer FROM turns WHERE chat=?", (chat,)).fetchall() == [
            (request["profile"], request["identity"], "done", "offline result")]
        assert db.execute("SELECT COUNT(*) FROM operations WHERE id=?", (operation,)).fetchone() == (1,)
        print("Verified suspended worker, blocked duplicate, unchanged account and one saved reply")
    finally:
        finish.touch()
        if worker.poll() is None:
            worker.kill()
            worker.wait(timeout=5)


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
        # The same dispatcher must hand off across two distinct, isolated test
        # profiles in new threads, without ever reopening a real Codex profile.
        original_thread = starts[0][0]
        pool = []
        for n in (2, 3):
            profile = str(uuid.UUID(int=n))
            db.execute("INSERT INTO profiles(id,name,provider,enabled) VALUES(?,?,'codex',1)", (profile, f"Test {n}"))
            other = hashlib.sha256(f'["codex","{profile}",null,null,null]'.encode()).hexdigest()
            pool.append({"profile":profile, "identity":other, "version":"0.1.0"})
        db.commit()
        packet["request"].update(text="pool-fixture",operation=str(uuid.uuid4()),
                                 revision=db.execute("SELECT revision FROM workspace").fetchone()[0],fresh=True)
        packet["night"]["Watch"].update(pool=pool, deadline=int(time.time())+120)
        subprocess.run([binary, "--pult-agent"], input=json.dumps(packet) + "\n",
                       timeout=25, capture_output=True, check=True, **opts)
        until(lambda: db.execute("SELECT profile,state FROM turns ORDER BY id DESC LIMIT 3").fetchall() ==
              [(pool[1]["profile"],"done"),(pool[0]["profile"],"failed"),("codex","failed")], 45)
        completed, second, first = [row[0] for row in db.execute("SELECT id FROM turns ORDER BY id DESC LIMIT 3")]
        receipt = db.execute("SELECT info FROM turn_context_info WHERE turn=?", (completed,)).fetchone()
        assert receipt and json.loads(receipt[0])["shared"] == [
            {"id": first, "shortened": False}, {"id": second, "shortened": False}
        ], receipt
        starts = [json.loads(line) for line in (work / "starts.jsonl").read_text().splitlines()][2:]
        assert len(starts) == 3 and len(set(t[0] for t in starts)) == 3, starts
        assert all(thread != original_thread for thread, _ in starts)
        assert "second-progress" not in starts[1][1] and "second-progress" in starts[2][1]
        for _, task in starts[1:]:
            assert "pool-fixture" in task and "offline" in task and "night-fixture" not in task, task
        assert not host.execute("SELECT 1 FROM waits").fetchone()
        print("Verified three accounts, quota handoffs, distinct threads and bounded progress")
        if sys.platform == "darwin":
            check_suspension(binary, opts, db, work, boot, packet["request"])
    finally:
        host.execute("UPDATE host SET epoch=''")
        host.commit()
        service.wait(timeout=12)
        host.close()
        db.close()


if __name__ == "__main__":
    check(*(Path(arg).resolve() for arg in sys.argv[1:]))
