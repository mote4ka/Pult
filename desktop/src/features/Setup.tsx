import { useEffect, useRef, useState } from 'react'
import { invoke, type Channel } from '@tauri-apps/api/core'
import { ArrowRight, Check, Copy, ExternalLink, RefreshCw, SquareTerminal, MessageSquare, Plus } from 'lucide-react'
import { available } from '../state/workspace'
import type { Profile, Project } from '../ipc/workspace'
import { Avatar } from './Dialogs'
import { recipient, Usage, useAccounts, type Status } from './Usage'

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
    <p>Пульт подключается к ChatGPT через Codex CLI. Установите его один раз для всех профилей.</p>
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
      <p>Выполните команду ниже. Если видите номер версии, нажмите «Проверить установку». Если Пульт не видит программу, полностью закройте его и запустите снова.</p>
      <Command text={profile.provider + ' --version'} />
      <p>Инструкции по установке — developers.openai.com/codex/cli.</p>
    </details>
  </>
}

export function PasswordHelp() {
  return <details>
    <summary>Не подходит пароль или вход завис</summary>
    <p>«Operation timed out» означает, что истекло время ожидания. Откройте сайт в обычном браузере и начните вход заново тем же способом, которым регистрировались. Если при регистрации выбрали Google, Apple или Microsoft, используйте ту же кнопку.</p>
    <p>Если это повторяется и в браузере, проверьте другую сеть и доступность cookies и JavaScript для сайта OpenAI. Сбрасывайте пароль только если забыли его.</p>
    <p>Пульт не видит пароль и причину отказа на сайте. Не отправляйте пароль, коды или ссылку входа в чат.</p>
  </details>
}

function Elapsed({ start }: { start: number }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <small>С начала попытки прошло {Math.max(0, Math.floor((now - start) / 1000))} с. Проверка CLI до открытия браузера занимает дополнительное время.</small>
}

function VerificationHelp() {
  return <details>
    <summary>OpenAI просит номер телефона</summary>
    <p>Это отдельная проверка доступа к Codex. Код из приложения-аутентификатора подходит для двухфакторного входа. Если сайт просит подтвердить номер, Пульт не может заменить этот шаг.</p>
    <p>Если подтверждение недоступно, остановите попытку. Профиль сохранится. Для помощи с доступом обратитесь на help.openai.com.</p>
  </details>
}

// The browser flow outlives the guide. Navigating away must keep cancellation available.
type Attempt = {
  id: string, start: number, end?: number, completed?: boolean,
  check?: { at: number, identity: string },
}

