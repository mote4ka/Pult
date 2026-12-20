import { useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ArrowRight, Check, Copy, ExternalLink, RefreshCw, SquareTerminal } from 'lucide-react'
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

function Installation({ profile }: { profile: Profile }) {
  const mac = /Mac/i.test(navigator.platform)
  const windows = /Win/i.test(navigator.platform)
  const npm = 'npm install -g @openai/codex'
  const brew = 'brew install --cask codex'
  return <>
    <h2>Установите Codex CLI</h2>
    <p>Pult подключается к ChatGPT через Codex CLI. Установите его один раз для всех профилей.</p>
    <p>{mac ? 'Нажмите ⌘ + Пробел и откройте «Терминал».' : windows ? 'Откройте PowerShell.' : 'Откройте терминал.'}{' '}
      {mac ? 'При установленном Homebrew выполните команду ниже.' : 'При установленном Node.js выполните команду npm.'}</p>
    <Command text={mac ? brew : npm} />
    {mac && <details>
      <summary>Установить через npm</summary>
      <p>Если у вас есть Node.js, можно использовать npm вместо Homebrew.</p>
      <Command text={npm} />
    </details>}
    <details>
      <summary>Как проверить установку?</summary>
      <p>Выполните команду ниже. Если видите номер версии, нажмите «Проверить установку». Если Pult не видит программу, полностью закройте его и запустите снова.</p>
      <Command text={profile.provider + ' --version'} />
      <p>Инструкции по установке — developers.openai.com/codex/cli.</p>
    </details>
  </>
}

function VerificationHelp() {
  return <details>
    <summary>OpenAI просит номер телефона</summary>
    <p>Это отдельная проверка доступа к Codex. Код из приложения-аутентификатора подходит для двухфакторного входа. Если сайт просит подтвердить номер, Pult не может заменить этот шаг.</p>
    <p>Если подтверждение недоступно, остановите попытку. Профиль сохранится. Для помощи с доступом обратитесь на help.openai.com.</p>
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
  choose: (profile: string) => void
  close: () => void
  refresh: () => void
  enable: () => void
  access: () => void
  chat: () => void
}

export function Setup({ profiles, profile, status, allowed, busy, project, login,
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
          <p role="status">Выберите аккаунт ChatGPT для «{profile.name}». Ожидаем подтверждения до трёх минут. Откройте ссылку в браузере на этом компьютере. Не передавайте её другим людям.</p>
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
            <Installation profile={profile} />
            {checked && <p role="status">Клиент пока не найден. Проверьте установку по инструкции выше и перезапустите Pult.</p>}
            {retry('Проверить установку')}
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
