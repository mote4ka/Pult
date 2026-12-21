import { languages, quotaText, setLanguage, tr, useLanguage } from '../i18n'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Backups } from './Backups'
import { UpdatePanel, type Updates } from './Updates'
import { ArrowDownToLine, Bell, Database, Palette, Settings2, X } from 'lucide-react'
import type { Themes } from '../state/themes'
import './preferences.css'
import type { Profile } from '../ipc/workspace'
import { daysLeft, until } from '../state/workspace'
import type { Accounts, Status } from './Usage'
import { QuotaJournal } from './quotaJournal'

const Customization = lazy(() => import('./Customization').then(module => ({ default: module.Customization })))

const defaults = { autoCheck: true, masked: false, warning: true, critical: true, exhausted: true, recovery: true, subscription: true }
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

const sections = [
  { title: "General", icon: Settings2 },
  { title: "Customization", icon: Palette },
  { title: "Notifications", icon: Bell },
  { title: "Updates", icon: ArrowDownToLine },
  { title: "Backups", icon: Database },
] as const
type Section = typeof sections[number]['title']

export function Preferences({ settings, save, close, tray, drafts, themes, updates, signingIn }: {
  updates: Updates, signingIn: boolean,
  themes: Themes,
  settings: Settings, save: (next: Settings) => void, close: () => void, tray: boolean, drafts: boolean,
}) {
  const { selection, system } = useLanguage()
  const [section, setSection] = useState<Section>("General")
  const [working, setPending] = useState(false)
  const pending = working || !!updates.progress
  const [editing, setEditing] = useState(false)
  const nav = useRef<HTMLElement>(null)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    const opener = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [])
  function option(id: keyof Settings, label: string) {
    return <label className="check"><input type="checkbox" disabled={pending} checked={settings[id]} onChange={e => {
      const next = { ...settings, [id]: e.currentTarget.checked }
      localStorage.setItem(key, JSON.stringify(next))
      save(next)
    }} />{label}</label>
  }
  return <dialog ref={ref} aria-labelledby="prefs-title" onCancel={e => {
    e.preventDefault()
    if (pending) return
    if (editing) { setEditing(false); themes.setPreview(null) }
    else close()
  }} className="preferences">
    <div className="prefs-layout">
      <nav aria-label={tr("Settings sections")} ref={nav} onKeyDown={e => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
        const buttons = Array.from(nav.current!.querySelectorAll('button'))
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const dest = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 :
          (index + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
        e.preventDefault()
        buttons[dest]?.focus()
      }}>
        <h2 id="prefs-title">{tr("Settings")}</h2>
        {sections.map(({ title, icon: Icon }) =>
          <button key={title} className="plain" aria-current={section === title ? 'page' : undefined}
            disabled={pending || editing} onClick={() => setSection(title)}><Icon />{tr(title)}{title === "Updates" && updates.available && <span className="update-dot" aria-hidden="true" title={tr("Update available")} />}</button>)}
      </nav>
      <div className="prefs-content">
        <div className="prefs-heading">
          <h3>{tr(section)}</h3>
          <button className="icon" aria-label={tr("Close")} disabled={pending} onClick={() => {
            themes.setPreview(null)
            close()
          }}><X /></button>
        </div>
        <div className="prefs-scroll" key={section}>
          {section === "General" && <>
            <label className="prefs-language">
              <span>{tr('Language')}</span>
              <select value={selection} onChange={event => setLanguage(event.currentTarget.value)}>
                <option value="system">{tr('System default')} · {languages[system]}</option>
                {Object.entries(languages).map(([id, name]) => <option lang={id} key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <h4>{tr("Privacy")}</h4>
            {option('masked',tr("Hide account email addresses"))}
            <small>{tr("Email addresses in chats and notes stay visible.")}</small>
            <h4>{tr("Keyboard shortcuts")}</h4>
            <dl className="prefs-keys">
              {[[tr("Open chat"), '1'], [tr("Open accounts"), '2'], [tr("Search"), 'K'], [tr("New chat"), 'N'],
                [tr("Settings"), ','], [tr("Close menu or stop reply"), 'Esc']].map(([label, code]) =>
                <div key={code}><dt>{label}</dt><dd>{code !== 'Esc' && <kbd>{/mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'}</kbd>}<kbd>{code}</kbd></dd></div>)}
            </dl>
            {tray && <p>{tr("Choose “Hide window” in the tray menu to keep Pult running in the background. Closing the window quits the app.")}</p>}
          </>}
          {section === "Customization" && <Suspense fallback={<p role="status">{tr("Loading themes…")}</p>}><Customization themes={themes} editing={editing} edit={setEditing}
            pending={pending} setPending={setPending} /></Suspense>}
          {section === "Notifications" && <>
            <h4>{tr("Account limits")}</h4>
            {option('warning',tr("20% remaining"))}
            {option('critical',tr("5% remaining"))}
            {option('exhausted',tr("Quota exhausted (0%)"))}
            {option('recovery',tr("Quota available again"))}
            <h4>{tr("Subscription")}</h4>
            {option('subscription',tr("Three days before the subscription date"))}
            <p>{tr("Pult shows in-app notifications for enabled profiles only. Set subscription dates under Accounts.")}</p>
          </>}
          {section === "Updates" && <>
            <UpdatePanel updates={updates} drafts={drafts} signingIn={signingIn} />
            {option('autoCheck', tr("Automatically check for updates"))}
            <p>{tr("Pult checks GitHub at startup and every 6 hours. Download and installation start only when you click Install.")}</p>
          </>}
          {section === "Backups" && <Backups drafts={drafts} pending={pending} setPending={setPending} />}
        </div>
        {!editing && <div className="prefs-footer"><button className="primary" disabled={pending} onClick={close}>{tr("Done")}</button></div>}
      </div>
    </div>
  </dialog>
}

type Alert = { id: string, identity?: string, text: string, kind: Exclude<keyof Settings,'masked' | 'autoCheck'> }

// Persist only period markers and the CLI's opaque account identifier, never message text or email.
export function checkReminders(p: Profile, a: Status | undefined, now: Date, options: Settings, journal: QuotaJournal) {
  const alerts: Alert[] = []
  if (!p.enabled) return alerts
  if (p.eventDate && options.subscription) {
    const days = daysLeft(p.eventDate, now)
    const dateKey = 'date-notice:' + p.id
    const event = p.eventKind + '/' + p.eventDate
    if (days >= 0 && days <= 3 && localStorage.getItem(dateKey) !== event) {
      const text = (p.eventKind === 'end' ? tr("Access ends") : tr("Renews")) + ' · ' + until(p.eventDate, now)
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
    <div className="min-w-0"><strong className="block truncate">{profile.name}</strong><small>{item.kind === 'subscription' ? item.text : quotaText(item.text)}</small></div>
    <button className="icon ml-auto" aria-label={tr("Dismiss notification")} onClick={dismiss}><X /></button>
  </div> : null
  return { journal, reminder }
}
