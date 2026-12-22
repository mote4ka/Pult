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
tag=mac-0.9.5-beta.34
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
  git)
    [[ $GIT_TERMINAL_PROMPT == 0 && " $* " == *' ls-remote --refs --tags --sort=-version:refname https://github.com/mote4ka/Pult.git '* ]]
    [[ ${FAIL:-} != git ]] || exit 128
    printf 'abc\trefs/tags/%s\n' 'mac-99.0.0-beta.1-extra' 'mac-0.10.0-beta.12' 'mac-0.10.0-beta.9' 'mac-0.9.9-beta.99' ;;
  curl)
    if [[ ${!#} == 'https://api.github.com/repos/mote4ka/Pult/releases?per_page=100' ]]; then
      if [[ ${DENIED:-} == 403 ]]; then echo 'Forbidden'; exit 56; fi
      cat "$MOCK_DIR/releases.json"
      exit 0
    fi
    if [[ ${!#} == 'https://github.com/mote4ka/Pult/releases/download/mac-0.10.0-beta.12/SHA256SUMS' ]]; then
      case ${FAIL:-} in
        empty) exit 22 ;;
        duplicate) cat "$MOCK_DIR/sums" "$MOCK_DIR/sums" ;;
        forged) printf '%064d  Pult-macOS.zip\n' 0 ;;
        other) sed 's/Pult-macOS.zip/another.zip/' "$MOCK_DIR/sums" ;;
        *) cat "$MOCK_DIR/sums" ;;
      esac
      exit 0
    fi
    if [[ " $* " == *' https://github.com/mote4ka/Pult/releases/download/mac-0.10.0-beta.12/Pult-macOS.zip '* ]]; then
      cp "$MOCK_DIR/fixture file.zip" "${!#}"
      exit 0
    fi
    [[ " $* " == *' https://github.com/mote4ka/Pult/releases/download/mac-0.9.5-beta.34/Pult-macOS.zip '* ]]
    cp "$MOCK_DIR/fixture file.zip" "${!#}" ;;
  ditto)
    dest=${!#}
    if [[ $1 == -x ]]; then
      mkdir -p "$dest/Pult.app/Contents/MacOS"
      echo "${PACKAGE_VERSION:-0.9.5}" > "$dest/Pult.app/version"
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
for cmd in git uname sysctl pgrep curl ditto plutil codesign lipo mv open; do ln -s mock "bin/$cmd"; done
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
echo 0.9.6 > "$app/version"
reject "$tag" "$hash"
echo 0.7.1 > "$app/version"
reject mac-0.7.1-beta.18 "$hash"
echo 0.4.1 > "$app/version"
for cause in running signature arch backup rename; do
  FAIL="$cause" reject "$tag" "$hash" 'fixture file.zip'
done
[[ -n $(find "$data/backups" -name Pult.app.zip -print) ]]
/bin/bash fixture.sh "$tag" "$hash" 'fixture file.zip'
[[ -f opened && $(cat "$app/version") == 0.9.5 ]]
for backup in "$data"/backups/*; do
  cmp "$data/desktop.sqlite" "$backup/desktop.sqlite"
  cmp "$data/desktop.sqlite-wal" "$backup/desktop.sqlite-wal"
  if [[ -f "$backup/Pult.app.zip" ]]; then [[ $(cat "$backup/Pult.app.zip") == 0.4.1 ]]; fi
done
echo 0.7.10 > "$app/version"
/bin/bash fixture.sh "$tag" "$hash" 'fixture file.zip'
[[ $(cat "$app/version") == 0.9.5 ]]
/bin/mv "$app" "$sandbox/retired.app"
/bin/bash fixture.sh "$tag" "$hash"
[[ $(cat "$app/version") == 0.9.5 ]]
# The automatic channel must select the highest Mac version/build, not
# GitHub Latest, a draft, a lexicographically greater tag or an older asset.
cp "$here/MacRelease.swift" .
cat > releases.json <<JSON
[
  {"tag_name":"v2.0.0-beta.14","draft":false,"assets":[]},
  {"tag_name":"mac-1.0.0-beta.13","draft":true,"assets":[]},
  {"tag_name":"mac-0.9.9-beta.99","draft":false,"assets":[]},
  {"tag_name":"mac-0.10.0-beta.9","draft":false,"assets":[]},
  {"tag_name":"mac-0.10.0-beta.12","draft":false,"assets":[{"name":"Pult-macOS.zip","state":"uploaded","digest":"sha256:$hash"}]}
]
JSON
printf '%s  Pult-macOS.zip\n%s  update-macos.sh\n' "$hash" "$hash" > sums
if [[ $(uname -s) == Darwin ]]; then
  xcrun swift MacRelease.swift < releases.json > result
  [[ $(cat result) == "mac-0.10.0-beta.12 $hash" ]]
  if sed "s/$hash/invalid/" releases.json | xcrun swift MacRelease.swift >/dev/null 2>&1; then exit 1; fi
  # Execute the shared scheme against the fixture instead of /Applications.
  mkdir -p 'test copy/scripts'
  cp -R "$here/../Pult.xcodeproj" 'test copy/'
  cp MacRelease.swift 'test copy/scripts/'
  cp fixture.sh 'test copy/scripts/update-macos.sh'
  xcodebuild -project 'test copy/Pult.xcodeproj' -scheme 'Pult Update' -destination 'platform=macOS' \
    -derivedDataPath "$sandbox/DerivedData" MOCK_DIR="$sandbox" PULT_DESKTOP_DATA_DIR="$data" \
    PACKAGE_VERSION=0.10.0 DENIED=403 build
  [[ $(cat "$app/version") == 0.10.0 ]]
  echo 0.9.5 > "$app/version"
else
  # Linux has no Xcode. Exercise the shell boundary with the same Swift output.
  printf '#!/bin/bash\ncat >/dev/null\necho "mac-0.10.0-beta.12 %s"\n' "$hash" > bin/xcrun
  chmod +x bin/xcrun
fi
mv opened previous-launch
/bin/bash fixture.sh --check | grep 'mac-0.10.0-beta.12'
[[ ! -e opened && $(cat "$app/version") == 0.9.5 ]]
reject --latest
echo 0.10.1 > "$app/version"
PACKAGE_VERSION=0.10.0 reject --latest
echo 0.9.9 > "$app/version"
export PACKAGE_VERSION=0.10.0
/bin/bash fixture.sh --latest
[[ -f opened && $(cat "$app/version") == 0.10.0 ]]
mv opened latest-launch
/bin/bash fixture.sh --latest | grep 'уже установлен'
[[ ! -e opened ]]
# A failed API call may return a non-JSON body and curl status 56.
export DENIED=403
/bin/bash fixture.sh --check | grep 'mac-0.10.0-beta.12'
echo 0.9.2 > "$app/version"
for cause in git empty duplicate other forged; do
  FAIL="$cause" reject --latest
done
/bin/bash fixture.sh --latest
[[ -f opened && $(cat "$app/version") == 0.10.0 ]]
echo 'macOS updater mock checks passed'
