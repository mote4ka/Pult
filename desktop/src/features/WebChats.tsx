import { useEffect, useRef, useState } from 'react'
import type { useLogin } from './Setup'
import { invoke, Channel } from '@tauri-apps/api/core'
import { ArrowLeft, Globe, Plus } from 'lucide-react'

const slots = 'codex-web-slots'
const recent = 'codex-web-recent'
const label = (n: number) => 'Web ' + n

// Only integers are remembered locally. The site owns authentication and history.
export function useWebChats(login: ReturnType<typeof useLogin>) {
  const [count, setCount] = useState(() => {
    const n = Number(localStorage.getItem(slots))
    return Number.isInteger(n) && n >= 3 && n <= 9 ? n : 3
  })
  const [selected, pick] = useState(() => {
    const n = Number(localStorage.getItem(recent))
    return Number.isInteger(n) && n >= 1 && n <= count ? n : 1
  })
  const [active, show] = useState(0)
  const [opening, wait] = useState(false)
  const [error, warn] = useState('')
  const [device, setDevice] = useState(false)
  const [code, setCode] = useState('')
  const pending = useRef(false)
  const numbers = Array.from({ length: count }, (_, i) => i + 1)

  async function open(slot: number, verify = false) {
    if (pending.current || !Number.isInteger(slot) || slot < 0 || slot > count) return false
    pending.current = true
    wait(true)
    warn('')
    try {
      await invoke('web_chat', verify ? { slot, device: true } : { slot })
      show(slot)
      if (slot) {
        pick(slot)
        try { localStorage.setItem(recent, String(slot)) } catch { /* Keep the current session. */ }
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

  const options = numbers.map(n => <option key={n} value={n}>{label(n)}</option>)
  const picker = <section className="web-profiles" aria-label="Веб-аккаунты">
    <h2><Globe />Чат Codex Web</h2>
    <p>Выберите отдельный вход для каждого аккаунта. Авторизуйтесь на сайте один раз для каждого профиля. CLI не нужен.</p>
    <div className="setup-actions">
      <select aria-label="Веб-аккаунт" disabled={opening} value={selected} onChange={e => pick(Number(e.target.value))}>{options}</select>
      <button className="primary" disabled={opening} onClick={() => void open(selected)}>Открыть веб-чат</button>
      {count < 9 && <button className="plain" disabled={opening} onClick={() => {
        localStorage.setItem(slots, String(count + 1))
        setCount(count + 1)
        pick(count + 1)
      }}><Plus />Добавить веб-профиль</button>}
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
      <strong>Codex Web</strong>
      <select aria-label="Активный веб-аккаунт" value={active} disabled={opening}
        onChange={e => void open(Number(e.target.value))}>{options}</select>
      {error ? <small className="warning" role="alert">{error}</small> :
        <small>{opening ? 'Переключение…' : 'Проверьте аккаунт на сайте. Переключение перезагрузит страницу.'}</small>}
      </>}
    </div>
  </section>
  return { device, connect, selected, picker, panel, active, opening, open, numbers, error, clear: () => warn('') }
}
