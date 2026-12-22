import { useEffect, useRef, useState } from 'react'
import type { Project } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import type { useLogin } from './Setup'
import { invoke, Channel } from '@tauri-apps/api/core'
import { ArrowLeft, Globe, Plus } from 'lucide-react'

const slots = 'codex-web-slots'
const recent = 'codex-web-recent'
const label = (n: number) => 'Web ' + n

// Only integers are remembered locally. The site owns authentication and history.
export function useWebChats(login: ReturnType<typeof useLogin>, project: Project | undefined) {
  const [total, setCount] = useState(() => {
    const n = Number(localStorage.getItem(slots))
    return Number.isInteger(n) && n >= 3 && n <= 9 ? n : 3
  })
  const stored = project?.webSlot ?? 0
  const saved = Number.isInteger(stored) && stored >= 1 && stored <= 9 ? stored : 0
  const count = Math.max(total, saved)
  const [choice, choose] = useState<{ project: string, slot: number }>()
  const selected = choice && choice.project === project?.id ? choice.slot : saved || (() => {
    const n = Number(localStorage.getItem(recent))
    return Number.isInteger(n) && n >= 1 && n <= count ? n : 1
  })()
  function pick(slot: number) {
    if (project) choose({ project: project.id, slot })
  }
  const [active, show] = useState(0)
  const [opening, wait] = useState(false)
  const [error, warn] = useState('')
  const [device, setDevice] = useState(false)
  const [code, setCode] = useState('')
  const pending = useRef(false)
  const paused = useRef<string | undefined>(undefined)
  const numbers = Array.from({ length: count }, (_, i) => i + 1)

  async function open(slot: number, verify = false, limit = count) {
    if (pending.current || !Number.isInteger(slot) || slot < 0 || slot > Math.min(limit,9)) return false
    pending.current = true
    wait(true)
    warn('')
    try {
      if (!slot && active && !device) {
        await invoke('pause_web_chat', { slot: active })
        paused.current = project?.id
      } else {
        if (paused.current && (paused.current !== project?.id || verify)) {
          await invoke('web_chat', {slot:0})
          paused.current = undefined
        }
        await invoke('web_chat', verify ? { slot, device: true } : { slot })
        paused.current = undefined
      }
      show(slot)
      if (slot && !verify) {
        pick(slot)
        try {
          localStorage.setItem(recent, String(slot))
          localStorage.setItem('setup-mode','web')
        } catch { /* SQLite remains authoritative for this project. */ }
        if (project && slot !== saved) {
          const ok = await useWorkspace.getState().save({ type: 'webSlot', project: project.id, slot })
          if (!ok) warn('Сайт открыт. Не удалось запомнить профиль проекта.')
        }
      }
      return true
    } catch (e) {
      warn(typeof e === 'string' ? e : 'Не удалось открыть веб-чат. Попробуйте ещё раз.')
      return false
    } finally {
      pending.current = false
      wait(false)
    }
  }

  async function connect(project: string, profile: string) {
    if (login.pending || device || pending.current) return
    setDevice(true)
    try {
      if (!await open(selected, true)) return
      const link = new Channel<string>()
      let live = true
      link.onmessage = value => { if (live) setCode(value) }
      try {
        await login.signIn(project, profile, link)
      } finally {
        live = false
        setCode('')
        await open(0)
      }
    } finally { setDevice(false) }
  }

  useEffect(() => {
    if (!active) return
    let frame = 0
    function resize() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { void invoke('resize_web_chat').catch(() => {}) })
    }
    window.addEventListener('resize', resize)
    return () => { window.removeEventListener('resize', resize); cancelAnimationFrame(frame) }
  }, [active])

  function addSlot(launch = false) {
    const next = count + 1
    if (next > 9) return
    try { localStorage.setItem(slots, String(next)) } catch { /* Session only. */ }
    setCount(next)
    if (launch) void open(next, false, next)
    else pick(next)
  }

  const options = numbers.map(n => <option key={n} value={n}>{label(n)}</option>)
  const picker = (launch: () => void) => <section className="web-profiles" aria-label="Веб-аккаунты">
    <h2><Globe />Чат Codex Web</h2>
    <p>Войдите на сайте OpenAI. Пульт запомнит выбранный веб-профиль для этого проекта. Подключать CLI не нужно.</p>
    <div className="setup-actions">
      <select aria-label="Веб-аккаунт" disabled={opening} value={selected} onChange={e => pick(Number(e.target.value))}>{options}</select>
      <button className="primary" disabled={opening} onClick={launch}>Открыть веб-чат</button>
      {count < 9 && <button className="plain" disabled={opening} onClick={() => addSlot()}><Plus />Добавить веб-профиль</button>}
    </div>
    <small>Web 1 сохраняет прежний вход Пульта. На Mac для Web 2 и следующих нужна macOS 14+.</small>
  </section>

  const panel = active > 0 && <section className="web-panel" aria-label="Чат Codex Web">
    <div>
      {device ? <>
        <button disabled={!login.pending} onClick={() => void login.stop()}>Отменить вход</button>
        <strong>Web {active}</strong>
        <code>{code || 'Ждём код…'}</code>
        <small>Введите код только на auth.openai.com. Подтвердите вход в Codex для этого Mac.</small>
      </> : <>
      <button className="plain" disabled={opening} onClick={() => void open(0)}><ArrowLeft />В Пульт</button>
      <span className="web-project truncate">{project?.name}</span>
      <strong>Codex Web</strong>
      <select aria-label="Активный веб-аккаунт" value={active} disabled={opening}
        onChange={e => {
          if (e.target.value === 'add') addSlot(true)
          else void open(Number(e.target.value))
        }}>{options}{count < 9 && <option value="add">＋ Новый профиль</option>}</select>
      {error ? <small className="warning" role="alert">{error}</small> :
        <small className="web-status">{opening ? 'Открываем…' : 'История в Codex'}</small>}
      </>}
    </div>
  </section>
  return { device, connect, selected, picker, panel, active, opening, open, numbers, error, clear: () => warn('') }
}
