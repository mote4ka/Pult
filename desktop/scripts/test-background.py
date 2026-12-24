"""Run real Pult child processes against the offline agent_fixture binary."""
import hashlib
import json
import os
from multiprocessing import get_context
from pathlib import Path
import shutil
import sqlite3
import socket
import subprocess
import sys
import time
import uuid


def until(predicate, seconds=18):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.08)
    raise AssertionError("Timed out waiting for background worker state")


def temporary_parent(binary, root, env, packet, close):
    # Emulate an app process exiting while a turn is active. The worker must
    # continue even after the OS has closed both ends owned by this parent.
    proc = subprocess.Popen([binary, "--pult-agent"], cwd=root, env=env, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, text=True, encoding="utf-8")
    proc.stdin.write(json.dumps(packet) + "\n")
    proc.stdin.flush()
    assert json.loads(proc.stdout.readline()) == {"Event": {"kind": "running"}}
    assert close.wait(timeout=20)
    assert proc.poll() is None


def reconnect(queue, operation, identity):
    # Only the disposable test database and the worker started above are used.
    lease = queue.execute("SELECT lease FROM jobs WHERE operation=?", (operation,)).fetchone()[0]
    def digest(s):
        return hashlib.sha256(s.encode()).hexdigest()
    if os.name == "nt":
        conn = open("\\\\.\\pipe\\pult-" + digest(lease), "r+b", buffering=0)
    else:
        sock = socket.socket(socket.AF_UNIX)
        sock.settimeout(8)
        sock.connect("/tmp/pult-" + digest(lease)[:32] + "/events")
        conn = sock.makefile("rwb", buffering=0)
    with conn:
        assert conn.read(64) == digest("host/" + lease).encode()
        conn.write(digest("window/" + lease).encode())
        seen = set()
        for line in conn:
            data = json.loads(line)
            if "Event" in data:
                seen.add(data["Event"]["kind"])
            if "accepted" in seen:
                break
        assert {"running", "identity", "accepted"} <= seen, seen
        change = [9, {"Steer": {"operation": operation, "chat": "b", "profile": "codex",
                      "identity": identity, "text": "after restart", "afterStep": 0}}]
        conn.write((json.dumps(change) + "\n").encode())
        assert any(json.loads(line) == {"Reply": [9, None]} for line in conn)


def check(binary, fixture, root):
    root.mkdir(parents=True, exist_ok=False)
    tool = root / ("codex.exe" if os.name == "nt" else "codex")
    shutil.copy2(fixture, tool)
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR") if k in os.environ}
    for key in ("PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"):
        env[key] = str(root)
    file = root / "desktop.sqlite"
    # Do not play desktop alerts for synthetic completions on a developer machine.
    file.with_suffix(".sound").write_text('"off"', encoding="utf-8")
    db = sqlite3.connect(file, timeout=3)
    for sql in sorted((Path(__file__).resolve().parents[1] / "src-tauri" / "migrations").glob("*.sql")):
        db.executescript(sql.read_text(encoding="utf-8"))
    db.executemany("INSERT INTO chats(id,project) VALUES(?,'first')", [(x,) for x in ("b", "c", "d")])
    db.commit()
    identity = hashlib.sha256(b'["codex","fixture",null,null,null]').hexdigest()
    workers = {}

    def send(proc, packet):
        proc.stdin.write(json.dumps(packet) + "\n")
        proc.stdin.flush()

    def packet(chat):
        return {"file": str(file), "source": str(root / "legacy.sqlite"), "language": "en",
                    "review": None, "request": {"chat": chat, "project": "first", "text": "offline",
                    "generation": {"model": "test", "effort": None}, "revision": 0, "fresh": False,
                    "profile": "codex", "identity": identity, "version": "0.1.0", "context": "",
                    "approval": None, "operation": str(uuid.uuid4())}}

    def start(chat):
        proc = subprocess.Popen([binary, "--pult-agent"], cwd=root, env=env, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, text=True, encoding="utf-8")
        request = packet(chat)
        workers[chat] = proc, request["request"]["operation"]
        send(proc, request)
        return proc

    def rows():
        return dict(db.execute("SELECT chat,state FROM turns"))

    context = get_context("spawn")
    close = context.Event()
    second = packet("b")
    parent = context.Process(target=temporary_parent, args=(binary, root, env, second, close))
    parent.start()
    try:
        first = start("first")
        until(lambda: len(rows()) == 2)
        until(lambda: db.execute("SELECT COUNT(*) FROM turns t JOIN turn_details d ON d.turn=t.id "
                                 "WHERE t.state='stopped' AND t.answer='offline '").fetchone()[0] == 2)
        queue = sqlite3.connect(root / "desktop.agents", timeout=3)
        third = start("c")
        until(lambda: queue.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 3)
        fourth = start("d")
        until(lambda: queue.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 4)
        assert set(rows()) == {"first", "b"}
        queue.execute("UPDATE jobs SET cancelled=1 WHERE chat='d'")
        queue.commit()
        assert fourth.wait(timeout=6) == 0
        close.set()
        parent.join(timeout=6)
        assert parent.exitcode == 0
        reconnect(queue, second["request"]["operation"], identity)
        assert "after restart" in db.execute("SELECT text FROM turns WHERE chat='b'").fetchone()[0]
        assert rows()["b"] == "stopped"  # Placeholder until the worker saves its result.
        send(first, [1, {"Steer": {"operation": workers["first"][1], "chat": "first",
                    "profile": "codex", "identity": identity, "text": "follow-up", "afterStep": 0}}])
        until(lambda: "follow-up" in db.execute("SELECT text FROM turns WHERE chat='first'").fetchone()[0])
        send(first, [0, "Stop"])
        assert first.wait(timeout=6) == 0
        packets = [json.loads(line) for line in first.stdout]
        assert {"Reply": [1, None]} in packets, packets
        assert "End" in packets[-1]
        stages = {p["Event"]["value"] for p in packets if p.get("Event", {}).get("kind") == "stage"}
        assert {"version", "startup", "config", "account", "quota", "models", "thread", "confirm"} <= stages, stages
        assert db.execute("SELECT answer FROM turns WHERE chat='first'").fetchone()[0] == "offline "
        until(lambda: "c" in rows())
        (root / "chat-workdir" / "finish").touch()
        assert third.wait(timeout=10) == 0
        until(lambda: queue.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 0)
        assert rows() == {"first": "stopped", "b": "done", "c": "done"}, rows()
        assert db.execute("SELECT COUNT(*) FROM turns WHERE answer='offline result'").fetchone()[0] == 2
        assert queue.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 0
        queue.close()
        print("Verified connection stages, checkpoints, two parallel workers, queue, cancellation, follow-up, replay and steering after parent exit and cleanup")
    finally:
        close.set()
        if (root / "chat-workdir").is_dir():
            (root / "chat-workdir" / "finish").touch()
        parent.join(timeout=6)
        if parent.is_alive():
            parent.terminate()
            parent.join(timeout=6)
        for proc, _ in workers.values():
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=6)
        db.close()


if __name__ == "__main__":
    check(*(Path(arg).resolve() for arg in sys.argv[1:]))
