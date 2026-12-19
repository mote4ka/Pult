import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ArrowRight, Check, Copy, ExternalLink, RefreshCw, SquareTerminal } from 'lucide-react'
import type { Profile } from '../ipc/workspace'
import { Avatar, service } from './Dialogs'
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
  const codex = profile.provider === 'codex'
  const standalone = codex && !windows
  const npm = 'npm install -g ' + (codex ? '@openai/codex' : '@anthropic-ai/claude-code')
  const brew = 'brew install --cask ' + (codex ? 'codex' : 'claude-code')
  return <>
    <h2>Установите {service[profile.provider]}</h2>
    <p>Пульт использует командную строку для связи с {codex ? 'ChatGPT' : 'Claude'}. Установку нужно выполнить один раз для всех профилей этого сервиса.</p>
    <p>{mac ? 'Нажмите ⌘ + Пробел и откройте «Терминал».' : windows ? 'Откройте PowerShell.' : 'Откройте терминал.'}{' '}
      {standalone ? 'Вставьте команду и нажмите Enter. Она скачает и запустит официальный установщик OpenAI.' :
        mac ? 'Выполните команду Homebrew.' : 'При установленном Node.js выполните команду npm.'}</p>
    <Command text={standalone ? 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' : mac ? brew : npm} />
    {(mac || standalone) && <details>
      <summary>Другой способ установки</summary>
      <p>Достаточно одного способа. Если у вас уже есть {mac && codex ? 'Homebrew' : 'Node.js с npm'}, можно использовать эту команду.</p>
      <Command text={mac && codex ? brew : npm} />
    </details>}
    <details>
      <summary>Как проверить установку?</summary>
      <p>Выполните команду ниже. Если видите номер версии, нажмите «Проверить установку». Если Пульт не видит программу, полностью закройте его и запустите снова.</p>
      <Command text={profile.provider + ' --version'} />
      <p>Инструкции по установке — {codex ? 'developers.openai.com/codex/cli' : 'code.claude.com/docs/ru/setup'}.</p>
    </details>
  </>
}

interface Props {
  profiles: Profile[]
  profile: Profile
  status?: Status
  allowed: boolean
  busy: boolean
  waiting: boolean
  setWaiting: (waiting: boolean) => void
  choose: (profile: string) => void
  close: () => void
  refresh: () => void
  enable: () => void
  access: () => void
  chat: () => void
}

export function Setup({ profiles, profile, status, allowed, busy, waiting, setWaiting,
  choose, close, refresh, enable, access, chat }: Props) {
  const [problem, setProblem] = useState('')
  const [checked, setChecked] = useState(false)
  const codex = profile.provider === 'codex'
  const provider = codex ? 'ChatGPT' : 'Claude'
  const step = status?.ready ? 3 : status?.login || status?.version ? 2 : 1
  const locked = busy || waiting
  const retry = (title: string) => <button className="primary" disabled={locked}
    onClick={() => { setProblem(''); setChecked(true); refresh() }}><RefreshCw />{title}</button>

  async function stopLogin() {
    try {
      await invoke('cancel_turn', { operation: 'login:' + profile.id })
    } catch {
      setProblem('Не удалось остановить вход. Дождитесь окончания попытки.')
    }
  }

  async function signIn() {
    if (!status?.login || locked) return
    setWaiting(true)
    setProblem('')
    try {
      await invoke('login_profile', { profile: profile.id })
    } catch (e) {
      setProblem(typeof e === 'string' ? e : 'Вход не завершён. Попробуйте команду из раздела ниже.')
    } finally {
      setWaiting(false)
      refresh()
    }
  }

  return <section className="setup" aria-label="Подключение аккаунта">
    <div className="setup-bar">
      <button className="plain" disabled={locked} onClick={close}><ArrowLeft />Все профили</button>
      <label>Профиль
        <select value={profile.id} disabled={locked} onChange={e => choose(e.target.value)}>
          {profiles.map(p => <option value={p.id} key={p.id}>{p.name} · {p.provider === 'codex' ? 'ChatGPT' : 'Claude'}{p.enabled ? '' : ' · выключен'}</option>)}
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
        <div className="setup-service"><Avatar provider={profile.provider} />{provider} · {profile.name}</div>
        {!profile.enabled ? <>
          <h2>Профиль выключен</h2>
          <p>Включите «{profile.name}», чтобы Пульт проверил вход. Это сделает профиль доступным во всех разрешённых проектах.</p>
          <button className="primary" disabled={locked} onClick={enable}>Включить профиль</button>
        </> : !allowed ? <>
          <h2>Профиль недоступен в этом проекте</h2>
          <p>Разрешите «{profile.name}» в настройках доступа или выберите другой профиль.</p>
          <button className="primary" disabled={locked} onClick={access}>Настроить доступ</button>
        </> : waiting ? <>
          <h2>Завершите вход в браузере</h2>
          <p role="status">Выберите аккаунт {provider} для «{profile.name}». Ожидаем подтверждения до трёх минут. Если браузер не открылся, остановите вход и используйте команду для терминала.</p>
          {problem && <p className="warning" role="alert">{problem}</p>}
          <button onClick={stopLogin}>Остановить вход</button>
        </> : !status ? <h2 role="status">Проверяем профиль…</h2>
          : status.missingCli ? <>
            <Installation profile={profile} />
            {checked && <p role="status">Клиент пока не найден. Проверьте установку по инструкции выше и перезапустите Пульт.</p>}
            {retry('Проверить установку')}
          </> : status.login ? <>
            <h2>Войдите через {provider}</h2>
            <p>{codex ? 'В браузере выберите нужный аккаунт ChatGPT. Если потребуется вход, используйте Google, Apple или почту и пароль от ChatGPT. Пульту не нужны пароль от почты и API-ключ.' :
              'В браузере выберите аккаунт Claude с подпиской.'} Пароль и код подтверждения вводите только на сайте сервиса.</p>
            {profile.id !== profile.provider && <p>Этот профиль использует отдельный вход. Если браузер выбрал другой аккаунт, смените его перед подтверждением.</p>}
            {problem && <p className="warning" role="alert">{problem}</p>}
            <div className="setup-actions">
              <button className="primary" disabled={locked} onClick={signIn}><ExternalLink />Войти через {provider}</button>
              <button disabled={locked} onClick={refresh}>Проверить вход</button>
            </div>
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
    <p className="setup-foot"><SquareTerminal />Для другого аккаунта нажмите «Добавить профиль». У каждого профиля свой вход и лимиты.</p>
  </section>
}
