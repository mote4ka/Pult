#!/bin/bash
# macOS 12+, including the system Bash 3.2. Run as the owner of the app.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
die() { printf 'Пульт: %s\n' "$*" >&2; exit 1; }

version=0.9.7
app=/Applications/Pult.app
data=${PULT_DESKTOP_DATA_DIR:-"$HOME/Library/Application Support/app.pult.desktop"}
[[ $(uname -s) == Darwin && $(sysctl -n hw.optional.arm64) == 1 ]] || die 'Нужен Mac с Apple Silicon.'
latest=false
if [[ $# == 1 && ( $1 == --latest || $1 == --check ) ]]; then
  here=$(cd "$(dirname "$0")" && pwd)
  [[ -f "$here/MacRelease.swift" ]] || die 'Запустите проверку из репозитория Пульта.'
  via_git=false
  if releases=$(curl -q -fsL --proto '=https' --proto-redir '=https' --max-time 30 \
    -H 'Accept: application/vnd.github+json' 'https://api.github.com/repos/mote4ka/Pult/releases?per_page=100'); then
    # A successful response with invalid metadata must still fail closed.
    info=$(xcrun swift "$here/MacRelease.swift" <<< "$releases") || die 'Ошибка проверки выпуска. Установка отменена.'
    read -r tag expected extra <<< "$info"
  else
    # Public tags and published SHA256SUMS also work without REST API quota.
    # Query the fixed upstream without changing the user's checkout or tags.
    echo 'Список выпусков GitHub недоступен. Проверяем теги через Git.' >&2
    tag=$(GIT_TERMINAL_PROMPT=0 git -c credential.helper= -c http.followRedirects=false \
      -c http.lowSpeedLimit=1 -c http.lowSpeedTime=30 ls-remote --refs --tags --sort=-version:refname \
      https://github.com/mote4ka/Pult.git 'refs/tags/mac-*-beta.*' | \
      awk '!found && $2 ~ /^refs\/tags\/mac-[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]+$/ {
        print substr($2, 11); found=1
      }') || die 'Не удалось получить теги GitHub. Установка отменена.'
    extra=''
    via_git=true
  fi
  [[ -z $extra && $tag =~ ^mac-([0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6})-beta\.[0-9]{1,12}$ ]] || die 'Некорректный выпуск для Mac.'
  version=${BASH_REMATCH[1]}
  if [[ $via_git == true ]]; then
    expected=$(curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 45 --retry 2 \
      "https://github.com/mote4ka/Pult/releases/download/$tag/SHA256SUMS" | \
      awk '$2 == "Pult-macOS.zip" { n++; hash=$1; if (NF != 2) bad=1 }
        END { if (n != 1 || bad) exit 1; print hash }') || \
      die 'Не удалось проверить SHA-256 последнего выпуска. Установка отменена.'
  fi
  latest=true
else
  [[ $# == 2 || $# == 3 ]] || die 'Ожидаются тег, SHA-256 и при необходимости путь к ZIP.'
  tag=$1
  expected=$2
  [[ $tag =~ ^mac-0\.9\.7-beta\.[0-9]+$ ]] || die 'Проверьте тег выпуска.'
fi
[[ $expected =~ ^[0-9a-f]{64}$ ]] || die 'Проверьте SHA-256.'
if [[ $latest == true ]]; then
  printf 'Пульт для Mac · %s\n' "$tag"
  if [[ $1 == --check ]]; then exit 0; fi
fi
[[ $data == /* && -w /Applications ]] || die 'Проверьте путь к данным и права записи в «Программы».'
[[ ! -L "$app" ]] || die 'Путь установки занят символической ссылкой.'

check_closed() {
  local result=0
  pgrep -x 'Pult|pult-desktop' >/dev/null || result=$?
  [[ $result == 1 ]] || die 'Закройте Пульт через ⌘Q и повторите обновление.'
}

plist() { plutil -extract "$2" raw -o - "$1/Contents/Info.plist"; }
check_id() {
  [[ $(plist "$1" CFBundleIdentifier) == app.pult.desktop ]] || die 'Не удалось подтвердить идентификатор Пульта.'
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
if [[ $# == 3 ]]; then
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
[[ $exe == pult-desktop && -x "$new/Contents/MacOS/$exe" ]] || die 'Не найден исполняемый файл Пульта.'
lipo "$new/Contents/MacOS/$exe" -verify_arch arm64

if [[ $latest == true && -d "$app" ]] && diff -qr "$app" "$new" >/dev/null; then
  printf 'Пульт %s уже установлен.\n' "$version"
  exit 0
fi

# Keep backups private. Do not copy login directories or change the live DB.
check_closed
if [[ -e "$app" || -e "$data/desktop.sqlite" ]]; then
  mkdir -p "$data/backups"
  backup=$(mktemp -d "$data/backups/$(date +%Y%m%d-%H%M%S).XXXXXXXX")
  for suffix in '' -wal -shm -journal; do
    file="$data/desktop.sqlite$suffix"
    if [[ -e "$file" ]]; then cp "$file" "$backup/"; fi
  done
  if [[ -e "$app" ]]; then
    ditto -c -k --sequesterRsrc --keepParent "$app" "$backup/Pult.app.zip"
  fi
  printf 'Резервная копия: %s\n' "$backup"
fi
check_closed
if [[ -e "$app" ]]; then mv "$app" "$stage/previous.app"; fi
mv "$new" "$app"
printf 'Установлен Пульт %s.\n' "$version"
open "$app" || printf 'Откройте Пульт в «Программах» и проверьте сообщение macOS.\n' >&2
