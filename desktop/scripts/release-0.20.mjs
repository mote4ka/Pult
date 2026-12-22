// Manual release entry point. With no arguments this runs local checks only.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPlan } from './build-plan.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const desktop = join(root, 'desktop')
const tauri = join(desktop, 'src-tauri')
const version = '0.20.0'
const ref = 'refs/heads/main'
const subject = 'Complete Pult Desktop ' + version + ' draft recovery and follow-up history'
const trailer = 'Pult-Release: all'
const paths = [
  'README.md',
  'README.ru.md',
  'README.zh-CN.md',
  'desktop/README.md',
  'desktop/package-lock.json',
  'desktop/package.json',
  'desktop/releases/0.20.0.md',
  'desktop/scripts/release-0.20.mjs',
  'desktop/src-tauri/Cargo.lock',
  'desktop/src-tauri/Cargo.toml',
  'desktop/src-tauri/src/chat.rs',
  'desktop/src-tauri/src/chat/steer.rs',
  'desktop/src-tauri/src/context_log.rs',
  'desktop/src-tauri/src/domain.rs',
  'desktop/src-tauri/src/providers/local.rs',
  'desktop/src-tauri/src/providers/mod.rs',
  'desktop/src-tauri/src/storage.rs',
  'desktop/src-tauri/src/tests.rs',
  'desktop/src-tauri/tauri.conf.json',
  'desktop/src/App.test.tsx',
  'desktop/src/App.tsx',
  'desktop/src/chatMessages.ts',
  'desktop/src/features/Activity.tsx',
  'desktop/src/features/Chat.tsx',
  'desktop/src/features/Drafts.tsx',
  'desktop/src/features/Handoff.tsx',
  'desktop/src/features/LocalChats.tsx',
  'desktop/src/features/Message.tsx',
  'desktop/src/features/Preferences.tsx',
  'desktop/src/features/Sidebar.tsx',
  'desktop/src/features/Updates.test.tsx',
  'desktop/src/features/Updates.tsx',
  'desktop/src/features/Usage.tsx',
  'desktop/src/features/attachments.test.tsx',
  'desktop/src/features/drafts.css',
  'desktop/src/ipc/workspace.ts',
  'desktop/src/messages.ts',
  'desktop/src/state/attachments.ts',
  'desktop/src/state/draftAccess.ts',
  'desktop/src/state/drafts.test.ts',
  'desktop/src/state/drafts.ts',
  'desktop/src/state/routing.ts',
  'desktop/src/state/streams.ts',
  'desktop/src/state/timeline.test.ts',
  'desktop/src/state/timeline.ts',
  'desktop/src/state/workspace.ts',
  'docs/ROADMAP.md',
  'docs/TESTING.md',
]

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] })
}

function check(cwd, command, ...args) {
  execFileSync(command, args, { cwd, stdio: 'inherit' })
}

function branch() {
  if (git('symbolic-ref', 'HEAD').trim() !== ref) throw new Error('Switch to main first.')
  return git('rev-parse', 'HEAD').trim()
}

function remoteHead() {
  return git('ls-remote', '--exit-code', 'origin', ref).split(/\s/)[0]
}

function ready(commit) {
  const message = git('log', '-1', '--format=%B', commit)
  const plan = buildPlan({ event: 'push', ref, message, version, run: 1 })
  return message.startsWith(subject + '\n') && plan.kind === 'beta-release' && plan.full
}

function release(push) {
  const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
  if (manifest.version !== version) throw new Error('This command is only for ' + version)
  const base = push && branch()
  check(root, process.execPath, '--test', 'test/build-plan.test.mjs')
  check(desktop, process.execPath, '--run', 'test')
  check(desktop, process.execPath, '--run', 'build:web')
  check(tauri, 'cargo', 'fmt', '--check')
  check(tauri, 'cargo', 'test', '--locked')
  check(tauri, 'cargo', 'clippy', '--locked', '--all-targets', '--', '-D', 'warnings')
  if (!push) return

  if (branch() !== base) throw new Error('HEAD changed during checks.')
  const remote = remoteHead()
  const changed = [
    ...git('diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...paths).split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z', '--', ...paths).split('\0'),
  ].filter(Boolean)
  if (changed.length) {
    if (remote !== base) throw new Error('Review local and remote main before releasing.')
    console.log('Release files:\n' + changed.join('\n'))
    git('add', '--', ...changed)
    git('diff', '--cached', '--check', '--', ...changed)
    git('commit', '--only', '-m', subject, '-m', trailer, '--', ...changed)
  }
  // Allow retrying a failed push without creating a second release commit.
  const commit = branch()
  if (!ready(commit)) throw new Error('Expected the 0.20.0 release commit and full build plan.')
  if (remote !== commit) {
    if (git('rev-parse', commit + '^').trim() !== remote) throw new Error('Review divergent main branches.')
    check(root, 'git', 'push', 'origin', commit + ':' + ref)
    if (remoteHead() !== commit) throw new Error('Could not verify origin/main.')
  }
  console.log('Verified origin/main at ' + commit)
  console.log('Check builds and publication at https://github.com/mote4ka/Pult/actions/workflows/desktop.yml')
}

const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--push')) {
  throw new Error('Usage: node desktop/scripts/release-0.20.mjs [--push]')
}
release(args[0] === '--push')
