// Run from the repository root with npm run build, or from desktop with npm run build:local.
// Builds and tests only. Installation is a separate action in the running app.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = dirname(desktop)
const rust = join(desktop, 'src-tauri')
const target = join(rust, 'target')
const scripts = join(desktop, 'scripts')
const npm = process.env.npm_execpath
const read = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
const version = json(join(desktop, 'package.json')).version
const release = join(target, 'release')
const installer = join(release, 'bundle', 'nsis', 'Pult_' + version + '_x64-setup.exe')
const exe = join(release, 'pult-desktop.exe')
const fixture = join(target, 'debug', 'examples', 'agent_fixture.exe')

function validate() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('This installer requires Windows x64.')
  if (!npm) throw Error('Start with npm run build in the repository root.')
  if (process.env.PULT_BETA_BUILD) throw Error('A local build requires a plain application version.')
  const lock = json(join(desktop, 'package-lock.json'))
  const versions = [lock.version, lock.packages[''].version, json(join(rust, 'tauri.conf.json')).version,
    read(join(rust, 'Cargo.toml')).match(/^version = "([^"]+)"/m)?.[1],
    read(join(rust, 'Cargo.lock')).match(/^name = "pult-desktop"\r?\nversion = "([^"]+)"/m)?.[1]]
  if (!/^\d+\.\d+\.\d+$/.test(version) || versions.some(v => v !== version)) {
    throw Error('Check Pult versions in package.json, package-lock.json, Cargo.toml, Cargo.lock and tauri.conf.json.')
  }
  if (!existsSync(join(desktop, 'node_modules', '@tauri-apps', 'cli'))) throw Error('Install desktop dependencies with npm ci --prefix desktop.')
}

function main() {
  validate()
  const artifacts = join(desktop, 'artifacts')
  mkdirSync(artifacts, {recursive:true})
  const run = mkdtempSync(join(artifacts, 'verify-pult-' + version + '-'))
  const env = { ...process.env, CARGO_TARGET_DIR: target, NO_COLOR: '1', PYTHONOPTIMIZE: '0' }
  // A restricted command environment may omit this Win32 variable. With Ninja
  // CMake then leaves the CPU type empty and ggml uses its scalar fallback.
  env.PROCESSOR_ARCHITECTURE ||= 'AMD64'
  // whisper.cpp uses CMake. An older copy on PATH may not know the generator
  // for the active Visual Studio toolchain. Prefer its bundled CMake in that case.
  if (!env.CMAKE && !env.CMAKE_GENERATOR && env['ProgramFiles(x86)']) {
    const vswhere = join(env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
    if (existsSync(vswhere)) {
      const vs = spawnSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property', 'installationPath'], { encoding: 'utf8', windowsHide: true }).stdout?.trim()
      const bundled = vs && join(vs, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin', 'cmake.exe')
      if (bundled && existsSync(bundled)) {
        env.CMAKE = bundled
        const ninja = join(vs, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'Ninja')
        if (existsSync(join(ninja, 'ninja.exe'))) {
          env.CMAKE_GENERATOR = 'Ninja'
          env.PATH = ninja + ';' + (env.PATH ?? env.Path ?? '')
        }
      }
    }
  }
  const steps = []
  function check(name, cwd, program, args, expected) {
    const start = Date.now()
    const log = join(run, name + '.log')
    const fd = openSync(log, 'wx')
    let result
    try {
      result = spawnSync(program, args, { cwd, env, windowsHide:true, stdio:['ignore', fd, fd] })
    } finally { closeSync(fd) }
    const output = read(log).replace(/\x1b\[[0-9;]*m/g, '')
    if (result.error || result.status !== 0 || (expected && !expected.test(output))) {
      const reason = result.error?.message ?? (result.status === 0 ? 'Missing test result' : 'Exit ' + (result.signal ?? result.status))
      const lines = output.trim().split(/\r?\n/)
      const failure = lines.findIndex(line => /^\s*(FAIL\s|error[\[:]|\S*Error:|Traceback \()/.test(line))
      const context = failure < 0 ? lines.slice(-12) : lines.slice(failure, failure + 10)
      throw Error(name + ' · ' + reason + '\n' + context.join('\n').slice(0,1500) + '\nLog: ' + log)
    }
    const seconds = Math.round((Date.now() - start) / 1000)
    steps.push({ name, seconds })
    console.log('OK ' + name + ' (' + seconds + 's)')
  }
  const runNpm = (name, cwd, ...args) => check(name, cwd, process.execPath, [npm, ...args])
  console.log('Pult ' + version + ' · ' + relative(root, run))
  check('python', desktop, 'python', ['--version'])
  runNpm('project-tests', root, 'test')
  runNpm('desktop-tests', desktop, 'test')
  check('clippy', rust, 'cargo', ['clippy','--locked','--all-targets','--','-D','warnings'])
  check('rust-tests', rust, 'cargo', ['test','--locked'], /test result: ok\. [1-9]\d* passed/)
  check('fixture', rust, 'cargo', ['build','--locked','--example','agent_fixture'])
  // Tauri's beforeBuildCommand already runs TypeScript and Vite.
  runNpm('windows', desktop, 'run','tauri','--','build','--bundles','nsis')
  check('metadata', rust, 'cargo', ['test','--locked','--lib',
    'updates::local::tests::packaged_windows_metadata','--','--ignored','--exact'], /test result: ok\. 1 passed/)
  check('startup', desktop, 'python', [join(scripts,'test-installed.py'), exe, join(run,'startup')], /Verified upgrade from schema v9/)
  for (const name of ['background','night','telegram-worker']) {
    check(name, desktop, 'python', [join(scripts,'test-' + name + '.py'),exe,fixture,join(run,name)], /Verified /)
  }
  const sha256 = createHash('sha256').update(readFileSync(installer)).digest('hex')
  const result = { version, installer, sha256, steps }
  writeFileSync(join(run, 'verified.json'), JSON.stringify(result, null, 2) + '\n')
  console.log('Installer: ' + installer + '\nSHA-256: ' + sha256)
}

try { main() } catch (error) {
  console.error('Build stopped. ' + error.message)
  process.exitCode = 1
}
