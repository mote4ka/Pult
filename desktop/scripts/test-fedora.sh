#!/usr/bin/env bash
# Runs inside a disposable Fedora container on a clean runner.
set -euo pipefail
cd /rpm
sha256sum -c SHA256SUMS
dnf install -y ./*.rpm python3 xorg-x11-server-Xvfb dbus-daemon shadow-utils util-linux dejavu-sans-fonts
app=$(rpm -qlp ./*.rpm | grep '^/usr/bin/[^/]*$')
test -x "$app"
ldd "$app" | tee /tmp/libs
if grep -q 'not found' /tmp/libs; then exit 1; fi

useradd -m tester
Xvfb :99 -ac -screen 0 1280x800x24 -nolisten tcp &
export DISPLAY=:99 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
# Nested user namespaces are unavailable inside the CI container.
export WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
sleep 2
data=/home/tester/pult-ci
runuser -u tester -- dbus-run-session -- python3 /checks/scripts/test-installed.py "$app" "$data"
if [[ -x /checks/scripts/inline-web-probe ]]; then
  runuser -u tester -- dbus-run-session -- /checks/scripts/inline-web-probe
fi
package=$(rpm -qp --qf '%{NAME}' ./*.rpm)
profile=/home/tester/.local/share/app.pult.desktop/profiles/fixture
runuser -u tester -- mkdir -p "$profile"
runuser -u tester -- touch "$profile/preserved"
db=/home/tester/.local/share/app.pult.desktop/desktop.sqlite
runuser -u tester -- cp "$data/upgrade/desktop.sqlite" "$db"
sha256sum "$db" > /tmp/retained.sha256
rpm -U --replacepkgs ./*.rpm
test -x "$app" && test -f "$profile/preserved" || exit 1
sha256sum -c /tmp/retained.sha256
rpm -e "$package"
test ! -e "$app"
test -f "$profile/preserved"
sha256sum -c /tmp/retained.sha256
echo "Fedora launch, migration, reinstall and uninstall passed"
