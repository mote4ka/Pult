import { useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ArrowRight, Check, Copy, Download, ExternalLink, RefreshCw, SquareTerminal } from 'lucide-react'
import type { Profile } from '../ipc/workspace'
import { Avatar } from './Dialogs'
import { recipient, type Status } from './Usage'

function Command({ text }: { text: string }) {
  const [result, setResult] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setResult('Скопировано')
    } catch {
      setResult('Выделите команду и скопируйте вручную.')
    }
  }
  return <>
    <div className="setup-command">
      <code dir="ltr">{text}</code>
      <button className="plain" onClick={copy} type="button"><Copy />Копировать</button>
    </div>
    {result && <small role="status">{result}</small>}
  </>
}

type InstallProgress = { stage: 'download', bytes: number, total: number | null } | { stage: 'unpack' | 'verify' }

// Keep the download alive when the user changes profiles or leaves the guide.
export function useCliInstall(refresh: () => void) {
  const current = useRef<Channel<InstallProgress> | null>(null)
  const [progress, setProgress] = useState<InstallProgress>()
  const [error, setError] = useState('')
  async function install(project: string, profile: string) {
    if (current.current) return
    const channel = new Channel<InstallProgress>()
    current.current = channel
    channel.onmessage = event => {
      if (current.current === channel) setProgress(event)
    }
    setError('')
    setProgress({ stage: 'download', bytes: 0, total: null })
    try {
      await invoke('install_codex_cli', { project, profile, progress: channel })
      refresh()
    } catch (e) {
      setError(typeof e === 'string' ? e : 'Не удалось установить Codex CLI. Повторите попытку или установите его вручную.')
    } finally {
      current.current = null
      setProgress(undefined)
    }
  }
  return { install, progress, error, clear: () => setError('') }
}

function InstallStatus({ progress }: { progress: InstallProgress }) {
  if (progress.stage !== 'download') return <p role="status">
    {progress.stage === 'unpack' ? 'Распаковываем Codex CLI…' : 'Проверяем, запускается ли Codex CLI…'}
  </p>
  const mib = (bytes: number) => Math.round(bytes / 1048576)
  const { bytes, total } = progress
  return <>
    <p role="status">Скачиваем Codex CLI…</p>
    <div className="setup-progress">
      <progress aria-label="Загрузка Codex CLI" value={total ? bytes : undefined} max={total ?? undefined} />
      {bytes > 0 && <small>{mib(bytes)}{total ? ' из ' + mib(total) : ''} МиБ</small>}
    </div>
  </>
}

function ManualInstallation() {
  const mac = /Mac/i.test(navigator.platform)
  const windows = /Win/i.test(navigator.platform)
  const npm = 'npm install -g @openai/codex'
  const brew = 'brew install --cask codex'
  return <details>
    <summary>Установить вручную</summary>
    {mac && <><p>Если у вас есть Homebrew, откройте «Терминал» и выполните команду.</p><Command text={brew} /></>}
    <p>{mac ? 'Можно также установить Codex CLI через npm.' : windows ? 'Откройте PowerShell.' : 'Откройте терминал.'} Для этой команды нужен Node.js с npm.</p>
    <Command text={npm} />
    <p>Проверьте версию клиента. Если появился номер версии, нажмите «Проверить установку».</p>
    <Command text="codex --version" />
    <p>Если Pult по-прежнему не видит Codex CLI, закройте приложение и откройте его снова.</p>
  </details>
}

function VerificationHelp() {
  return <details>
    <summary>OpenAI просит номер телефона</summary>
    <p>OpenAI иногда просит подтвердить номер телефона отдельно от входа. Код из приложения-аутентификатора для этого не подойдёт.</p>
    <p>Если подтвердить номер не получается, остановите вход. Профиль сохранится. За помощью можно обратиться на help.openai.com.</p>
  </details>
}

