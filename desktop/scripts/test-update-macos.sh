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
tag=mac-0.9.7-beta.34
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
    [[ $3 == rev-parse && $5 == HEAD ]] || exit 1
    printf '%040d\n' 1 ;;
  gh)
    [[ "$1 $2 $3" == 'api --hostname github.com' ]] || exit 1
    case "$4" in
      'repos/mote4ka/Pult/actions/workflows/desktop.yml/runs?branch=integration%2Fpult-031&head_sha=0000000000000000000000000000000000000001&event=workflow_dispatch&status=success&per_page=10')
        [[ ${FAIL:-} != norun ]] || exit 0
        echo 87 ;;
      repos/mote4ka/Pult/actions/runs/87/artifacts)
        [[ ${FAIL:-} != expired ]] || exit 0
        sha=1
        if [[ ${FAIL:-} == commit ]]; then sha=2; fi
        printf '123\tsha256:%s\t%040d\n' "$OUTER_HASH" "$sha" ;;
      repos/mote4ka/Pult/actions/artifacts/123/zip)
        [[ ${FAIL:-} != download ]] || exit 1
        cat "$MOCK_DIR/actions.zip" ;;
      *) exit 1 ;;
    esac ;;
  curl)
    if [[ ${!#} == 'https://api.github.com/repos/mote4ka/Pult/releases?per_page=100' ]]; then
      if [[ ${DENIED:-} == 403 ]]; then echo 'Forbidden'; exit 56; fi
      cat "$MOCK_DIR/releases.json"
      exit 0
    fi
    if [[ ${!#} == 'https://github.com/mote4ka/Pult/releases/latest/download/latest.json' ]]; then
      [[ ${FAIL:-} != feed ]] || exit 22
      echo '{"version":"0.10.0-beta.12"}'
      exit 0
    fi
    if [[ ${!#} == 'https://github.com/mote4ka/Pult/releases/download/v0.10.0-beta.12/SHA256SUMS' ]]; then
      case ${FAIL:-} in
        empty) exit 22 ;;
        duplicate) cat "$MOCK_DIR/sums" "$MOCK_DIR/sums" ;;
        forged) printf '%064d  Pult-macOS.zip\n' 0 ;;
        other) sed 's/Pult-macOS.zip/another.zip/' "$MOCK_DIR/sums" ;;
        *) cat "$MOCK_DIR/sums" ;;
      esac
      exit 0
    fi
    if [[ " $* " == *' https://github.com/mote4ka/Pult/releases/download/v0.10.0-beta.12/Pult-macOS.zip '* ]]; then
      cp "$MOCK_DIR/fixture file.zip" "${!#}"
      exit 0
    fi
    [[ " $* " == *' https://github.com/mote4ka/Pult/releases/download/mac-0.9.7-beta.34/Pult-macOS.zip '* ]]
    cp "$MOCK_DIR/fixture file.zip" "${!#}" ;;
  ditto)
    dest=${!#}
    if [[ $1 == -x ]]; then
      mkdir -p "$dest/Pult.app/Contents/MacOS"
      echo "${PACKAGE_VERSION:-0.9.7}" > "$dest/Pult.app/version"
      touch "$dest/Pult.app/Contents/MacOS/pult-desktop"
      chmod +x "$dest/Pult.app/Contents/MacOS/pult-desktop"
    else
      [[ ${FAIL:-} != backup ]] || exit 1
      cp "$MOCK_DIR/Programs/Pult.app/version" "$dest"
    fi ;;
  plutil)
    path=${!#}
    case "$2" in
      version)
        if [[ $path == - ]]; then
          cat >/dev/null
          echo 0.10.0-beta.12
        else
          echo "$PACKAGE_VERSION"
        fi ;;
      CFBundleIdentifier) echo "${IDENTIFIER:-app.pult.desktop}" ;;
      CFBundleShortVersionString) cat "${path%/Contents/Info.plist}/version" ;;
      CFBundleExecutable) echo pult-desktop ;;
    esac ;;
  codesign) [[ $1 == --verify && ${FAIL:-} != signature ]] ;;
  lipo) [[ $3 == arm64 && ${FAIL:-} != arch ]] ;;
  mv)
    if [[ ${FAIL:-} == interrupt && $2 == */previous.app ]]; then
      /bin/mv "$@"
      touch "$MOCK_DIR/interrupted"
      kill -TERM "$PPID"
      exit 0
    fi
    if [[ ${FAIL:-} == rename && $1 == */new/Pult.app ]]; then exit 1; fi
    exec /bin/mv "$@" ;;
  open) [[ $1 == "$MOCK_DIR/Programs/Pult.app" ]] && touch "$MOCK_DIR/opened" ;;
  *) exit 1 ;;
