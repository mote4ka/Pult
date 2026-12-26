import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function buildPlan({ event, ref, mode, run, version, previous = '', message = '', attempt = 1 }) {
  const main = ref === 'refs/heads/main'
  const manual = event === 'workflow_dispatch'
  const draft = manual && mode === 'Prepare beta draft'
  const manualRelease = draft || (manual && mode === 'Beta Release')
  const trailers = message.trimEnd().split(/\r?\n/).filter(Boolean)
  const fullPush = event === 'push' && main && trailers.at(-1) === 'Pult-Release: all'
  // Only an explicit full-release retry may pin a different release image.
  const mac = fullPush && trailers.at(-2) === 'Pult-macOS: macos-15' ? 'macos-15' : 'macos-latest'
  const tag = event === 'push' && ref.startsWith('refs/tags/') ? ref.slice(10) : ''
  if (manualRelease && !main) throw new Error('Run beta builds from main')
  let kind = 'check'
  let beta = ''
  if (tag) {
    const suffix = tag.slice(version.length + 1)
    if (!tag.startsWith('v' + version) || (suffix && !/^-beta\.[1-9]\d*$/.test(suffix))) {
      throw new Error('Expected v' + version + ' or v' + version + '-beta.N')
    }
    beta = suffix.slice(6)
    kind = beta ? 'beta-release' : 'release'
  } else if (main && (event === 'push' || manualRelease)) {
    kind = draft ? 'beta-draft' : manualRelease || fullPush ? 'beta-release' : 'beta'
    beta = String(run)
  }
  // Manual tag numbers share the same sequence as main builds.
  if (beta && previous.startsWith('v' + version + '-beta.')) {
    const last = Number(previous.split('.').at(-1))
    if (tag && Number(beta) <= last) throw new Error('Beta tag must be newer than ' + previous)
    if (!tag) beta = String(Math.max(Number(run), last + 1))
  }
  if (beta && (!/^[1-9]\d*$/.test(beta) || !Number.isSafeInteger(Number(beta)))) throw new Error('Invalid beta number')
  const full = kind === 'beta-draft' || kind === 'beta-release' || kind === 'release' || (manual && mode === 'Test all platforms')
  // Check macOS 15 on the first manual run. A full rerun can use another arm64 pool.
  const testMac = Number(attempt) > 1 ? 'macos-latest' : 'macos-15'
  const os = full ? ['windows-latest', mac]
    : manual && mode === 'Mac Universal' ? ['macos-15-intel']
    : manual && mode === 'Apple Silicon' ? [testMac] : ['windows-latest']
  return { kind, beta, full, os }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const env = process.env
  const message = env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).head_commit?.message ?? ''
    : ''
  const plan = buildPlan({ event: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, mode: env.PULT_MODE,
    run: env.GITHUB_RUN_NUMBER, attempt: env.GITHUB_RUN_ATTEMPT, previous: env.PULT_PREVIOUS, version, message })
  console.log(plan)
  for (const [key, value] of Object.entries(plan)) {
    appendFileSync(env.GITHUB_OUTPUT, key + '=' + (Array.isArray(value) ? JSON.stringify(value) : value) + '\n')
  }
}
