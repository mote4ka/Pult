#!/usr/bin/env bash
# Called only by the publish job, after the Windows, Apple Silicon and Fedora checks.
set -euo pipefail

[[ "$GITHUB_EVENT_NAME" == push ]] || exit 0
version=$(node -p "require('./desktop/package.json').version")
cd packages
shopt -s nullglob
rpm_files=(*.rpm)
[[ ${#rpm_files[@]} == 1 && -s Pult.exe && -s Pult-Setup.exe && -s "${rpm_files[0]}" ]] || {
  echo "Expected one RPM, Pult.exe and Pult-Setup.exe" >&2
  exit 1
}
sha256sum -c SHA256SUMS
sha256sum -c Pult-macOS.zip.sha256
assets=(Pult.exe Pult-Setup.exe "${rpm_files[0]}" Pult.app.tar.gz)

case "$GITHUB_REF" in
  refs/heads/main)
    tag="v$version-beta.$GITHUB_RUN_NUMBER"
    title="Pult $version · Beta $GITHUB_RUN_NUMBER"
    options=(--target "$GITHUB_SHA" --latest)
    ;;
  refs/tags/v*)
    tag="$GITHUB_REF_NAME"
    title="Pult $tag"
    options=(--verify-tag --draft --generate-notes)
    ;;
  *) exit 0 ;;
esac

# Check the actual manifest signatures against the key shipped inside Pult.
test "v$(jq -er .version latest.json)" = "$tag"
jq -er .plugins.updater.pubkey ../desktop/src-tauri/tauri.conf.json | base64 -d > updater.pub
for file in "${assets[@]}"; do
  url="https://github.com/mote4ka/Pult/releases/download/$tag/$file"
  jq -er --arg url "$url" '.platforms[] | select(.url == $url) | .signature' latest.json | base64 -d > package.minisig
  minisign -Vm "$file" -x package.minisig -p updater.pub
done
assets+=(Pult-macOS.zip latest.json)
sha256sum "${assets[@]}" > SHA256SUMS
assets+=(SHA256SUMS)
repo="https://github.com/$GITHUB_REPOSITORY"
download="$repo/releases/download/$tag"
icon="https://raw.githubusercontent.com/$GITHUB_REPOSITORY/$GITHUB_SHA/desktop/src-tauri/icons/32x32.png"
highlights="../desktop/releases/$version.md"
rpm="${rpm_files[0]}"

# Keep links pinned to this release even after a newer beta becomes Latest.
size() {
  LC_ALL=C awk -v bytes="$(wc -c < "$1")" 'BEGIN { printf "%.1f", bytes / 1048576 }' | tr . ,
}

{
  if [[ -s "$highlights" ]]; then
    echo "## <img src=\"$icon\" width=\"24\" height=\"24\" alt=\"\"> Что нового в $version"
    echo
    cat "$highlights"
    echo
  fi
  cat <<EOF
## Скачать

| Платформа | Файл | Размер |
| :--- | :--- | ---: |
| Windows x64 | **[Установщик]($download/Pult-Setup.exe)** | $(size Pult-Setup.exe) МиБ |
| Windows x64 | **[EXE без установки]($download/Pult.exe)** | $(size Pult.exe) МиБ |
| Fedora 44 x86_64 | **[Скачать RPM]($download/$rpm)** | $(size "$rpm") МиБ |
| macOS · Apple Silicon | **[Скачать ZIP]($download/Pult-macOS.zip)** | $(size Pult-macOS.zip) МиБ |

**Как обновиться**

С версии 0.11.0 откройте **Настройки → Обновления → Проверить** и нажмите **Установить**. Для более ранних версий сделайте резервную копию, закройте Pult и установите этот выпуск вручную. На macOS перенесите Pult.app в «Программы». Сборка для Apple Silicon подписана локально без нотарификации Apple.

**Первый запуск.** Откройте **Аккаунты → Как подключить**. Мастер поможет установить Codex CLI и войти через ChatGPT.

<details>
<summary>Установка на Fedora</summary>

В папке с загруженным пакетом выполните

\`\`\`bash
sudo dnf install ./$rpm
\`\`\`

</details>

[Манифест обновлений]($download/latest.json) · [Пакет обновления macOS]($download/Pult.app.tar.gz) · [Контрольные суммы SHA-256]($download/SHA256SUMS) · [Руководство]($repo/blob/$GITHUB_SHA/desktop/README.md) · [Сборка №$GITHUB_RUN_NUMBER]($repo/actions/runs/$GITHUB_RUN_ID) · [Коммит ${GITHUB_SHA:0:7}]($repo/commit/$GITHUB_SHA)
EOF
} > release.md
options+=(--notes-file release.md)

# A retry must not replace published assets or promote an old commit over a newer build.
if [[ "$GITHUB_RUN_ATTEMPT" -gt 1 && "$GITHUB_REF" == refs/heads/main ]]; then
  if gh release view "$tag" --repo "$GITHUB_REPOSITORY" --json isDraft,targetCommitish \
      --jq 'select(.isDraft | not) | .targetCommitish' | grep -Fxq "$GITHUB_SHA"; then
    echo "Beta $tag already published for $GITHUB_SHA"
    exit 0
  fi
  head_sha=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)
  if [[ "$GITHUB_SHA" != "$head_sha" ]]; then
    echo "Skipping an outdated retry for $GITHUB_SHA"
    exit 0
  fi
fi
gh release create "$tag" --repo "$GITHUB_REPOSITORY" --title "$title" \
  "${options[@]}" "${assets[@]}"