esac
MOCK
chmod +x bin/mock
for cmd in gh git uname sysctl pgrep curl ditto plutil codesign lipo mv open; do ln -s mock "bin/$cmd"; done
reject() {
  local before
  before=$(cat "$app/version")
  if /bin/bash fixture.sh "$@" >log 2>&1; then
    echo "Expected failure (${FAIL:-verification})" >&2
    exit 1
  fi
  if [[ ${FAIL:-} == interrupt ]]; then
    [[ -f interrupted ]] || { echo 'Updater did not reach the first rename'; exit 1; }
    rm interrupted
  fi
  [[ $(cat "$app/version") == "$before" && ! -e opened ]]
  [[ $(cat "$data/desktop.sqlite-wal") == pending ]]
}
reject "$tag" "$(printf '%064d' 0)" 'fixture file.zip'
reject '../bad-tag' "$hash"
IDENTIFIER=other.app reject "$tag" "$hash"
echo 0.10.0 > "$app/version"
reject "$tag" "$hash"
echo 0.9.8 > "$app/version"
reject "$tag" "$hash"
echo 0.7.1 > "$app/version"
reject mac-0.7.1-beta.18 "$hash" 'fixture file.zip'
echo 0.4.1 > "$app/version"
for cause in running signature arch backup rename interrupt; do
  FAIL="$cause" reject "$tag" "$hash" 'fixture file.zip'
