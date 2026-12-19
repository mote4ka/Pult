import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, normalize } from 'node:path'
import { createInterface } from 'node:readline'

const win = process.platform === 'win32'
const home = homedir()
export const dataRoot = process.env.PULT_DATA_DIR || (win
  ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Pult')
  : join(home, process.platform === 'darwin' ? 'Library/Application Support' : '.local/share', 'Pult'))
if (!isAbsolute(dataRoot)) throw Error('PULT_DATA_DIR должен быть абсолютным путём')

export class Problem extends Error {}
export function check(ok, message) {
  if (!ok) throw new Problem(message)
}

export function profileDir(p) {
  return p.builtin ? join(home, '.' + p.provider) : join(dataRoot, 'profiles', p.id)
}

export function loginCommand(p) {
  const cmd = p.provider === 'codex' ? 'codex login' : 'claude auth login --claudeai'
  if (p.builtin && p.provider==='claude') return win ?
    "& { $old = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = $null; claude auth login --claudeai } finally { $env:CLAUDE_CONFIG_DIR = $old } }" :
    'env -u CLAUDE_CONFIG_DIR claude auth login --claudeai'
  const variable = p.provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const dir = profileDir(p)
  if (win) return `& { $old = $env:${variable}; try { $env:${variable} = '${dir.replaceAll("'", "''")}'; ${cmd} } finally { $env:${variable} = $old } }`
  return `${variable}='${dir.replaceAll("'", "'\\''")}' ${cmd}`
}

function binary(name) {
  const paths = [...(process.env.PATH || '').split(delimiter), join(home,'.local','bin'),
    ...(win ? [join(process.env.APPDATA || home, 'npm')] : ['/opt/homebrew/bin','/usr/local/bin','/usr/bin'])]
  for (const dir of paths.filter(isAbsolute)) {
    if (win && /\\Microsoft\\WindowsApps/i.test(dir)) continue
    const file = join(dir, name + (win ? '.exe' : ''))
    if (existsSync(file)) return realpathSync(file)
    if (!win) continue
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
    const scope = name === 'codex' ? '@openai' : '@anthropic-ai'
    const pkg = name === 'codex' ? name : 'claude-code'
    const suffix = pkg + '-win32-' + process.arch
    const root = join(dir,'node_modules',scope,pkg)
    const native = name === 'codex' ? join('vendor',arch+'-pc-windows-msvc','bin','codex.exe') : 'claude.exe'
    for (const candidate of [join(root,'node_modules',scope,suffix,native),join(dir,'node_modules',scope,suffix,native),join(root,native)]) {
      if (existsSync(candidate)) return candidate
    }
  }
  throw new Problem('Не найден ' + name + '. Установите официальный CLI, затем перезапустите Пульт.')
}

// Inherit OS essentials only. Never pass API keys, auth overrides or the parent agent's environment.
export function environment(p) {
  const env = {}
  for (const key of ['PATH','SystemRoot','WINDIR','ComSpec','PATHEXT','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA',
    'ProgramFiles','ProgramFiles(x86)','ProgramData','USERPROFILE','HOME','HOMEDRIVE','HOMEPATH','USERNAME','USER','LANG','LC_ALL','SHELL','XDG_RUNTIME_DIR']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.HOME = home
  env.PATH = [env.PATH, join(home,'.local','bin'), ...(win ? [] : ['/opt/homebrew/bin','/usr/local/bin'])].filter(Boolean).join(delimiter)
  if (p.provider === 'codex') env.CODEX_HOME=profileDir(p)
  else if (!p.builtin) env.CLAUDE_CONFIG_DIR=profileDir(p)
  if (p.provider === 'claude') {
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    env.DISABLE_AUTOUPDATER = '1'
  }
  return env
}

export function samePath(a,b) {
  const key = x => win ? normalize(x).toLowerCase() : normalize(x)
  return typeof a === 'string' && key(a) === key(b)
}

export function client(p, signal, args) {
  signal.throwIfAborted()
  const cwd = join(dataRoot,'empty')
  for (const dir of [cwd, profileDir(p)]) mkdirSync(dir, {recursive:true, mode:0o700})
  const cp = spawn(binary(p.provider), args, {cwd, env:environment(p), windowsHide:true, shell:false, stdio:['pipe','pipe','ignore']})
  const lines = createInterface({input:cp.stdout, crlfDelay:Infinity})
  const iter = lines[Symbol.asyncIterator]()
  const closed = new Promise(resolve => cp.once('close',resolve))
  cp.stdin.on('error', () => {})
  cp.on('error', () => lines.close())
  let interrupt, timer
  const stop = () => {
    if (interrupt && cp.stdin.writable) {
      cp.stdin.write(JSON.stringify(interrupt)+'\n')
      timer = setTimeout(()=>cp.kill(),1200)
    } else cp.kill()
  }
  signal.addEventListener('abort',stop,{once:true})
  return {
    cwd,
    interrupt(value) { interrupt=value },
    write(data) { cp.stdin.write(JSON.stringify(data)+'\n') },
    end(data) { cp.stdin.end(data) },
    async json() {
      cp.stdin.end()
      let raw=''
      for await (const line of iter) raw+=line
      signal.throwIfAborted()
      try { return JSON.parse(raw) } catch { throw new Problem('Не удалось проверить вход в Claude Code.') }
    },
    async next() {
      while (true) {
        signal.throwIfAborted()
        const {value,done} = await iter.next()
        signal.throwIfAborted()
        check(!done, 'Клиент '+p.provider+' завершился без ответа. Проверьте версию CLI и вход.')
        if (!value.trim()) continue
        try { return JSON.parse(value) } catch { throw new Problem('Неожиданный формат ответа CLI. Проверьте версию клиента.') }
      }
    },
    async close() {
      signal.removeEventListener('abort',stop)
      cp.stdin.end()
      const force = setTimeout(()=>cp.kill(),1500)
      await closed
      clearTimeout(force)
      clearTimeout(timer)
      lines.close()
    }
  }
}
