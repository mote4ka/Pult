import { PasswordHelp } from './Setup'
import { useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { AppWindow, ArrowLeft, ExternalLink, Globe, LockKeyhole, SquareTerminal } from 'lucide-react'

export type SetupMode = 'cli' | 'web'
export const preferredMode = (): SetupMode => localStorage.getItem('setup-mode') === 'cli' ? 'cli' : 'web'

type Target = 'app' | 'browser' | 'chrome'

function WebActions({ compact = false, locked = false }: { compact?: boolean, locked?: boolean }) {
  const mac = /Mac/i.test(navigator.platform)
  const [opening, setOpening] = useState<Target>()
  const [opened, setOpened] = useState<Target>()
  const [problem, setProblem] = useState('')

  async function launch(target: Target) {
    if (opening) return
    setOpening(target)
    setOpened(undefined)
    setProblem('')
    try {
      await invoke('open_codex_web', { target })
      setOpened(target)
    } catch (e) {
      setProblem(typeof e === 'string' ? e : 'Откройте chatgpt.com/codex/cloud в браузере.')
    } finally {
      setOpening(undefined)
    }
  }

  return <>
    <div className="setup-actions">
      <button className={compact ? undefined : "primary"} disabled={locked || !!opening} onClick={() => void launch('browser')}>
        <ExternalLink />{opening === 'browser' ? 'Открываем сайт…' : 'Открыть в браузере'}
      </button>
      {mac && <button disabled={locked || !!opening} onClick={() => void launch('chrome')}>
        <Globe />{opening === 'chrome' ? 'Открываем Chrome…' : 'В окне Chrome'}
      </button>}
      <button disabled={locked || !!opening} onClick={() => void launch('app')}>
        <AppWindow />{opening === 'app' ? 'Открываем окно…' : 'Открыть в Пульте'}
      </button>
    </div>
    {opened === 'app' && <p className="web-retry">Если после пароля появилось «Operation timed out», закройте окно с ошибкой и выберите «Открыть в браузере». Вход продолжится в браузере отдельно от Пульта.</p>}
    {problem && <p className="warning" role="alert">{problem}</p>}
    {opened && <p role="status">{opened === 'app' ? 'Окно Codex Web открыто.' : opened === 'chrome'
      ? 'Ссылка передана Chrome. Проверьте выбранный аккаунт в окне браузера.' : 'Ссылка передана браузеру.'}</p>}
  </>
}

export function AccountWeb({ locked, open, slot }: { locked: boolean, open: () => void, slot: number }) {
  return <section className="account-web" aria-label="Codex Web">
    <div>
      <h2><Globe />Codex Web</h2>
      <small>Вход на сайте OpenAI без установки CLI. Профили ниже подключаются отдельно.</small>
    </div>
    <button disabled={locked} onClick={open}>Открыть Web {slot}</button>
    <details><summary>Другие окна</summary><WebActions compact locked={locked} /></details>
  </section>
}

function CodexWeb() {
  return <div className="setup-card web-mode">
    <div className="web-address"><LockKeyhole />chatgpt.com/codex/cloud</div>
    <div className="setup-body">
      <h2>Codex в облаке</h2>
      <p>Отдельное окно сайта. Веб-вход и история остаются на сайте.</p>
      <WebActions />
      <div className="web-note">
        {/Mac/i.test(navigator.platform) && <p>«В окне Chrome» запускает сайт как отдельное приложение с профилем Google Chrome. Требуется установленный Chrome.</p>}
        <strong>Проверьте аккаунт на сайте</strong>
        <p>«Открыть в Пульте» использует Web 1. Браузер и Chrome используют свои профили. Для других веб-аккаунтов выберите «Открыть веб-чат» выше. История сайта не переносится в CLI.</p>
        <p>Встроенное окно блокирует всплывающие окна и некоторые переходы. Если вход остановился, откройте сайт в браузере и продолжайте там. Входы в браузере, окне Пульта и CLI независимы.</p>
        <PasswordHelp />
      </div>
    </div>
  </div>
}

export function SetupFrame({ mode, select, close, locked, access, children }: {
  mode: SetupMode, select: (mode: SetupMode) => void, close: () => void, locked: boolean, access: ReactNode, children: ReactNode,
}) {
  function choose(next: SetupMode) {
    localStorage.setItem('setup-mode', next)
    select(next)
  }
  return <section className="setup" aria-label="Подключение аккаунта">
    <div className="setup-bar">
      <button className="plain" disabled={locked} onClick={close}><ArrowLeft />Все профили</button>
      <div className="setup-modes" role="group" aria-label="Способ работы с Codex">
        <button aria-pressed={mode === 'cli'} disabled={locked} onClick={() => choose('cli')}><SquareTerminal />Codex CLI</button>
        <button aria-pressed={mode === 'web'} disabled={locked} onClick={() => choose('web')}><Globe />Codex Web</button>
      </div>
    </div>
    {mode === 'web' ? <>{access}<details className="web-extras"><summary>Другие окна и помощь со входом</summary><CodexWeb /></details></> : children}
  </section>
}