// The browser flow outlives the guide. Navigating away must keep cancellation available.
export function useLogin() {
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<{ id: string, text: string }>()
  const current = useRef<Channel<string> | null>(null)
  const [url, setUrl] = useState('')
  const [copied, mark] = useState(false)
  async function copy(attempt = current.current, address = url, id = pending) {
    if (!attempt || !address || attempt !== current.current) return
    try {
      await navigator.clipboard.writeText(address)
      if (attempt === current.current) { mark(true); setError(undefined) }
    } catch {
      if (attempt === current.current) setError({ id: id ?? '', text: 'Не удалось скопировать ссылку. Нажмите ещё раз.' })
    }
  }
  async function signIn(project: string, profile: string, copyOnly = false) {
    if (pending || current.current) return
    const link = new Channel<string>()
    current.current = link
    mark(false)
    link.onmessage = value => {
      if (link !== current.current) return
      setUrl(value)
      if (copyOnly) void copy(link, value, profile)
    }
    setPending(profile)
    setError(undefined)
    try {
      await invoke('login_profile', { project, profile, copyOnly, link })
    } catch (e) {
      setError({ id: profile, text: typeof e === 'string' ? e : 'Вход не завершён. Используйте команду для терминала.' })
    } finally {
      current.current = null
      setUrl('')
      mark(false)
      setPending(undefined)
    }
  }
  async function stop() {
    if (!pending) return
    try {
      await invoke('cancel_turn', { operation: 'login:' + pending })
    } catch {
      setError({ id: pending, text: 'Не удалось остановить вход. Дождитесь окончания попытки.' })
    }
  }
  return { pending, error, signIn, stop, copied, canCopy: !!url, copy: () => copy(), clear: () => setError(undefined) }
}

interface Props {
  profiles: Profile[]
  profile: Profile
  status: Status | undefined
  allowed: boolean
  busy: boolean
  project: string
  login: ReturnType<typeof useLogin>
  installer: ReturnType<typeof useCliInstall>
  choose: (profile: string) => void
  close: () => void
  refresh: () => void
  enable: () => void
  access: () => void
  chat: () => void
}

