#!/bin/bash
# Run a checkout without replacing /Applications/Pult.app.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $(uname -s) == Darwin ]] || { echo 'Для запуска нужна macOS.' >&2; exit 1; }
ensure_closed() {
  if /usr/bin/pgrep -x -u "$UID" pult-desktop >/dev/null; then
    echo 'Завершите Pult через ⌘Q и повторите запуск.' >&2
    exit 1
  fi
}
ensure_closed
/bin/bash scripts/xcode-build.sh
ensure_closed
dir=${PULT_DESKTOP_DATA_DIR:-"$HOME/Library/Application Support/app.pult.desktop"}
db="$dir/desktop.sqlite"
if [[ -f "$db" ]]; then
  schema=$(/usr/bin/sqlite3 -readonly "$db" 'PRAGMA user_version;')
  if [[ "$schema" =~ ^[0-8]$ ]]; then
    # Snapshot includes changes still in the WAL. Never replace an earlier copy.
    backup=$(mktemp -d "$dir/before-0.27.XXXXXXXX")
    (cd "$backup" && /usr/bin/sqlite3 -readonly "$db" '.backup desktop.sqlite' &&
      [[ $(/usr/bin/sqlite3 -readonly desktop.sqlite 'PRAGMA quick_check;') == ok ]])
    printf 'Копия базы перед обновлением сохранена в %s\n' "$backup"
  fi
fi
open src-tauri/target/release/bundle/macos/Pult.app
