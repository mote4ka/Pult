import { age, clockChanged, expired, localTime, maskAddress } from '../state/daily'
import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Profile } from '../ipc/workspace'
import { QuotaJournal, levels } from './quotaJournal'
import { describe } from '../ipc/workspace'

export interface Model {
  id: string
  label: string
  default: boolean
  efforts: string[]
  preferred: string | null
}
export interface Status {
  missingCli?: boolean
  recovered?: string[]
  warnings?: string[]
  models: Model[]
  identity: string
  plan: string
  version: string
  user: string
  space: string
  reason: string
  login: string | null
  ready: boolean
  windows: { label: string, left: number, reset: number | null }[]
  stale?: boolean
  checkedAt: number
}
export type Accounts = Record<string, Status | undefined>

export function useAccounts(profiles: Profile[] | undefined, masked: boolean) {
  const [journal] = useState(() => new QuotaJournal())
  const [raw, setAccounts] = useState<Accounts>({})
  const [counter, update] = useState(0)
  const [now, setNow] = useState(() => new Date())
  const latest = useRef(raw)
  useEffect(() => { latest.current = raw }, [raw])
  const ids = JSON.stringify(profiles?.filter(p => p.enabled).map(p => p.id) ?? [])
  useEffect(() => {
    let previous = localTime()
    let lastPoll = +previous.date
    function tick() {
      const current = localTime()
      const seconds = Math.floor(+current.date / 1000)
      const resume = clockChanged(previous, current)
      const boundary = Object.values(latest.current).some(a => a && a.windows.some(w =>
        w.reset !== null && w.reset > +previous.date / 1000 && w.reset <= seconds))
      previous = current
      setNow(current.date)
      if (resume || boundary || +current.date - lastPoll >= 15 * 60_000) {
        lastPoll = +current.date
        if (resume) setAccounts(prev => Object.fromEntries(Object.entries(prev).map(([id, a]) =>
          [id, a && { ...a, stale: true }])))
        update(n => n + 1)
      }
    }
    const timer = setInterval(tick, 30_000)
    window.addEventListener('focus', tick)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', tick)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  useEffect(() => {
    if (!isTauri()) return
    let current = true
    const enabled: string[] = JSON.parse(ids)
    journal.retain(enabled)
    const queue = [...enabled]
    // A background quota refresh must not clear the active editor or its account.
    setAccounts(prev => Object.fromEntries(enabled.map(id => [id, prev[id]])))
    async function probe() {
      while (current && queue.length) {
        const profile = queue.shift()!
        try {
          const status = await invoke<Status>('inspect_profile', { profile })
          if (current) {
            journal.observe(profile, status)
            setAccounts(prev => ({ ...prev, [profile]: status }))
          }
        } catch (e) {
          const offline: Status = {
            models: [], identity: '', user: '', space: '', plan: '', version: '', ready: false, windows: [],
            reason: describe(e), checkedAt: 0, login: null,
          }
          if (current) setAccounts(prev => ({ ...prev, [profile]: offline }))
        }
      }
    }
    void probe()
    void probe()
    return () => { current = false }
  }, [ids, counter, journal])
  const accounts: Accounts = {}
  for (const [id, a] of Object.entries(raw)) {
    if (!a) continue
    const projected = masked ? { ...a, user: maskAddress(a.user), space: maskAddress(a.space ?? '') } : a
    accounts[id] = a.stale || expired(a, Math.floor(+now / 1000))
      ? { ...projected, ready: false, windows: [], stale: true, reason: 'Лимиты устарели. Нужна проверка CLI.' }
      : projected
  }
  function accept(id: string, value: Status) {
    journal.observe(id, value)
    setAccounts(prev => ({ ...prev, [id]: value }))
  }
  function refresh(id?: string) {
    if (id) setAccounts(prev => ({ ...prev, [id]: undefined }))
    update(n => n + 1)
  }
  return { now, accounts, journal, update: accept, refresh }
}

export function recipient(a: Status) {
  return [a.user, a.space, a.plan.toUpperCase()].filter(Boolean).join(' · ')
}

function clock(seconds: number) {
  return new Date(seconds * 1000).toLocaleString('ru', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

export function Usage({ status: a, compact = false }: { status?: Status | undefined, compact?: boolean }) {
  if (!a) return <small>Проверяю вход и лимиты…</small>
  return <div className="usage">
    {a.user && <small className="recipient">{recipient(a)}</small>}
    {a.windows.map(w => <div key={w.label} className="quota" title={w.reset ? 'Сброс ' + clock(w.reset) : 'Время сброса неизвестно'}>
      <span>{w.label}</span>
      <meter min={0} max={100} value={w.left} aria-label={'Осталось за период ' + w.label} />
      <strong>{w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)}%</strong>
      {!compact && <small>{w.reset ? 'до ' + clock(w.reset) : 'Без даты сброса'}</small>}
    </div>)}
    {a.ready && !a.windows.length && <small>Остаток неизвестен</small>}
    {a.reason && <small className="warning">{a.reason}</small>}
    {a.login && <details>
      <summary>Как войти</summary>
      <p>Выполните команду в терминале, завершите вход в браузере и обновите список.</p>
      <code>{a.login}</code>
    </details>}
    {!compact && a.checkedAt > 0 && <small className="timestamp" title={clock(a.checkedAt)}>CLI {a.version} · Проверено {age(a.checkedAt, Date.now() / 1000)}</small>}
  </div>
}

export function QuotaSettings({ journal, accounts, profiles }: {
  journal: QuotaJournal, accounts: Accounts, profiles: Profile[],
}) {
  const [, redraw] = useState(0)
  const [open, setOpen] = useState(false)
  const events = profiles.flatMap(p => {
    const identity = accounts[p.id]?.identity
    if (!p.enabled || !identity) return []
    return journal.history(p.id, identity).map(e => ({ ...e, id: p.id, name: p.name }))
  }).sort((a, b) => b.checkedAt - a.checkedAt)
  return <details className="quota-settings" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Журнал лимитов</summary>
    {open && <>
      <fieldset className="flex items-center gap-4 flex-wrap">
        <legend>Записывать в журнал при остатке до</legend>
        {levels.map(level => <label key={level}>
          <input type="checkbox" checked={journal.enabled.has(level)}
            onChange={() => { journal.toggle(level); redraw(n => n + 1) }} /> {level}%
        </label>)}
      </fieldset>
      <small>Здесь сохраняются изменения отдельных периодов. Настроить всплывающие уведомления можно в настройках Пульта.</small>
      {!journal.persistent && <p className="warning">Не удалось сохранить журнал на устройстве.</p>}
      <div className="flex items-center justify-between gap-3">
        <strong>История активных профилей</strong>
        {!!events.length && <button className="plain" onClick={() => {
          journal.clearHistory()
          redraw(n => n + 1)
        }}>Очистить всю историю квот</button>}
      </div>
      {events.length ? <ol>{events.map(e => <li key={e.id + ':' + e.checkedAt}>
        <small>{clock(e.checkedAt)}</small> <b>{e.name}</b> · {e.message}
      </li>)}</ol> : <small>Для проверенных профилей событий пока нет.</small>}
    </>}
  </details>
}
