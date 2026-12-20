#!/bin/bash
# Build the working copy only. Never pull or overwrite an installed app here.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v npm >/dev/null || ! node -e 'const [m,n]=process.versions.node.split(".").map(Number);process.exit(m>22||m===22&&n>=13?0:1)' 2>/dev/null; then
  echo "error: Для сборки из исходников нужен Node.js 22.13+ с npm. Для установки готовой версии выберите Pult Update." >&2
  exit 1
fi
if ! command -v cargo >/dev/null || ! command -v rustc >/dev/null; then
  echo "error: Установите стабильный Rust через rustup или выберите Pult Update." >&2
  exit 1
fi
# Xcode injects its own output paths. Keep the usual Tauri bundle location.
unset CONFIGURATION_BUILD_DIR TARGET_BUILD_DIR BUILD_DIR
export CARGO_TARGET_DIR="$PWD/src-tauri/target"
npm ci --no-audit --no-fund
npm run tauri -- build --bundles app
app="$CARGO_TARGET_DIR/release/bundle/macos/Pult.app"
test -x "$app/Contents/MacOS/pult-desktop"
echo "note: Готово. $app"
