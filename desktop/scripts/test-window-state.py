"""Verify the packaged Pult window in a disposable Windows profile, without logging in."""
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

assert os.name == 'nt'
user = c.WinDLL('user32', use_last_error=True)
user.SetThreadDpiAwarenessContext(c.c_void_p(-4))
user.GetDpiForWindow.argtypes = [w.HWND]
user.GetDpiForWindow.restype = w.UINT
callback = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
exe = Path(__file__).resolve().parents[1] / 'src-tauri/target/release/pult-desktop.exe'


def main_window(pid):
    found = []

    @callback
    def visit(hwnd, data):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(hwnd, c.byref(owner))
        if owner.value == pid and user.IsWindowVisible(hwnd):
            name = c.create_unicode_buffer(80)
            user.GetClassNameW(hwnd, name, 80)
            if name.value == 'Tauri Window':
                found.append(hwnd)
        return True

    user.EnumWindows(visit, 0)
    return found[0] if found else None


def wait_for(probe, reason):
    until = time.monotonic() + 16
    while time.monotonic() < until:
        result = probe()
        if result:
            return result
        time.sleep(0.1)
    raise AssertionError(reason)


def dimensions(hwnd):
    rect = w.RECT()
    assert user.GetClientRect(hwnd, c.byref(rect))
    return rect.right, rect.bottom


def verify(home):
    data = home / 'data'
    data.mkdir()
    (data / 'desktop.sound').write_text('"off"')
    state = data / 'window-state.json'
    environment = dict(SystemRoot=os.environ['SystemRoot'], WINDIR=os.environ['WINDIR'],
                       PATH=os.path.join(os.environ['SystemRoot'], 'System32'),
                       USERPROFILE=str(home), HOME=str(home), LOCALAPPDATA=str(home),
                       TEMP=str(home), TMP=str(home), APPDATA=str(home),
                       CODEX_HOME=str(home / 'empty'), PULT_DESKTOP_DATA_DIR=str(data),
                       PULT_DATA_DIR=str(home / 'legacy'), WEBVIEW2_USER_DATA_FOLDER=str(home / 'web'),
                       WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--disable-background-networking --host-resolver-rules="MAP * ~NOTFOUND"')

    def saved():
        return json.loads(state.read_text()) if state.exists() else {}

    normal = None
    for stage in range(3):
        process = subprocess.Popen([str(exe)], cwd=home, env=environment)
        hwnd = None
        try:
            hwnd = wait_for(lambda: main_window(process.pid), 'No test window')
            time.sleep(1.0)
            if stage == 0:
                assert user.MoveWindow(hwnd, 36, 64, 1047, 712, True)
                time.sleep(0.4)
                normal = dimensions(hwnd)
                scale = user.GetDpiForWindow(hwnd) / 96
                wait_for(lambda: abs(saved().get('width', 0) * scale - normal[0]) <= 1,
                         'Resize was not recorded')
                print('Saved client size', normal, 'at scale', scale)
            elif stage == 1:
                assert dimensions(hwnd) == normal, (dimensions(hwnd), normal)
                user.ShowWindow(hwnd, 3)
                wait_for(lambda: saved().get('maximized'), 'Maximize was not recorded')
                user.ShowWindow(hwnd, 6)
                time.sleep(0.8)
                assert saved()['maximized']
                print('Verified normal size, maximize and minimize')
            else:
                assert user.IsZoomed(hwnd), 'Maximized state lost on restart'
                user.ShowWindow(hwnd, 9)
                wait_for(lambda: not user.IsZoomed(hwnd), 'Restore failed')
                time.sleep(0.5)
                assert dimensions(hwnd) == normal, (dimensions(hwnd), normal)
                print('Verified maximized restart and normal size on restore', normal)
        finally:
            if hwnd and process.poll() is None and main_window(process.pid) == hwnd:
                user.PostMessageW(hwnd, 0x10, 0, 0)
            try:
                process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=6)
        time.sleep(0.5)


if __name__ == '__main__':
    with TemporaryDirectory(prefix='pult-window-', ignore_cleanup_errors=True) as folder:
        verify(Path(folder))
