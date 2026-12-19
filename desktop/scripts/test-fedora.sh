#!/usr/bin/env bash
# Runs inside a disposable Fedora container on a clean runner.
set -euo pipefail
cd /rpm
sha256sum -c SHA256SUMS
dnf install -y ./*.rpm xorg-x11-server-Xvfb dbus-daemon shadow-utils util-linux dejavu-sans-fonts
app=$(rpm -qlp ./*.rpm | grep '^/usr/bin/[^/]*$')
test -x "$app"
ldd "$app" | tee /tmp/libs
if grep -q 'not found' /tmp/libs; then exit 1; fi

useradd -m tester
Xvfb :99 -ac -screen 0 1280x800x24 -nolisten tcp &
export DISPLAY=:99 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
# Nested user namespaces are unavailable inside the CI container.
export WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
export PULT_DESKTOP_DATA_DIR=/home/tester/pult-ci
sleep 2
runuser -u tester -- dbus-run-session -- "$app" &
pid=$!
for _ in {1..40}; do
  sleep 1
  kill -0 "$pid"
  # The first React -> Tauri workspace request migrates the database.
  if test -s "$PULT_DESKTOP_DATA_DIR/desktop.sqlite"; then
    sleep 2
    kill -0 "$pid"
    echo "Fedora desktop startup and IPC passed"
    exit 0
  fi
done
echo "No workspace request from the WebView" >&2
exit 1