export function useLogin(profiles: Profile[] | undefined, masked: boolean) {
  const [attempt, record] = useState<Attempt>()
  const pending = attempt && !attempt.end ? attempt.id : undefined
  const usage = useAccounts(profiles, masked, pending)
  const status = attempt && usage.accounts[attempt.id]
  // Freeze the first post-login result. Routine quota refreshes must never count as a login.
  useEffect(() => {
    if (!attempt?.completed || !attempt.end || attempt.check || !status) return
    const fresh = !status.stale && status.checkedAt >= Math.floor(attempt.end / 1000)
    const check = { at: Date.now(), identity: fresh && status.ready ? status.identity : '' }
    record(current => current === attempt ? { ...current, check } : current)
  }, [attempt, status])
  const [error, setError] = useState<{ id: string, text: string }>()
  async function signIn(project: string, profile: string, link?: Channel<string>) {
    if (pending) return
    const start = Date.now()
    record({ id: profile, start })
    let completed = false
    setError(undefined)
    try {
      if (link) await invoke('login_web_profile', { project, profile, link })
      else await invoke('login_profile', { project, profile })
      completed = true
    } catch (e) {
      setError({ id: profile, text: typeof e === 'string' ? e : 'Вход не завершён. Используйте команду для терминала.' })
    } finally {
      record({ id: profile, start, end: Date.now(), completed })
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
  return { usage, pending, attempt, error, signIn, stop, clear: () => setError(undefined) }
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
  refresh: () => void
  enable: () => void
  access: () => void
  chat: () => void
}

export function Setup({ profiles, profile, status, allowed, busy, project, login,
  choose, refresh, enable, access, chat }: Props) {
  const waiting = login.pending === profile.id
  const attempt = login.attempt?.id === profile.id ? login.attempt : undefined
  const problem = login.error?.id === profile.id && login.error.text
  const [checked, setChecked] = useState(false)
  const step = status?.ready ? 3 : waiting || status?.login || status?.version ? 2 : 1
  const locked = busy || waiting
  const retry = (title: string) => <button className="primary" disabled={locked}
    onClick={() => { login.clear(); setChecked(true); refresh() }}><RefreshCw />{title}</button>

  return <>
    <div className="setup-card">
      <ol aria-label="Шаги подключения">
        {['Установка', 'Вход', 'Чат'].map((title, index) =>
          <li key={title} aria-current={index + 1 === step ? 'step' : undefined} className={index + 1 < step ? 'done' : ''}>
            <span>{index + 1 < step ? <Check /> : index + 1}</span>{title}
          </li>)}
      </ol>
      <div className="setup-body">
        <div className="setup-service">
          <Avatar />
          <label>Профиль
            <select value={profile.id} disabled={busy} onChange={e => choose(e.target.value)}>
              {profiles.map(p => <option value={p.id} key={p.id}>ChatGPT · {p.name}{p.enabled ? '' : ' · выключен'}</option>)}
            </select>
          </label>
        </div>
        {problem && <p className="warning" role="alert">{problem}</p>}
        {attempt?.end && <small>
          Попытка входа CLI · {new Date(attempt.start).toLocaleTimeString('ru')} · {Math.max(0, Math.round((attempt.end - attempt.start) / 1000))} с
          {attempt.completed ? ' · Команда завершена' : ' · Вход прерван'}
        </small>}
        {attempt?.check?.identity && attempt.check.identity === status?.identity && <small>
          Профиль подтверждён в {new Date(attempt.check.at).toLocaleTimeString('ru')} · С учётом проверки {Math.max(0, (attempt.check.at - attempt.start) / 1000).toFixed(1)} с
        </small>}
        {waiting ? <>
          <h2>Завершите вход в браузере</h2>
          <p role="status">Выберите аккаунт ChatGPT для «{profile.name}». Ожидаем подтверждения до трёх минут. Если браузер не открылся, остановите вход и используйте команду для терминала.</p>
          {attempt && <Elapsed start={attempt.start} />}
          <PasswordHelp />
          <button onClick={login.stop}>Остановить вход</button>
          <VerificationHelp />
        </> : !profile.enabled ? <>
          <h2>Профиль выключен</h2>
          <p>Включите «{profile.name}», чтобы Пульт проверил вход. Профиль станет доступен во всех разрешённых проектах.</p>
          <button className="primary" disabled={locked} onClick={enable}>Включить профиль</button>
        </> : !allowed ? <>
          <h2>Профиль недоступен в этом проекте</h2>
          <p>Разрешите «{profile.name}» в настройках доступа или выберите другой профиль.</p>
          <button className="primary" disabled={locked} onClick={access}>Настроить доступ</button>
        </> : !status ? <h2 role="status">Проверяем профиль…</h2>
          : status.missingCli ? <>
            <Installation profile={profile} />
            {checked && <p role="status">Клиент пока не найден. Проверьте установку по инструкции выше и перезапустите Пульт.</p>}
            {retry('Проверить установку')}
          </> : status.login ? <>
            <h2>Войдите через ChatGPT</h2>
            {attempt?.completed && !attempt.check?.identity && <p className="warning">CLI завершил команду, но профиль не подтвердил вход. Проверьте аккаунт и выполните команду для этого профиля в терминале.</p>}
            <PasswordHelp />
            <p>В браузере выберите нужный аккаунт или введите почту и пароль от ChatGPT на сайте OpenAI. Если потребуется, подтвердите вход. Затем вернитесь в Пульт.</p>
            {profile.id !== profile.provider && <p>Этот профиль использует отдельный вход. Если браузер выбрал другой аккаунт, смените его перед подтверждением.</p>}
            {login.pending && <button className="plain" onClick={() => login.pending && choose(login.pending)}>Вернуться к текущему входу</button>}
            <div className="setup-actions">
              <button className="primary" disabled={locked || !!login.pending} onClick={() => void login.signIn(project, profile.id)}><ExternalLink />Войти через ChatGPT</button>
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
            <Usage status={status} />
            {!status.reason && <p role="status">Проверьте интернет и версию клиента.</p>}
            {retry('Проверить снова')}
          </>}
      </div>
    </div>
    <p className="setup-foot"><SquareTerminal />Для другого аккаунта выберите «Все профили» → «Добавить профиль».</p>
  </>
}

// Keep the local profile picker in the trusted main window. The Web window
// only receives its fixed start address and never participates in CLI login.
export function ChatAccess({ web, project, profiles, selected, login, locked, choose, configure, add, details, chat, blank }: {
  web: { selected: number, connect: (project: string, profile: string) => Promise<void> },
  project: Project, profiles: Profile[], selected: Profile | undefined, login: ReturnType<typeof useLogin>,
  locked: boolean, choose: (id: string) => void, configure: () => void, add: () => void,
  details: () => void, chat: () => Promise<void>, blank: boolean,
}) {
  const options = profiles.filter(p => available(project, p))
  const profile = options.find(p => p.id === selected?.id)
  const status = profile && login.usage.accounts[profile.id]
  const attempt = login.attempt
  const resume = useRef(false)

  // A single explicit login can open an empty conversation once. Leaving
  // this view, switching profiles or seeing a failed probe cancels the intent.
  useEffect(() => {
    if (!resume.current) return
    if (!profile || locked || !blank || attempt?.id !== profile.id || (attempt.end && !attempt.completed)) {
      resume.current = false
      return
    }
    if (!attempt.check) return
    resume.current = false
    if (attempt.check.identity && status?.ready && attempt.check.identity === status.identity) void chat()
  }, [profile, locked, blank, attempt, status, chat])

  const disabled = locked || !!login.pending
  return <section className="chat-access" aria-label="Внутренний чат Пульта">
    <div className="access-head">
      <h2><MessageSquare />Внутренний чат Пульта</h2>
      <button className="plain" disabled={disabled} onClick={add}><Plus />Добавить профиль</button>
    </div>
    {options.length > 0 && <label>Профиль чата
      <select value={profile?.id ?? ''} disabled={disabled} onChange={e => choose(e.target.value)}>
        {!profile && <option value="" disabled>Выберите профиль</option>}
        {options.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>}
    {login.error && login.error.id === profile?.id && <p className="warning" role="alert">{login.error.text}</p>}
    {login.pending ? <>
      <p role="status">Завершите вход на сайте OpenAI в браузере. Пульт проверит аккаунт и доступный лимит.</p>
      <div className="setup-actions">
        <button disabled={locked} onClick={() => { resume.current = false; void login.stop() }}>Остановить вход</button>
        <button className="plain" disabled={locked} onClick={configure}>Помощь со входом</button>
      </div>
    </> : !profile ? <>
      <p>Выберите включённый профиль с доступом к проекту или создайте новый.</p>
      <button disabled={locked} onClick={configure}>Настроить профиль</button>
    </> : !status ? <p role="status">Проверяем вход и лимиты…</p>
      : status.missingCli ? <>
        <p>Для чата с проектами и агентами один раз установите Codex CLI и войдите через ChatGPT.</p>
        <button disabled={locked} onClick={details}>Как подключить чат <ArrowRight /></button>
      </> : status.login ? <>
        <p>Подтвердите подключение на сайте OpenAI через выбранный веб-аккаунт или войдите отдельно в браузере. Проверьте аккаунт перед подтверждением.</p>
        {attempt?.id === profile.id && attempt.completed && <p role="alert" className="warning">Профиль пока не подтверждён. Проверьте вход в настройках.</p>}
        <div className="setup-actions">
          <button className="primary" disabled={locked} onClick={() => void web.connect(project.id, profile.id)}>Подключить через Web {web.selected}</button>
          <button disabled={locked} onClick={() => {
            resume.current = blank
            void login.signIn(project.id, profile.id)
          }}><ExternalLink />{blank ? 'Войти и открыть чат' : 'Войти через ChatGPT'}</button>
          <button className="plain" disabled={locked} onClick={details}>Настройки входа</button>
        </div>
      </> : <>
        <Usage status={status} />
        {status.ready ? <button className="primary" disabled={locked} onClick={() => void chat()}>Открыть чат <ArrowRight /></button>
          : <button disabled={locked} onClick={() => login.usage.refresh(profile.id)}><RefreshCw />Проверить снова</button>}
      </>}
  </section>
}
