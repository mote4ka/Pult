import { useEffect, useRef, useState } from 'react'
import { Backups } from './Backups'
import { Bell, X } from 'lucide-react'
import type { Profile } from '../ipc/workspace'
import { daysLeft, until } from '../state/workspace'
import type { Accounts, Status } from './Usage'
import { QuotaJournal } from './quotaJournal'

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

export function Preferences({ settings, save, close, tray, drafts }: {
  settings: Settings, save: (next: Settings) => void, close: () => void, tray: boolean, drafts: boolean,
}) {
  const [pending, setPending] = useState(false)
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
  return <dialog ref={ref} aria-labelledby="prefs-title" onCancel={e => pending ? e.preventDefault() : close()} className="preferences">
    <div className="flex items-center justify-between">
      <h2 id="prefs-title">Настройки</h2>
      <button className="icon" aria-label="Закрыть" disabled={pending} onClick={close}><X /></button>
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
    <Backups drafts={drafts} pending={pending} setPending={setPending} />
    <details className="shortcuts">
      <summary>Горячие клавиши</summary>
      <p>Ctrl на Windows и Linux, ⌘ на macOS</p>
      <p>1 / 2 — чат и аккаунты · K — поиск · N — новый чат · запятая — настройки</p>
      <p>В меню используйте стрелки и Enter. Esc закрывает меню, а в поле сообщения останавливает ответ в текущем чате.</p>
    </details>
    {tray && <p>В системном меню Пульта выберите «Скрыть окно», чтобы оставить чаты в фоне. Закрытие окна завершает работу приложения.</p>}
    <div className="actions flex justify-end"><button className="primary" disabled={pending} onClick={close}>Готово</button></div>
  </dialog>
}

type Alert = { id: string, identity?: string, text: string, kind: Exclude<keyof Settings,'masked'> }

// Persist only period markers and the CLI's opaque account identifier, never message text or email.
export function checkReminders(p: Profile, a: Status | undefined, now: Date, options: Settings, journal: QuotaJournal) {
  const alerts: Alert[] = []
  if (!p.enabled) return alerts
  if (p.eventDate && options.subscription) {
    const days = daysLeft(p.eventDate, now)
    const dateKey = 'date-notice:' + p.id
    const event = p.eventKind + '/' + p.eventDate
    if (days >= 0 && days <= 3 && localStorage.getItem(dateKey) !== event) {
      const text = (p.eventKind === 'end' ? 'Окончание доступа' : 'Продление') + ' · ' + until(p.eventDate, now)
      alerts.push({ id: p.id, kind: 'subscription', text })
      localStorage.setItem(dateKey, event)
    }
  }
  if (a && !a.stale) {
    const windows = a.windows.filter(w => w.reset === null || w.reset > +now / 1000)
    for (const event of journal.observe(p.id, { ...a, windows }, options)) {
      alerts.push({ ...event, id: p.id, identity: a.identity })
    }
  }
  return alerts
}

export function useReminders(profiles: Profile[] | undefined, accounts: Accounts, settings: Settings, now: Date, defer: boolean) {
  const [journal] = useState(() => new QuotaJournal())
  const [queue, enqueue] = useState<Alert[]>([])
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const change = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])
  useEffect(() => {
    if (!profiles) return
    journal.retain(profiles.map(p => p.id))
    const current = profiles.flatMap(p => checkReminders(p, accounts[p.id], now, settings, journal))
    if (current.length) enqueue(q => [...q, ...current])
  }, [profiles, accounts, settings, now, journal])
  const item = queue[0]
  const profile = profiles?.find(p => p.id === item?.id && p.enabled &&
    (!item.identity || item.identity === accounts[p.id]?.identity))
  function dismiss() { enqueue(q => q.slice(1)) }
  useEffect(() => {
    if (!item || !visible || defer) return
    if (!profile || !settings[item.kind]) { dismiss(); return }
    const timer = setTimeout(dismiss, 8500)
    return () => clearTimeout(timer)
  }, [item, profile?.id, settings, visible, defer])
  const reminder = !defer && item && profile && settings[item.kind] ? <div className="reminder" role="status">
    <Bell />
    <div className="min-w-0"><strong className="block truncate">{profile.name}</strong><small>{item.text}</small></div>
    <button className="icon ml-auto" aria-label="Скрыть уведомление" onClick={dismiss}><X /></button>
  </div> : null
  return { journal, reminder }
}
