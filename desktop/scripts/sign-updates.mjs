// Run only for trusted release builds. Never pass the signing key on the command line.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const { GITHUB_REF: ref, PULT_KIND: kind, PULT_BETA_BUILD: beta } = process.env
const read = path => readFileSync(path, 'utf8').trim()
const config = path => JSON.parse(read(new URL(path, import.meta.url)))
const { version: base } = config('../package.json')
if (!/^\d+\.\d+\.\d+$/.test(base) || base !== config('../src-tauri/tauri.conf.json').version) {
  throw new Error('Invalid Pult version')
}
const full = kind === 'beta-draft' || kind === 'beta-release' || kind === 'release'
const stable = kind === 'release'
const version = stable ? base : `${base}-beta.${beta}`
if ((!full && kind !== 'beta') || (stable ? !!beta : !/^[1-9]\d*$/.test(beta)) ||
    (ref !== 'refs/tags/v' + version && (stable || ref !== 'refs/heads/main'))) {
  throw new Error('Release ref does not match the compiled version')
}
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) throw new Error('Missing Pult signing key')
const release = beta ? `0.beta.${beta}` : '1'
const cli = fileURLToPath(new URL('../node_modules/@tauri-apps/cli/tauri.js', import.meta.url))
const platforms = {}
const packages = {
  'windows-x86_64': 'Pult-Setup.exe',
  'windows-x86_64-portable': 'Pult.exe',
  ...(full ? {
    'darwin-aarch64': 'Pult.app.tar.gz',
    'linux-x86_64': `Pult-${base}-${release}.x86_64.rpm`,
  } : {}),
}
for (const [platform, file] of Object.entries(packages)) {
  const stat = lstatSync(file)
  if (!stat.isFile() || !stat.size) throw new Error('Missing ' + file)
  execFileSync(process.execPath, [cli, 'signer', 'sign', '--app-version', version, file], {
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const signature = read(file + '.sig')
  const comment = Buffer.from(signature, 'base64').toString('utf8').split(/\r?\n/)[2]
  if (!comment?.endsWith(`\tfile:${file}\tversion:${version}`)) throw new Error('Invalid signed metadata for ' + file)
  platforms[platform] = { signature, url: `https://github.com/mote4ka/Pult/releases/download/v${version}/${file}` }
}
const manifest = { version, pub_date: new Date().toISOString(), platforms }
const json = JSON.stringify(manifest, null, 2) + '\n'
writeFileSync('latest-windows.json', json)
if (full) writeFileSync('latest.json', json)
