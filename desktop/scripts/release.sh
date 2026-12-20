#!/usr/bin/env bash
# Called only by the publish job, after both the Windows and Fedora checks.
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
assets=(Pult.exe Pult-Setup.exe "${rpm_files[0]}")

case "$GITHUB_REF" in
  refs/heads/main)
    tag="v$version-beta.$GITHUB_RUN_NUMBER"
    title="Пульт $version · Beta $GITHUB_RUN_NUMBER"
    options=(--target "$GITHUB_SHA" --latest)
    ;;
  refs/tags/v*)
    tag="$GITHUB_REF_NAME"
    title="Пульт $tag"
    test -s Pult-macOS.zip
    sha256sum -c Pult-macOS.zip.sha256
    assets+=(Pult-macOS.zip)
    options=(--verify-tag --draft --generate-notes)
    ;;
  *) exit 0 ;;
esac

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
EOF
  if [[ "$GITHUB_REF" == refs/tags/v* ]]; then
    echo "| macOS · Apple Silicon | **[Скачать ZIP]($download/Pult-macOS.zip)** | $(size Pult-macOS.zip) МиБ |"
  fi
  cat <<EOF

**Обновление.** В настройках создайте резервную копию и закройте Пульт. На Windows запустите установщик или замените отдельный EXE. При удалении оставьте данные приложения на диске.

**Первый запуск.** Откройте **Аккаунты → Как подключить**. Мастер поможет установить Codex CLI и войти через ChatGPT.

<details>
<summary>Установка на Fedora</summary>

В папке с загруженным пакетом выполните

\`\`\`bash
sudo dnf install ./$rpm
\`\`\`

</details>

[Контрольные суммы SHA-256]($download/SHA256SUMS) · [Руководство]($repo/blob/$GITHUB_SHA/desktop/README.md) · [Сборка №$GITHUB_RUN_NUMBER]($repo/actions/runs/$GITHUB_RUN_ID) · [Коммит ${GITHUB_SHA:0:7}]($repo/commit/$GITHUB_SHA)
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
