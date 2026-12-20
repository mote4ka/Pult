import { PasswordHelp } from './Setup'
import { useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { AppWindow, ArrowLeft, ExternalLink, Globe, LockKeyhole, SquareTerminal } from 'lucide-react'

export type SetupMode = 'cli' | 'web'
export const preferredMode = (): SetupMode => localStorage.getItem('setup-mode') === 'web' ? 'web' : 'cli'

type Target = 'app' | 'browser'

function CodexWeb() {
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

  return <div className="setup-card web-mode">
    <div className="web-address"><LockKeyhole />chatgpt.com/codex/cloud</div>
    <div className="setup-body">
      <h2>Codex в облаке</h2>
      <p>Войдите на сайте OpenAI в системном браузере или в отдельном окне Пульта. Устанавливать Codex CLI не нужно.</p>
      <div className="setup-actions">
        <button className="primary" disabled={!!opening} onClick={() => void launch('browser')}>
          <ExternalLink />{opening === 'browser' ? 'Открываем сайт…' : 'Открыть в браузере'}
        </button>
        <button disabled={!!opening} onClick={() => void launch('app')}>
          <AppWindow />{opening === 'app' ? 'Открываем окно…' : 'Открыть в Пульте'}
        </button>
      </div>
      {problem && <p className="warning" role="alert">{problem}</p>}
      {opened && <p role="status">{opened === 'app' ? 'Окно Codex Web открыто.' : 'Ссылка передана браузеру.'}</p>}
      <div className="web-note">
        <strong>Проверьте аккаунт на сайте</strong>
        <p>Окно общее для всех проектов. Смена профиля CLI не меняет веб-аккаунт. Пульт не переносит сюда чаты, файлы и лимиты.</p>
        <p>Встроенное окно блокирует всплывающие окна и некоторые переходы. Если вход остановился, откройте сайт в браузере и продолжайте там. Входы в браузере, окне Пульта и CLI независимы.</p>
        <PasswordHelp />
      </div>
    </div>
  </div>
}

export function SetupFrame({ mode, select, close, locked, children }: {
  mode: SetupMode, select: (mode: SetupMode) => void, close: () => void, locked: boolean, children: ReactNode,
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
    {mode === 'web' ? <CodexWeb /> : children}
  </section>
}
