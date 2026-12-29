#!/bin/bash
# macOS 12+, including the system Bash 3.2. Run as the owner of the app.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
die() { printf 'Pult: %s\n' "$*" >&2; exit 1; }

here=$(cd "$(dirname "$0")" && pwd)
app=/Applications/Pult.app
data=${PULT_DESKTOP_DATA_DIR:-"$HOME/Library/Application Support/app.pult.desktop"}
[[ $(uname -s) == Darwin && $(sysctl -n hw.optional.arm64) == 1 ]] || die 'Нужен Mac с Apple Silicon.'
actions=false
if [[ ${1:-} == --actions ]]; then
  [[ $# == 1 || $# == 2 ]] || die 'Укажите --actions и при необходимости путь к архиву GitHub Actions.'
  # The only trusted inputs are this checkout and GitHub metadata for an
  # approved workflow, branch and exact commit. Never run files from the ZIP.
  gh_bin=$(PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" command -v gh) || die 'Установите GitHub CLI и выполните gh auth login.'
  api() { "$gh_bin" api --hostname github.com "repos/mote4ka/Pult/$1" "${@:2}"; }
  head=$(git -C "$here" rev-parse --verify HEAD) || die 'Запустите команду из репозитория Pult.'
  [[ $head =~ ^[0-9a-f]{40}$ ]] || die 'Не удалось проверить коммит.'
  version=$(plutil -extract version raw -o - "$here/../package.json")
  [[ $version =~ ^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$ ]] || die 'Не удалось проверить версию.'
  run=$(api "actions/workflows/desktop.yml/runs?branch=integration%2Fpult-031&head_sha=$head&event=workflow_dispatch&status=success&per_page=10" \
    --jq '[.workflow_runs[] | select(.head_repository.full_name=="mote4ka/Pult" and .head_branch=="integration/pult-031" and .conclusion=="success")] | first | .id // empty') || die 'Проверьте доступ к GitHub через gh auth status.'
  [[ $run =~ ^[0-9]+$ ]] || die 'Для этого коммита ещё нет успешной тестовой сборки. Проверьте GitHub Actions.'
  info=$(api "actions/runs/$run/artifacts" --jq \
    '[.artifacts[] | select(.name=="Pult-macOS" and .expired==false)] | if length==1 then .[0] | [.id,.digest,.workflow_run.head_sha] | @tsv else empty end') || die 'Не удалось получить данные архива.'
  read -r artifact digest commit extra <<< "$info"
  [[ $artifact =~ ^[0-9]+$ && $digest =~ ^sha256:[0-9a-f]{64}$ && $commit == "$head" && -z $extra ]] || die 'Нет проверяемого архива Pult-macOS для этого коммита.'
  actions=true
  printf 'Pult %s · GitHub Actions %s · %.12s\n' "$version" "$run" "$head"
elif [[ $# == 1 && ( $1 == --latest || $1 == --check ) ]]; then
  [[ -f "$here/MacRelease.swift" ]] || die 'Запустите проверку из репозитория Pult.'
  via_feed=false
  if releases=$(curl -q -fsL --proto '=https' --proto-redir '=https' --max-time 30 \
    -H 'Accept: application/vnd.github+json' 'https://api.github.com/repos/mote4ka/Pult/releases?per_page=100'); then
    # A successful response with invalid metadata must still fail closed.
    info=$(xcrun swift "$here/MacRelease.swift" <<< "$releases") || die 'Ошибка проверки выпуска. Установка отменена.'
    read -r tag expected extra <<< "$info"
  else
    # Even a Windows-only release carries the last complete platform feed.
    echo 'Список выпусков GitHub недоступен. Проверяем latest.json.' >&2
    feed=$(curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 30 \
      'https://github.com/mote4ka/Pult/releases/latest/download/latest.json' | \
      plutil -extract version raw -o - -) || die 'Не удалось проверить latest.json.'
    tag="v$feed"
    extra=''
    via_feed=true
  fi
  [[ -z $extra && $tag =~ ^(mac-|v)([0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6})(-beta\.[0-9]{1,12})?$ ]] || die 'Некорректный выпуск для Mac.'
  version=${BASH_REMATCH[2]}
  if [[ $via_feed == true ]]; then
    expected=$(curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 45 --retry 2 \
      "https://github.com/mote4ka/Pult/releases/download/$tag/SHA256SUMS" | \
      awk '$2 == "Pult-macOS.zip" { n++; hash=$1; if (NF != 2) bad=1 }
        END { if (n != 1 || bad) exit 1; print hash }') || \
      die 'Не удалось проверить SHA-256 последнего выпуска. Установка отменена.'
  fi
  [[ $expected =~ ^[0-9a-f]{64}$ ]] || die 'Проверьте SHA-256.'
  printf 'Pult для Mac · %s\n' "$tag"
  if [[ $1 == --check ]]; then exit 0; fi
else
  [[ $# == 2 || $# == 3 ]] || die 'Ожидаются тег, SHA-256 и при необходимости путь к ZIP.'
  tag=$1
  expected=$2
  [[ $tag =~ ^(mac-|v)([0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6})(-beta\.[0-9]{1,12})?$ ]] || die 'Проверьте тег выпуска.'
  version=${BASH_REMATCH[2]}
  [[ $expected =~ ^[0-9a-f]{64}$ ]] || die 'Проверьте SHA-256.'
fi
[[ $data == /* && -w /Applications ]] || die 'Проверьте путь к данным и права записи в «Программы».'
[[ ! -L "$app" ]] || die 'Путь установки занят символической ссылкой.'

check_closed() {
  local result=0
  pgrep -x 'Pult|pult-desktop' >/dev/null || result=$?
  [[ $result == 1 ]] || die 'Закройте Pult через ⌘Q и повторите обновление.'
}

plist() { plutil -extract "$2" raw -o - "$1/Contents/Info.plist"; }
check_id() {
  [[ $(plist "$1" CFBundleIdentifier) == app.pult.desktop ]] || die 'Не удалось подтвердить идентификатор Pult.'
}

check_closed
if [[ -e "$app" ]]; then
  check_id "$app"
  old=$(plist "$app" CFBundleShortVersionString)
  [[ $old =~ ^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$ ]] || die 'Неизвестная версия установленного приложения.'
  IFS=. read -r -a installed <<< "$old"
  IFS=. read -r -a candidate <<< "$version"
  for i in 0 1 2; do
    if (( 10#${installed[i]} > 10#${candidate[i]} )); then die 'Установленная версия новее. Обновление отменено.'; fi
    if (( 10#${installed[i]} < 10#${candidate[i]} )); then break; fi
  done
fi

# Stage on the destination volume so that both renames stay on one filesystem.
stage=$(mktemp -d /Applications/.Pult-update.XXXXXXXX)
cleanup() {
  local result=$?
  trap - EXIT INT TERM HUP
  if [[ -d "$stage/previous.app" && $result != 0 ]]; then
    if [[ -e "$app" || -L "$app" ]] || ! mv "$stage/previous.app" "$app"; then
      printf 'Предыдущая версия сохранена в %s/previous.app\n' "$stage" >&2
      exit 1
    fi
  fi
  rm -rf "$stage"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
zip="$stage/Pult-macOS.zip"
if [[ $actions == true ]]; then
  outer="$stage/actions.zip"
  if [[ $# == 2 ]]; then
    cat < "$2" > "$outer"
  else
    api "actions/artifacts/$artifact/zip" > "$outer" || die 'Не удалось скачать сборку. Проверьте gh auth status.'
  fi
  actual=$(shasum -a 256 "$outer")
  [[ ${actual%% *} == "${digest#sha256:}" ]] || die 'Контрольная сумма архива GitHub Actions не совпала.'
  unzip -p "$outer" Pult-macOS.zip > "$zip"
  manifest=$(unzip -p "$outer" Pult-macOS.zip.sha256)
  [[ $manifest =~ ^([0-9a-f]{64})[[:blank:]]+Pult-macOS\.zip$ ]] || die 'Не удалось проверить вложенный ZIP.'
  expected=${BASH_REMATCH[1]}
elif [[ $# == 3 ]]; then
  cat < "$3" > "$zip"
else
  curl -q -fsSL --proto '=https' --proto-redir '=https' --retry 2 \
    "https://github.com/mote4ka/Pult/releases/download/$tag/Pult-macOS.zip" -o "$zip"
fi
actual=$(shasum -a 256 "$zip")
[[ ${actual%% *} == "$expected" ]] || die 'Контрольная сумма ZIP не совпала. Приложение не изменено.'
ditto -x -k "$zip" "$stage/new"
new="$stage/new/Pult.app"
[[ -d "$new" && ! -L "$new" ]] || die 'В ZIP отсутствует Pult.app.'
codesign --verify --deep --strict "$new"
check_id "$new"
[[ $(plist "$new" CFBundleShortVersionString) == "$version" ]] || die 'Версия в ZIP отличается от ожидаемой.'
exe=$(plist "$new" CFBundleExecutable)
[[ $exe == pult-desktop && -x "$new/Contents/MacOS/$exe" ]] || die 'Не найден исполняемый файл Pult.'
lipo "$new/Contents/MacOS/$exe" -verify_arch arm64

if [[ -d "$app" ]] && diff -qr "$app" "$new" >/dev/null; then
  printf 'Pult %s уже установлен.\n' "$version"
  exit 0
fi

# Keep backups private. Do not copy login directories or change the live DB.
check_closed
for suffix in '' -wal -shm -journal; do
  file="$data/desktop.sqlite$suffix"
  [[ ! -L "$file" && ( ! -e "$file" || -f "$file" ) ]] ||
    die "Невозможно безопасно скопировать desktop.sqlite$suffix. Проверьте тип файла."
done
if [[ -e "$app" || -e "$data/desktop.sqlite" ]]; then
  [[ ! -L "$data/backups" ]] || die 'Папка резервных копий является символической ссылкой.'
  mkdir -p "$data/backups"
  backup=$(mktemp -d "$data/backups/$(date +%Y%m%d-%H%M%S).XXXXXXXX")
  for suffix in '' -wal -shm -journal; do
    file="$data/desktop.sqlite$suffix"
    if [[ -e "$file" ]]; then cp -P "$file" "$backup/"; fi
  done
  if [[ -e "$app" ]]; then
    ditto -c -k --sequesterRsrc --keepParent "$app" "$backup/Pult.app.zip"
  fi
  printf 'Резервная копия: %s\n' "$backup"
fi
check_closed
if [[ -e "$app" ]]; then mv "$app" "$stage/previous.app"; fi
mv "$new" "$app"
printf 'Установлен Pult %s.\n' "$version"
open "$app" || printf 'Откройте Pult в «Программах» и проверьте сообщение macOS.\n' >&2
