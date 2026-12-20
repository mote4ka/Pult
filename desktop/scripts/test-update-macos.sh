#!/bin/bash
# Keep every install, process check and launch inside a disposable fixture.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/pult-test.XXXXXXXX")
trap 'rm -rf "$sandbox"' EXIT
cd "$sandbox"
export HOME="$sandbox/user home" MOCK_DIR="$sandbox" PULT_DESKTOP_DATA_DIR=''
app="$sandbox/Programs/Pult.app"
data="$HOME/Library/Application Support/app.pult.desktop"
mkdir -p bin "$data" "$app"
printf '0.4.1\n' > "$app/version"
printf 'database' > "$data/desktop.sqlite"
printf 'pending' > "$data/desktop.sqlite-wal"
printf 'local package' > 'fixture file.zip'
tag=mac-0.7.10-beta.34
hash=$(shasum -a 256 'fixture file.zip')
hash=${hash%% *}
sed -e 's|^export PATH=.*|export PATH="$MOCK_DIR/bin:/usr/bin:/bin:/usr/sbin:/sbin"|' \
    -e 's|/Applications|"$MOCK_DIR/Programs"|g' "$here/update-macos.sh" > fixture.sh
if grep -q '/Applications' fixture.sh; then exit 1; fi

cat > bin/mock <<'MOCK'
#!/bin/bash
set -eu
case "${0##*/}" in
  uname) echo Darwin ;;
  sysctl) echo 1 ;;
  pgrep) [[ ${FAIL:-} == running ]] ;;
  curl)
    [[ " $* " == *' https://github.com/mote4ka/Pult/releases/download/mac-0.7.10-beta.34/Pult-macOS.zip '* ]]
    cp 'fixture file.zip' "${!#}" ;;
  ditto)
    dest=${!#}
    if [[ $1 == -x ]]; then
      mkdir -p "$dest/Pult.app/Contents/MacOS"
      echo 0.7.10 > "$dest/Pult.app/version"
      touch "$dest/Pult.app/Contents/MacOS/pult-desktop"
      chmod +x "$dest/Pult.app/Contents/MacOS/pult-desktop"
    else
      [[ ${FAIL:-} != backup ]] || exit 1
      cp "$MOCK_DIR/Programs/Pult.app/version" "$dest"
    fi ;;
  plutil)
    path=${!#}
    case "$2" in
      CFBundleIdentifier) echo "${IDENTIFIER:-app.pult.desktop}" ;;
      CFBundleShortVersionString) cat "${path%/Contents/Info.plist}/version" ;;
      CFBundleExecutable) echo pult-desktop ;;
    esac ;;
  codesign) [[ $1 == --verify && ${FAIL:-} != signature ]] ;;
  lipo) [[ $3 == arm64 && ${FAIL:-} != arch ]] ;;
  mv)
    if [[ ${FAIL:-} == rename && $1 == */new/Pult.app ]]; then exit 1; fi
    exec /bin/mv "$@" ;;
  open) [[ $1 == "$MOCK_DIR/Programs/Pult.app" ]] && touch "$MOCK_DIR/opened" ;;
  *) exit 1 ;;
esac
MOCK
chmod +x bin/mock
for cmd in uname sysctl pgrep curl ditto plutil codesign lipo mv open; do ln -s mock "bin/$cmd"; done
reject() {
  local before
  before=$(cat "$app/version")
  if /bin/bash fixture.sh "$@" >log 2>&1; then echo 'Expected failure' >&2; exit 1; fi
  [[ $(cat "$app/version") == "$before" && ! -e opened ]]
  [[ $(cat "$data/desktop.sqlite-wal") == pending ]]
}
reject "$tag" "$(printf '%064d' 0)" 'fixture file.zip'
reject '../bad-tag' "$hash"
IDENTIFIER=other.app reject "$tag" "$hash"
echo 0.10.0 > "$app/version"
reject "$tag" "$hash"
echo 0.7.11 > "$app/version"
reject "$tag" "$hash"
echo 0.7.1 > "$app/version"
reject mac-0.7.1-beta.18 "$hash"
echo 0.4.1 > "$app/version"
for cause in running signature arch backup rename; do
  FAIL="$cause" reject "$tag" "$hash" 'fixture file.zip'
done
[[ -n $(find "$data/backups" -name Pult.app.zip -print) ]]
/bin/bash fixture.sh "$tag" "$hash" 'fixture file.zip'
[[ -f opened && $(cat "$app/version") == 0.7.10 ]]
for backup in "$data"/backups/*; do
  cmp "$data/desktop.sqlite" "$backup/desktop.sqlite"
  cmp "$data/desktop.sqlite-wal" "$backup/desktop.sqlite-wal"
  if [[ -f "$backup/Pult.app.zip" ]]; then [[ $(cat "$backup/Pult.app.zip") == 0.4.1 ]]; fi
done
echo 0.7.9 > "$app/version"
/bin/bash fixture.sh "$tag" "$hash" 'fixture file.zip'
[[ $(cat "$app/version") == 0.7.10 ]]
/bin/mv "$app" "$sandbox/retired.app"
/bin/bash fixture.sh "$tag" "$hash"
[[ $(cat "$app/version") == 0.7.10 ]]
echo 'macOS updater mock checks passed'
