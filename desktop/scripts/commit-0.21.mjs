// Local handoff. No network Git operations. Preview by running without arguments.
import { execFileSync } from 'node:child_process'
import { readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const desktop = join(root, 'desktop')
const tauri = join(desktop, 'src-tauri')
const subject = 'Pult Desktop 0.21.0: add agent permissions, presets and project tools'
const paths = [
  "README.md",
  "README.ru.md",
  "README.zh-CN.md",
  "desktop/README.md",
  "desktop/package-lock.json",
  "desktop/package.json",
  "desktop/releases/0.21.0.md",
  "desktop/scripts/commit-0.21.mjs",
  "desktop/scripts/test-installed.py",
  "desktop/src-tauri/Cargo.lock",
  "desktop/src-tauri/Cargo.toml",
  "desktop/src-tauri/migrations/009_agent_permissions.sql",
  "desktop/src-tauri/src/chat.rs",
  "desktop/src-tauri/src/domain.rs",
  "desktop/src-tauri/src/files.rs",
  "desktop/src-tauri/src/lib.rs",
  "desktop/src-tauri/src/permissions.rs",
  "desktop/src-tauri/src/project_tools.rs",
  "desktop/src-tauri/src/providers/activity.rs",
  "desktop/src-tauri/src/providers/codex.rs",
  "desktop/src-tauri/src/providers/mod.rs",
  "desktop/src-tauri/src/recovery.rs",
  "desktop/src-tauri/src/storage.rs",
  "desktop/src-tauri/src/tests.rs",
  "desktop/src-tauri/tauri.conf.json",
  "desktop/src/App.test.tsx",
  "desktop/src/chatMessages.ts",
  "desktop/src/features/AgentPermissions.tsx",
  "desktop/src/features/Chat.tsx",
  "desktop/src/features/Dialogs.tsx",
  "desktop/src/features/Preferences.tsx",
  "desktop/src/features/Repository.tsx",
  "desktop/src/features/Sidebar.tsx",
  "desktop/src/features/agent-permissions.css",
  "desktop/src/ipc/workspace.ts",
  "desktop/src/state/agentPermissions.ts",
  "desktop/src/state/streams.ts",
  "docs/ROADMAP.md",
  "docs/TESTING.md"
]

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 << 20 })
}
function run(cwd, command, ...args) {
  execFileSync(command, args, { cwd, stdio: 'inherit' })
}
function pathsFrom(...args) {
  return git(...args, '-z', '--', ...paths).split('\0').filter(Boolean)
}
function preview() {
  const change = pathsFrom('diff', '--name-only', '--no-renames', 'HEAD')
  const added = pathsFrom('ls-files', '--others', '--exclude-standard')
  return [...new Set([...change, ...added])].sort()
}

function main() {
  const [mode = '--preview', ...rest] = process.argv.slice(2)
  if (rest.length || !['--preview', '--format', '--check', '--commit'].includes(mode)) {
    throw new Error('Use --preview, --format, --check or --commit.')
  }
  if (JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version !== '0.21.0') {
    throw new Error('This handoff is only for Desktop 0.21.0.')
  }
  if (mode === '--format') {
    const rust = paths.filter(file => file.endsWith('.rs'))
    run(root, 'rustfmt', '--edition', '2021', '--config', 'skip_children=true', ...rust)
    return
  }
  if (mode === '--check') {
    run(root, process.execPath, '--test', 'test/build-plan.test.mjs')
    run(desktop, process.execPath, '--run', 'test')
    run(desktop, process.execPath, '--run', 'build:web')
    run(tauri, 'cargo', 'test', '--locked')
    run(tauri, 'cargo', 'clippy', '--locked', '--all-targets', '--', '-D', 'warnings')
    run(tauri, 'cargo', 'fmt', '--check')
    return
  }
  const base = git('rev-parse', '--verify', 'HEAD').trim()
  const previous = JSON.parse(git('show', 'HEAD:desktop/package.json')).version
  const changed = preview()
  console.log('Local HEAD', base, '\n' + changed.join('\n'))
  if (!changed.length) return
  if (previous !== '0.20.0') {
    console.warn('HEAD is version ' + previous + '. Review earlier changes before including complete files.')
  }
  git('diff', '--check', 'HEAD', '--', ...paths)
  if (mode === '--preview') {
    console.log(git('diff', '--stat', 'HEAD', '--', ...paths))
    console.log('Review the listed files, including untracked files. --commit includes their entire contents.')
    return
  }
  const staged = new Set(pathsFrom('diff', '--cached', '--name-only', '--no-renames'))
  if (pathsFrom('diff', '--name-only', '--no-renames').some(file => staged.has(file))) {
    throw new Error('A release file is partially staged. Review it before committing.')
  }
  for (const file of paths) {
    if (!lstatSync(join(root, file)).isFile()) throw new Error('Unexpected path: ' + file)
  }
  if (git('rev-parse', 'HEAD').trim() !== base) throw new Error('HEAD changed, review again.')
  const added = pathsFrom('ls-files', '--others', '--exclude-standard')
  if (added.length) git('add', '--intent-to-add', '--', ...added)
  git('diff', '--check', 'HEAD', '--', ...paths)
  run(root, 'git', 'commit', '--only', '-m', subject, '--', ...changed)
  const commit = git('rev-parse', 'HEAD').trim()
  const files = git('diff', '--no-renames', '--name-only', '-z', base, commit).split('\0').filter(Boolean)
  console.log('Local commit', commit)
  if (files.some(file => !changed.includes(file)) || changed.some(file => !files.includes(file))) {
    throw new Error('Review commit paths, they differ from the preview.')
  }
  console.log(git('status', '--short'))
}

main()
