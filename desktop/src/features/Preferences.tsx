import { useEffect, useRef, useState } from 'react'
import { Bell, X } from 'lucide-react'
import type { Profile } from '../ipc/workspace'
import { daysLeft, until } from '../state/workspace'
import type { Accounts, Status } from './Usage'

const defaults = { masked: false, warning: true, critical: true, recovery: true, subscription: true }
type Settings = typeof defaults
const key = 'daily-settings'

function saved<T extends object>(name: string, fallback: T): T {
  try {
    const value = JSON.parse(localStorage.getItem(name) ?? 'null')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* Restore defaults if a local preference was damaged. */ }
  return fallback
}

export function readSettings(): Settings {
  const values = saved(key, defaults)
  const result = { ...defaults }
  for (const k of Object.keys(defaults) as (keyof Settings)[]) {
    if (typeof values[k] === 'boolean') result[k] = values[k]
  }
  return result
}

export function Preferences({ settings, save, close, tray }: {
  settings: Settings, save: (next: Settings) => void, close: () => void, tray: boolean,
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  function option(id: keyof Settings, label: string) {
    return <label className="check"><input type="checkbox" checked={settings[id]} onChange={e => {
      const next = { ...settings, [id]: e.currentTarget.checked }
      localStorage.setItem(key, JSON.stringify(next))
      save(next)
    }} />{label}</label>
  }
  return <dialog ref={ref} aria-labelledby="prefs-title" onCancel={close} className="preferences">
    <div className="flex items-center justify-between">
      <h2 id="prefs-title">Настройки</h2>
      <button className="icon" aria-label="Закрыть" onClick={close}><X /></button>
    </div>
    {option('masked','Скрывать адреса аккаунтов')}
    <small>Адреса в переписке и заметках остаются видны.</small>
    <fieldset>
      <legend>Уведомления в Пульте</legend>
      {option('warning','Осталось 20% лимита')}
      {option('critical','Осталось 5% лимита')}
      {option('recovery','Лимит снова доступен')}
      {option('subscription','За три дня до даты подписки')}
    </fieldset>
    <small>Уведомления приходят только для включённых профилей. Даты подписок задаются в разделе «Аккаунты».</small>
    {tray && <p>В системном меню Пульта выберите «Скрыть окно», чтобы оставить чаты в фоне. Закрытие окна завершает работу приложения.</p>}
    <div className="actions flex justify-end"><button className="primary" onClick={close}>Готово</button></div>
  </dialog>
}

type Alert = { id: string, text: string, kind: Exclude<keyof Settings,'masked'> }
type Period = { reset: number | null, level: number, depleted: boolean }

// Persist only period markers and the CLI's opaque account identifier, never message text or email.
export function checkReminders(p: Profile, a: Status | undefined, now: Date, options: Settings) {
  const alerts: Alert[] = []
  if (!p.enabled) return alerts
  function notify(kind: Alert['kind'], text: string) {
    if (options[kind]) alerts.push({ id: p.id, kind, text })
  }
  if (p.eventDate && options.subscription) {
    const days = daysLeft(p.eventDate, now)
    const dateKey = 'date-notice:' + p.id
    const event = p.eventKind + '/' + p.eventDate
    if (days >= 0 && days <= 3 && localStorage.getItem(dateKey) !== event) {
      notify('subscription', (p.eventKind === 'end' ? 'Окончание доступа' : 'Продление') + ' · ' + until(p.eventDate, now))
      localStorage.setItem(dateKey, event)
    }
  }
  if (!a?.identity || a.stale || !a.checkedAt) return alerts
  for (const w of a.windows) {
    if (w.reset !== null && w.reset <= +now / 1000) continue
    const periodKey = JSON.stringify(['quota-notice',p.id,a.identity,w.label])
    const previous = saved<Period>(periodKey, {reset: null, level: 0, depleted: false})
    const depleted = w.left === 0
    const restored = previous.depleted && a.ready && w.left > 0
    const newPeriod = w.reset !== previous.reset || (w.reset === null && a.ready && w.left > 20)
    let level = newPeriod ? 0 : previous.level
    if (restored) notify('recovery', w.label + ' · Лимит снова доступен')
    const reached = w.left <= 5 && options.critical ? 2 : w.left <= 20 && options.warning ? 1 : 0
    if (reached > level) {
      const percent = w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)
      notify(reached === 2 ? 'critical' : 'warning', w.label + ' · Осталось ' + percent + '%')
      level = reached
    }
    const next = JSON.stringify({ reset:w.reset, level, depleted: depleted || (previous.depleted && !restored) })
    if (localStorage.getItem(periodKey) !== next) localStorage.setItem(periodKey, next)
  }
  return alerts
}

export function Reminders({ profiles, accounts, settings, now }: {
  profiles: Profile[], accounts: Accounts, settings: Settings, now: Date,
}) {
  const [queue, enqueue] = useState<Alert[]>([])
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const change = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])
  useEffect(() => {
    if (!visible) return
    const current = profiles.flatMap(p => checkReminders(p, accounts[p.id], now, settings))
    if (current.length) enqueue(q => [...q, ...current])
  }, [profiles, accounts, settings, now, visible])
  const item = queue[0]
  const profile = profiles.find(p => p.id === item?.id && p.enabled)
  function dismiss() { enqueue(q => q.slice(1)) }
  useEffect(() => {
    if (!item || !visible) return
    if (!profile || !settings[item.kind]) { dismiss(); return }
    const timer = setTimeout(dismiss, 8500)
    return () => clearTimeout(timer)
  }, [item, profile?.id, settings, visible])
  if (!item || !profile || !settings[item.kind]) return null
  return <div className="reminder" role="status">
    <Bell />
    <div className="min-w-0"><strong className="block truncate">{profile.name}</strong><small>{item.text}</small></div>
    <button className="icon ml-auto" aria-label="Скрыть уведомление" onClick={dismiss}><X /></button>
  </div>
}