export function Setup({ profiles, profile, status, allowed, busy, project, login, installer,
  choose, close, refresh, enable, access, chat }: Props) {
  const waiting = login.pending === profile.id
  const problem = login.error?.id === profile.id && login.error.text
  const [checked, setChecked] = useState(false)
  const step = status?.ready ? 3 : waiting || status?.login || status?.version ? 2 : 1
  const locked = busy || waiting
  const retry = (title: string) => <button className="primary" disabled={locked}
    onClick={() => { login.clear(); setChecked(true); refresh() }}><RefreshCw />{title}</button>

  return <section className="setup" aria-label="Подключение аккаунта">
    <div className="setup-bar">
      <button className="plain" disabled={busy} onClick={close}><ArrowLeft />Все профили</button>
      <label>Профиль
        <select value={profile.id} disabled={busy} onChange={e => choose(e.target.value)}>
          {profiles.map(p => <option value={p.id} key={p.id}>{p.name} · ChatGPT{p.enabled ? '' : ' · выключен'}</option>)}
        </select>
      </label>
    </div>
    <div className="setup-card">
      <ol aria-label="Шаги подключения">
        {['Установка', 'Вход', 'Чат'].map((title, index) =>
          <li key={title} aria-current={index + 1 === step ? 'step' : undefined} className={index + 1 < step ? 'done' : ''}>
            <span>{index + 1 < step ? <Check /> : index + 1}</span>{title}
          </li>)}
      </ol>
      <div className="setup-body">
        <div className="setup-service"><Avatar />ChatGPT · {profile.name}</div>
        {waiting ? <>
          <h2>Завершите вход в браузере</h2>
          <p role="status">Выберите аккаунт ChatGPT для «{profile.name}». Pult ждёт подтверждения до 10 минут. Если ссылка истекла раньше, начните вход заново. Откройте ссылку в браузере на этом компьютере. Не передавайте её другим людям.</p>
          {problem && <p className="warning" role="alert">{problem}</p>}
          <div className="setup-actions">
            <button disabled={!login.canCopy} onClick={() => void login.copy()}>{login.copied ? <Check /> : <Copy />}Скопировать ссылку</button>
            <button className="plain" onClick={login.stop}>Остановить вход</button>
          </div>
          {login.copied && <small role="status">Ссылка скопирована</small>}
          <VerificationHelp />
        </> : !profile.enabled ? <>
          <h2>Профиль выключен</h2>
          <p>Включите «{profile.name}», чтобы Pult проверил вход. Профиль станет доступен во всех разрешённых проектах.</p>
          <button className="primary" disabled={locked} onClick={enable}>Включить профиль</button>
        </> : !allowed ? <>
          <h2>Профиль недоступен в этом проекте</h2>
          <p>Разрешите «{profile.name}» в настройках доступа или выберите другой профиль.</p>
          <button className="primary" disabled={locked} onClick={access}>Настроить доступ</button>
        </> : !status ? <h2 role="status">Проверяем профиль…</h2>
          : status.missingCli ? <>
            <h2>Установите Codex CLI</h2>
            <p>Codex CLI нужен для входа в ChatGPT и работы с чатами. Одной установки хватит для всех профилей.</p>
            {installer.progress ? <InstallStatus progress={installer.progress} /> : <>
              <p>Pult скачает пакет OpenAI из реестра npm, проверит его и сохранит в своей папке. Node.js для этого не нужен.</p>
              {installer.error ? <p className="warning" role="alert">{installer.error}</p> :
                checked && <p role="status">Pult пока не видит Codex CLI. Если вы установили его вручную, перезапустите Pult.</p>}
              <div className="setup-actions">
                <button className="primary" disabled={locked || !!login.pending}
                  onClick={() => { setChecked(false); void installer.install(project, profile.id) }}>
                  <Download />{installer.error ? 'Повторить установку' : 'Установить Codex CLI'}
                </button>
                <button disabled={locked} onClick={() => { installer.clear(); setChecked(true); refresh() }}>
                  <RefreshCw />Проверить установку
                </button>
              </div>
              <ManualInstallation />
            </>}
          </> : status.login ? <>
            <h2>Войдите через ChatGPT</h2>
            <p>Выберите нужный аккаунт в браузере. Вводите пароль и код подтверждения только на сайте сервиса.</p>
            {profile.id !== profile.provider && <p>Этот профиль использует отдельный вход. Если браузер выбрал другой аккаунт, смените его перед подтверждением.</p>}
            {problem && <p className="warning" role="alert">{problem}</p>}
            {login.pending && <button className="plain" onClick={() => login.pending && choose(login.pending)}>Вернуться к текущему входу</button>}
            <div className="setup-actions">
              <button className="primary" disabled={locked || !!login.pending} onClick={() => void login.signIn(project, profile.id)}><ExternalLink />Войти через ChatGPT</button>
              <button disabled={locked || !!login.pending} onClick={() => void login.signIn(project, profile.id, true)}><Copy />Скопировать ссылку</button>
              <button disabled={locked} onClick={() => { login.clear(); refresh() }}>Проверить вход</button>
            </div>
            <VerificationHelp />
            <details>
              <summary>Войти через терминал</summary>
              <p>Выполните всю команду в {/Win/i.test(navigator.platform) ? 'PowerShell' : 'терминале'}. Она относится к «{profile.name}». Завершите вход в браузере и нажмите «Проверить вход».</p>
              <Command text={status.login} />
            </details>
          </> : status.ready ? <>
            <h2>Можно начать чат</h2>
            <p>{recipient(status)}</p>
            <p>Проверьте, что выбран нужный аккаунт. Дату подписки можно указать позже.</p>
            <button className="primary" disabled={locked} onClick={chat}>Открыть чат <ArrowRight /></button>
          </> : <>
            <h2>{status.identity ? 'Вход выполнен, чат недоступен' : 'Не удалось проверить профиль'}</h2>
            {status.user && <p>{recipient(status)}</p>}
            <p role="status">{status.reason || 'Проверьте интернет и версию клиента.'}</p>
            {retry('Проверить снова')}
          </>}
      </div>
    </div>
    <p className="setup-foot"><SquareTerminal />Для другого аккаунта выберите «Все профили» → «Добавить профиль».</p>
  </section>
}