done
[[ -n $(find "$data/backups" -name Pult.app.zip -print) ]]
mkdir -p "$data/profiles/test"
printf 'fixture only' > "$data/profiles/test/auth.json"
ln -s "$data/profiles/test/auth.json" "$data/desktop.sqlite-journal"
reject "$tag" "$hash" 'fixture file.zip'
[[ -z $(find "$data/backups" -name desktop.sqlite-journal -print) ]]
unlink "$data/desktop.sqlite-journal"
mv "$data/backups" "$sandbox/saved-backups"
ln -s "$data/profiles" "$data/backups"
reject "$tag" "$hash" 'fixture file.zip'
[[ -z $(find "$data/profiles" -name desktop.sqlite -print) ]]
unlink "$data/backups"
mv "$sandbox/saved-backups" "$data/backups"
/bin/bash fixture.sh "$tag" "$hash" 'fixture file.zip'
[[ -f opened && $(cat "$app/version") == 0.9.7 ]]
for backup in "$data"/backups/*; do
  cmp "$data/desktop.sqlite" "$backup/desktop.sqlite"
  cmp "$data/desktop.sqlite-wal" "$backup/desktop.sqlite-wal"
  if [[ -f "$backup/Pult.app.zip" ]]; then [[ $(cat "$backup/Pult.app.zip") == 0.4.1 ]]; fi
done
echo 0.7.10 > "$app/version"
/bin/bash fixture.sh "$tag" "$hash" 'fixture file.zip'
[[ $(cat "$app/version") == 0.9.7 ]]
/bin/mv "$app" "$sandbox/retired.app"
/bin/bash fixture.sh "$tag" "$hash"
[[ $(cat "$app/version") == 0.9.7 ]]
# The automatic channel must select the highest Mac version/build, not
# GitHub Latest, a draft, a lexicographically greater tag or an older asset.
cp "$here/MacRelease.swift" .
cat > releases.json <<JSON
[
  {"tag_name":"v2.0.0-beta.14","draft":false,"assets":[]},
  {"tag_name":"mac-1.0.0-beta.13","draft":true,"assets":[{"name":"Pult-macOS.zip","state":"uploaded","digest":"sha256:$hash"}]},
  {"tag_name":"mac-0.9.9-beta.98","draft":false,"assets":[{"name":"Pult-macOS.zip","state":"uploaded","digest":"sha256:$hash"}]},
  {"tag_name":"mac-0.9.9-beta.99","draft":false,"assets":[]},
  {"tag_name":"mac-0.10.0-beta.9","draft":false,"assets":[{"name":"Pult-macOS.zip","state":"uploaded","digest":"sha256:$hash"}]},
  {"tag_name":"v0.10.0-beta.12","draft":false,"assets":[{"name":"Pult-macOS.zip","state":"uploaded","digest":"sha256:$hash"}]}
]
JSON
printf '%s  Pult-macOS.zip\n%s  update-macos.sh\n' "$hash" "$hash" > sums
if [[ $(uname -s) == Darwin ]]; then
  xcrun swift MacRelease.swift < releases.json > result
  [[ $(cat result) == "v0.10.0-beta.12 $hash" ]]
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
  echo 0.9.7 > "$app/version"
else
  # Linux has no Xcode. Exercise the shell boundary with the same Swift output.
  printf '#!/bin/bash\ncat >/dev/null\necho "v0.10.0-beta.12 %s"\n' "$hash" > bin/xcrun
  chmod +x bin/xcrun
fi
mv opened previous-launch
/bin/bash fixture.sh --check | grep 'v0.10.0-beta.12'
[[ ! -e opened && $(cat "$app/version") == 0.9.7 ]]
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
/bin/bash fixture.sh --check | grep 'v0.10.0-beta.12'
echo 0.9.2 > "$app/version"
for cause in feed empty duplicate other forged; do
  FAIL="$cause" reject --latest
done
/bin/bash fixture.sh --latest
[[ -f opened && $(cat "$app/version") == 0.10.0 ]]
mv opened release-launch
export PACKAGE_VERSION=0.31.1
cp 'fixture file.zip' Pult-macOS.zip
pack() {
  shasum -a 256 Pult-macOS.zip > Pult-macOS.zip.sha256
  if [[ ${1:-} == broken ]]; then echo changed >> Pult-macOS.zip; fi
  zip -q actions.zip Pult-macOS.zip Pult-macOS.zip.sha256
  OUTER_HASH=$(shasum -a 256 actions.zip)
  export OUTER_HASH=${OUTER_HASH%% *}
}
pack broken
reject --actions
grep -q 'Контрольная сумма ZIP' log
pack
for cause in norun expired commit download signature arch running rename interrupt; do
  FAIL="$cause" reject --actions
done
reject --actions 'fixture file.zip'
grep -q 'Контрольная сумма архива' log
/bin/bash fixture.sh --actions
[[ -f opened && $(cat "$app/version") == "$PACKAGE_VERSION" ]]
mv opened actions-launch
FAIL=download /bin/bash fixture.sh --actions actions.zip | grep 'уже установлен'
[[ ! -e opened ]]
echo 'macOS updater mock checks passed'

# Also exercise the packaged, signed app on a native runner. Keep only git,
# GitHub, process and launch mocks. Run real ditto, plutil, lipo and codesign.
if [[ $# -ge 1 ]]; then
  [[ $(uname -s) == Darwin && -f $1 ]]
  mv "$app" "$sandbox/mock.app"
  for cmd in ditto codesign plutil lipo; do mv "bin/$cmd" "$sandbox/old-$cmd"; done
  mkdir -p native/scripts
  cp fixture.sh native/scripts/
  cp "$here/../package.json" native/
  cp "$1" Pult-macOS.zip
  pack
  /bin/bash native/scripts/fixture.sh --actions
  [[ -f opened && -x "$app/Contents/MacOS/pult-desktop" ]]
  codesign --verify --deep --strict "$app"
  mv opened installed-launch
  /bin/bash native/scripts/fixture.sh --actions | grep 'уже установлен'
  [[ ! -e opened ]]
  echo 'Verified native macOS Actions installation and repeat update'

  if [[ $# == 2 ]]; then
    # The old binary is never executed. Only the newly built app opens the
    # synthetic Beta 85 database. No system Applications folder is touched.
    digest=$(shasum -a 256 "$2")
    [[ ${digest%% *} == 749e84ec7d6bd2926faef02d1518e384bc49f4a8a0bdadb7e259b21a04ed3b54 ]]
    mv "$app" "$sandbox/clean.app"
    ditto -x -k "$2" "$sandbox/Programs"
    codesign --verify --deep --strict "$app"
    [[ $(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist") == 0.30.5 ]]
    export PULT_DESKTOP_DATA_DIR="$sandbox/Beta 85 data"
    state=$PULT_DESKTOP_DATA_DIR
    python3 "$here/test-installed.py" --seed-beta85 "$state"
    cp "$state/desktop.sqlite" original.sqlite
    mkdir -p "$state/profiles/test"
    printf 'fixture only' > "$state/profiles/test/auth.json"
    for cause in rename interrupt; do
      if FAIL="$cause" /bin/bash native/scripts/fixture.sh --actions; then exit 1; fi
      if [[ $cause == interrupt ]]; then [[ -f interrupted ]]; fi
      [[ ! -e opened && $(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist") == 0.30.5 ]]
      codesign --verify --deep --strict "$app"
      cmp original.sqlite "$state/desktop.sqlite"
    done
    /bin/bash native/scripts/fixture.sh --actions
    [[ -f opened && $(cat "$state/profiles/test/auth.json") == 'fixture only' ]]
    mv opened upgraded-launch
    copies=("$state"/backups/*)
    [[ ${#copies[@]} == 3 ]]
    for copy in "${copies[@]}"; do
      cmp original.sqlite "$copy/desktop.sqlite"
      [[ -z $(find "$copy" ! -path "$copy" ! -name desktop.sqlite ! -name Pult.app.zip -print) ]]
      ditto -x -k "$copy/Pult.app.zip" "$copy/check"
      codesign --verify --deep --strict "$copy/check/Pult.app"
      [[ $(plutil -extract CFBundleShortVersionString raw -o - "$copy/check/Pult.app/Contents/Info.plist") == 0.30.5 ]]
    done
    diff -qr "$sandbox/clean.app" "$app"
    /bin/bash native/scripts/fixture.sh --actions | grep 'уже установлен'
    [[ ! -e opened ]]
    python3 "$here/test-installed.py" --verify-beta85 "$app/Contents/MacOS/pult-desktop" "$state"
    echo 'Verified Beta 85 rollback, private backups, upgrade and repeat update'

    # Reinstall over an existing database, then start the same signed build
    # against the installer's backup in a second, isolated data directory.
    export PULT_DESKTOP_DATA_DIR="$sandbox/Local memory"
    python3 "$here/test-installed.py" --seed-local "$state" "$PULT_DESKTOP_DATA_DIR"
    mv "$app" "$sandbox/previous-install.app"
    /bin/bash native/scripts/fixture.sh --actions
    [[ -f opened ]]
    local_copies=("$PULT_DESKTOP_DATA_DIR"/backups/*)
    [[ ${#local_copies[@]} == 1 ]]
    mkdir restored
    cp "${local_copies[0]}"/desktop.sqlite* restored/
    cmp restored/desktop.sqlite "$PULT_DESKTOP_DATA_DIR/desktop.sqlite"
    python3 "$here/test-installed.py" --verify-local "$app/Contents/MacOS/pult-desktop" "$PULT_DESKTOP_DATA_DIR"
    python3 "$here/test-installed.py" --verify-local "$app/Contents/MacOS/pult-desktop" "$sandbox/restored"
    echo 'Verified local memory and history after reinstall and restore from the Mac updater backup'
  fi
fi
