#!/usr/bin/env bash
# Called only by the publish job, after both the Windows and Fedora checks.
set -euo pipefail

[[ "$GITHUB_EVENT_NAME" == push ]] || exit 0
version=$(node -p "require('./desktop/package.json').version")
cd packages
shopt -s nullglob
rpm_files=(*.rpm)
[[ ${#rpm_files[@]} == 1 && -s Pult.exe && -s "${rpm_files[0]}" ]] || {
  echo "Expected one RPM and Pult.exe" >&2
  exit 1
}
sha256sum -c SHA256SUMS
assets=(Pult.exe "${rpm_files[0]}")

case "$GITHUB_REF" in
  refs/heads/main)
    tag="v$version-beta.$GITHUB_RUN_NUMBER"
    title="Пульт $version · Beta $GITHUB_RUN_NUMBER"
    options=(--target "$GITHUB_SHA" --prerelease --latest=false)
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
if [[ "$GITHUB_REF" == refs/heads/main ]]; then
  cat > beta.md <<EOF
Бета-версия для Windows и Fedora Linux. Для настройки чата откройте «Аккаунты» → «Как подключить». Мастер поможет установить Codex CLI и войти через ChatGPT.

| Система | Файл |
| --- | --- |
| Windows x64 | \`Pult.exe\` |
| Fedora 44 x86_64 | \`${rpm_files[0]}\` |

В Fedora откройте терминал в каталоге загрузки и выполните \`sudo dnf install ./${rpm_files[0]}\`.
В файле \`SHA256SUMS\` указаны контрольные суммы обеих сборок.

[Инструкция](https://github.com/$GITHUB_REPOSITORY/blob/$GITHUB_SHA/desktop/README.md) · [Коммит ${GITHUB_SHA:0:7}](https://github.com/$GITHUB_REPOSITORY/commit/$GITHUB_SHA)
EOF
  options+=(--notes-file beta.md)
fi

# A rerun must never replace a beta that people have already downloaded.
if [[ "$GITHUB_RUN_ATTEMPT" -gt 1 && "$GITHUB_REF" == refs/heads/main ]] &&
   gh release view "$tag" --repo "$GITHUB_REPOSITORY" --json isDraft,isPrerelease,targetCommitish \
     --jq 'select(.isPrerelease and (.isDraft | not)) | .targetCommitish' | grep -Fxq "$GITHUB_SHA"; then
  echo "Beta $tag already published for $GITHUB_SHA"
  exit 0
fi
gh release create "$tag" --repo "$GITHUB_REPOSITORY" --title "$title" \
  "${options[@]}" "${assets[@]}"
