#!/usr/bin/env bash
# The publish job only runs after all required platforms pass.
set -euo pipefail

version=$(node -p "require('./desktop/package.json').version")
cd packages
assets=(Pult.exe Pult-Setup.exe)
manifest=latest-windows.json
repo="https://github.com/$GITHUB_REPOSITORY"
case "$PULT_KIND" in
  beta|beta-release|beta-draft)
    tag="v$version-beta.$PULT_BETA_BUILD"
    title="Pult $version · Beta $PULT_BETA_BUILD"
    if [[ "$PULT_KIND" == beta-release ]]; then
      title="Pult $version · Beta Release $PULT_BETA_BUILD"
    fi
    if [[ "$PULT_KIND" == beta-draft ]]; then
      [[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
      title="Pult $version · Beta Release $PULT_BETA_BUILD"
      options=(--draft)
    else
      options=(--latest)
    fi
    if [[ "$GITHUB_REF" == refs/heads/main ]]; then
      options+=(--target "$GITHUB_SHA")
    else
      [[ "$GITHUB_REF" == "refs/tags/$tag" ]]
      options+=(--verify-tag)
    fi
    ;;
  release)
    tag="v$version"
    [[ "$GITHUB_REF" == "refs/tags/$tag" ]]
    title="Pult $tag"
    options=(--verify-tag --draft --generate-notes)
    ;;
  *) exit 1 ;;
esac
download="$repo/releases/download/$tag"

if [[ "$PULT_KIND" == beta ]]; then
  # Keep the last complete feed available to Mac, Fedora and older clients.
  gh release download --repo "$GITHUB_REPOSITORY" --pattern latest.json
  jq -e '.platforms["darwin-aarch64"] and .platforms["linux-x86_64"]' latest.json >/dev/null
  complete=$(jq -er '.version | select(test("^[0-9]+[.][0-9]+[.][0-9]+(-beta[.][0-9]+)?$"))' latest.json)
else
  shopt -s nullglob
  rpm_files=(*.rpm)
  [[ ${#rpm_files[@]} == 1 && -s Pult-macOS.zip && -s Pult.app.tar.gz ]]
  rpm="${rpm_files[0]}"
  sha256sum -c SHA256SUMS
  sha256sum -c Pult-macOS.zip.sha256
  cmp latest.json "$manifest"
  assets+=("$rpm" Pult.app.tar.gz)
fi

# Check the actual manifest signatures against the key shipped inside Pult.
test "v$(jq -er .version "$manifest")" = "$tag"
jq -er .plugins.updater.pubkey ../desktop/src-tauri/tauri.conf.json | base64 -d > updater.pub
for file in "${assets[@]}"; do
  jq -er --arg url "$download/$file" '.platforms[] | select(.url == $url) | .signature' "$manifest" | base64 -d > package.minisig
  minisign -Vm "$file" -x package.minisig -p updater.pub
done
if [[ "$PULT_KIND" != beta ]]; then assets+=(Pult-macOS.zip); fi
assets+=("$manifest" latest.json)
sha256sum "${assets[@]}" > SHA256SUMS
assets+=(SHA256SUMS)
icon="https://raw.githubusercontent.com/$GITHUB_REPOSITORY/$GITHUB_SHA/desktop/src-tauri/icons/32x32.png"
highlights="../desktop/releases/$version.md"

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
EOF
  if [[ "$PULT_KIND" == beta ]]; then
    echo
    echo "Для **macOS на Apple Silicon** и **Fedora** доступен [последний общий выпуск $complete]($repo/releases/tag/v$complete)."
  else
    cat <<EOF
| Fedora 44 x86_64 | **[Скачать RPM]($download/$rpm)** | $(size "$rpm") МиБ |
| macOS · Apple Silicon | **[Скачать ZIP]($download/Pult-macOS.zip)** | $(size Pult-macOS.zip) МиБ |

На macOS перенесите Pult.app в «Программы». Сборка для Apple Silicon подписана локально без нотарификации Apple.
EOF
  fi
  cat <<EOF

**Как обновиться**

Откройте **Настройки → Обновления → Проверить** и нажмите **Установить**. Для перехода с версии до 0.11.0 сделайте резервную копию, закройте Pult и установите этот выпуск вручную. В Beta 45 доступен общий канал. Для перехода с неё на обычные Windows-беты один раз установите новый EXE или дождитесь следующей Beta Release.

**Первый запуск.** Откройте **Аккаунты → Как подключить**. Мастер поможет установить Codex CLI и войти через ChatGPT.
EOF
  if [[ "$PULT_KIND" != beta ]]; then
    cat <<EOF
<details>
<summary>Установка на Fedora</summary>

В папке с загруженным пакетом выполните

\`\`\`bash
sudo dnf install ./$rpm
\`\`\`

</details>

[Пакет обновления macOS]($download/Pult.app.tar.gz)
EOF
  fi
  cat <<EOF

[Манифест Windows]($download/latest-windows.json) · [Общий манифест]($download/latest.json) · [Контрольные суммы SHA-256]($download/SHA256SUMS) · [Руководство]($repo/blob/$GITHUB_SHA/desktop/README.md) · [Сборка №$GITHUB_RUN_NUMBER]($repo/actions/runs/$GITHUB_RUN_ID) · [Коммит ${GITHUB_SHA:0:7}]($repo/commit/$GITHUB_SHA)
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
