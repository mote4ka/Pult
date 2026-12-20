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

const defaults = { autoCheck: true, masked: false, warning: true, critical: true, recovery: true, subscription: true }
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
  { title: 'Общие', icon: Settings2 },
  { title: 'Кастомизация', icon: Palette },
  { title: 'Уведомления', icon: Bell },
  { title: 'Обновления', icon: ArrowDownToLine },
  { title: 'Резервные копии', icon: Database },
] as const
type Section = typeof sections[number]['title']

export function Preferences({ settings, save, close, tray, drafts, themes, updates, signingIn }: {
  updates: Updates, signingIn: boolean,
  themes: Themes,
  settings: Settings, save: (next: Settings) => void, close: () => void, tray: boolean, drafts: boolean,
}) {
  const [section, setSection] = useState<Section>('Общие')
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
      <nav aria-label="Разделы настроек" ref={nav} onKeyDown={e => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
        const buttons = Array.from(nav.current!.querySelectorAll('button'))
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const dest = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 :
          (index + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
        e.preventDefault()
        buttons[dest]?.focus()
      }}>
        <h2 id="prefs-title">Настройки</h2>
        {sections.map(({ title, icon: Icon }) =>
          <button key={title} className="plain" aria-current={section === title ? 'page' : undefined}
            disabled={pending || editing} onClick={() => setSection(title)}><Icon />{title}{title === 'Обновления' && updates.available && <span className="update-dot" aria-hidden="true" title="Доступно обновление" />}</button>)}
      </nav>
      <div className="prefs-content">
        <div className="prefs-heading">
          <h3>{section}</h3>
          <button className="icon" aria-label="Закрыть" disabled={pending} onClick={() => {
            themes.setPreview(null)
            close()
          }}><X /></button>
        </div>
        <div className="prefs-scroll" key={section}>
          {section === 'Общие' && <>
            <h4>Приватность</h4>
            {option('masked','Скрывать адреса аккаунтов')}
            <small>Адреса в переписке и заметках остаются видны.</small>
            <h4>Горячие клавиши</h4>
            <dl className="prefs-keys">
              {[['Открыть чат', '1'], ['Открыть аккаунты', '2'], ['Поиск', 'K'], ['Новый чат', 'N'],
                ['Настройки', ','], ['Закрыть меню или остановить ответ', 'Esc']].map(([label, code]) =>
                <div key={code}><dt>{label}</dt><dd>{code !== 'Esc' && <kbd>{/mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'}</kbd>}<kbd>{code}</kbd></dd></div>)}
            </dl>
            {tray && <p>Выберите «Скрыть окно» в системном меню, чтобы оставить Pult в фоне. Закрытие окна завершает работу приложения.</p>}
          </>}
          {section === 'Кастомизация' && <Suspense fallback={<p role="status">Загрузка тем…</p>}><Customization themes={themes} editing={editing} edit={setEditing}
            pending={pending} setPending={setPending} /></Suspense>}
          {section === 'Уведомления' && <>
            <h4>Лимиты аккаунтов</h4>
            {option('warning','Осталось 20% лимита')}
            {option('critical','Осталось 5% лимита')}
            {option('recovery','Лимит снова доступен')}
            <h4>Подписка</h4>
            {option('subscription','За три дня до даты подписки')}
            <p>Pult показывает уведомления в окне приложения только для включённых профилей. Даты подписок задаются в разделе «Аккаунты».</p>
          </>}
          {section === 'Обновления' && <>
            <UpdatePanel updates={updates} drafts={drafts} signingIn={signingIn} />
            {option('autoCheck', 'Проверять обновления автоматически')}
            <p>При запуске и каждые 6 часов Pult проверяет последний выпуск на GitHub. Загрузка и установка начнутся только после нажатия «Установить».</p>
          </>}
          {section === 'Резервные копии' && <Backups drafts={drafts} pending={pending} setPending={setPending} />}
        </div>
        {!editing && <div className="prefs-footer"><button className="primary" disabled={pending} onClick={close}>Готово</button></div>}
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
