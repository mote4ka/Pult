import { HelperPicker } from './HelperPicker'
import { SkillSettings } from './Skills'
import { PersonalMemory } from './PersonalMemory'
import { useWorkspace } from '../state/workspace'
import { NightPreferences } from './NightMode'
import { saveSubagentLimit, subagentLimits, useSubagentLimit } from '../state/subagentLimit'
import { setCapacity, useAgents } from '../state/agents'
import { languages, quotaText, setLanguage, tr, useLanguage } from '../i18n'
import { lazy, Suspense, useEffect, useMemo, useSyncExternalStore, useRef, useState } from 'react'
import { TabSettings, type useTabStyle } from './TabSettings'
import { PermissionsPanel } from './AgentPermissions'
import { Backups } from './Backups'
import { CompletionSound } from './CompletionSound'
import { Telegram } from './Telegram'
import type { DraftBook } from '../state/drafts'
import { useStreams } from '../state/streams'
import { UpdatePanel, type Updates } from './Updates'
import { ArrowDownToLine, Bell, Bot, Brain, Database, Palette, PanelsTopLeft, Send, Settings2, ShieldCheck, WandSparkles, X } from 'lucide-react'
import type { Themes } from '../state/themes'
import './preferences.css'
import type { Profile } from '../ipc/workspace'
import { daysLeft, until } from '../state/workspace'
import type { Accounts, Status } from './Usage'
import { estimates, fresh } from './forecast'
import { QuotaJournal } from './quotaJournal'

const Customization = lazy(() => import('./Customization').then(module => ({ default: module.Customization })))

const defaults = { backgroundAgents: false, forecast: true, classicPicker: false, autoCheck: true, masked: false, warning: true, critical: true, exhausted: true, recovery: true, subscription: true }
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
  { title: "Chat tabs", icon: PanelsTopLeft },
  { title: "Assistant", icon: Bot },
  { title: "Personal memory", icon: Brain },
  { title: "Skills", icon: WandSparkles },
  { title: "Agent permissions", icon: ShieldCheck },
  { title: "Notifications", icon: Bell },
  { title: "Telegram", icon: Send },
  { title: "Updates", icon: ArrowDownToLine },
  { title: "Backups", icon: Database },
] as const
type Section = typeof sections[number]['title']

function DraftSettings({ book, pending }: { book: DraftBook, pending: boolean }) {
  const running = useStreams(s => Object.values(s.jobs).some(Boolean))
  const [confirm, ask] = useState(false)
  const count = book.drafts.length + book.queues.count
  return <>
    <label className="check"><input type="checkbox" checked={book.enabled} disabled={pending || running || book.loadingFailed}
      onChange={event => { ask(false); book.configure(event.currentTarget.checked) }} />
      {tr('Save text drafts on this device')}</label>
    <small>{tr('Project and local Codex drafts are saved without encryption. Files and shared context are excluded. Turning this off removes saved drafts and keeps open drafts in memory.')}</small>
    <small>{tr('Text queues follow draft settings. Clearing drafts also clears queued messages.')}</small>
    {book.error && <p role="alert" className="warning">{tr('Draft storage failed. Keep Pult open and check Settings.')}</p>}
    {(count > 0 || book.error) && <div className="flex items-center gap-2 flex-wrap">
      {confirm ? <>
        <span>{book.queues.count ? tr('Delete drafts and queued messages in all chats?') : tr('Delete all draft text and unsent files from every chat?')}</span>
        <button className="plain" disabled={pending} onClick={() => ask(false)}>{tr('Cancel')}</button>
        <button disabled={pending || running} onClick={() => { book.clear(); ask(false) }}>{tr('Delete drafts')}</button>
      </> : <button className="plain" disabled={pending || running} onClick={() => ask(true)}>{tr('Clear drafts ({0})', count)}</button>}
    </div>}
  </>
}

export function Preferences({ accounts, profiles, currentProfile, initialSection, tabStyle, settings, save, close, tray, book, themes, updates, signingIn, manageDrafts }: {
  accounts: Accounts, profiles: Profile[], currentProfile: string,
  manageDrafts: () => void,
  tabStyle: ReturnType<typeof useTabStyle>,
  initialSection: Section, updates: Updates, signingIn: boolean,
  themes: Themes,
  settings: Settings, save: (next: Settings) => void, close: () => void, tray: boolean, book: DraftBook,
}) {
  const { selection, system } = useLanguage()
  const suggestions = useWorkspace(s => s.data?.pendingMemories ?? 0)
  const [section, setSection] = useState<Section>(initialSection)
  const [policyDirty, setPolicyDirty] = useState(false)
  const [working, setPending] = useState(false)
  const pending = working || !!updates.progress
  const draftLink = (book.hasContent || book.error) && <button className="plain draft-link"
    disabled={pending} aria-label={tr('Manage drafts')} onClick={manageDrafts}>{tr('Manage drafts')}<span>{book.drafts.length}</span></button>
  const [editing, setEditing] = useState(false)
  const nav = useRef<HTMLElement>(null)
  const maxChildren = useSubagentLimit()
  const capacity = useAgents(s => s.capacity)
  const [notices, setNotices] = useState(() => localStorage.getItem('pult.agent.notices') === 'true')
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
    if (pending || policyDirty) return
    if (editing) setEditing(false)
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
            disabled={pending || editing || policyDirty} onClick={() => setSection(title)}><Icon />{tr(title)}
              {title === "Personal memory" && suggestions > 0 && <span className="memory-count" aria-hidden="true">{suggestions}</span>}
              {title === "Updates" && updates.available && <span className="update-dot" aria-hidden="true" title={tr("Update available")} />}</button>)}
      </nav>
      <div className="prefs-content">
        <div className="prefs-heading">
          <h3>{tr(section)}</h3>
          <button className="icon" aria-label={tr("Close")} disabled={pending || policyDirty} onClick={close}><X /></button>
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
            <h4>{tr('Background agents')}</h4>
            {option('backgroundAgents', tr('Continue project tasks after closing Pult'))}
            <small>{tr('New project requests use separate processes. Pult reconnects when you reopen it. Permission requests expire after three minutes. Reducing the limit does not stop running tasks.')}</small>
            <label className="prefs-language">{tr('Parallel tasks')}
              <select value={capacity} onChange={e => void setCapacity(Number(e.currentTarget.value))}>
                {[1,2,3,4].map(n => <option key={n}>{n}</option>)}
              </select>
            </label>
            <label className="check"><input type="checkbox" checked={notices} onChange={e => {
              localStorage.setItem('pult.agent.notices', String(e.currentTarget.checked))
              setNotices(e.currentTarget.checked)
            }} />{tr('Notify me when a background agent finishes')}</label>
            <label className="prefs-language">{tr('Maximum concurrent subagents')}
              <select value={maxChildren} onChange={e => saveSubagentLimit(Number(e.currentTarget.value))}>
                {subagentLimits.map(n => <option key={n}>{n}</option>)}
              </select>
            </label>
            <small>{tr('Per Codex task. Changes apply to the next request.')}</small>
            <NightPreferences />
            <h4>{tr("Model and reasoning effort")}</h4>
            {option('classicPicker', tr('Use the classic model selector'))}
            <small>{tr('Turn this off to adjust reasoning with the Codex slider.')}</small>
            <h4>{tr("Privacy")}</h4>
            {option('masked',tr("Hide account email addresses"))}
            <small>{tr("Email addresses in chats and notes stay visible.")}</small>
            <DraftSettings book={book} pending={pending} />
            {draftLink}
            <h4>{tr("Keyboard shortcuts")}</h4>
            <dl className="prefs-keys">
              {[[tr("Open chat"), '1'], [tr("Open accounts"), '2'],
                ...(/mac/i.test(navigator.platform) ? [
                  [tr('Web workspace'), '3'], ['Ollama', '4'], [tr('Drafts'), '⇧D'],
                  [tr('Project note'), '⇧J'], [tr('Toggle sidebar'), '⌥S'],
                ] : []),
                [tr("Search"), 'K'], [tr("New chat"), 'N'],
                [tr('Next tab'), 'Tab'], [tr('Previous tab'), 'Shift + Tab'], [tr('Close tab'), 'W'], [tr('Reopen closed tab'), 'Shift + T'],
                [tr("Settings"), ','], [tr("Close menu or stop reply"), 'Esc']].map(([label, code]) =>
                <div key={code}><dt>{label}</dt><dd>{code !== 'Esc' && <kbd>{/mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'}</kbd>}<kbd>{code}</kbd></dd></div>)}
            </dl>
            {tray && <p>{tr("Use “Hide window” in the tray menu to keep live controls. Closing Pult leaves only background project tasks running.")}</p>}
          </>}
          {section === "Chat tabs" && <TabSettings value={tabStyle} pending={pending} />}
          {section === "Assistant" && <HelperPicker models={accounts[currentProfile]?.models ?? []} />}
          {section === "Personal memory" && <PersonalMemory dirty={setPolicyDirty} pending={pending} working={setPending} />}
          {section === "Skills" && <SkillSettings profiles={profiles} initial={currentProfile} pending={pending} working={setPending} />}
          {section === "Agent permissions" && <PermissionsPanel dirty={setPolicyDirty} pending={pending} working={setPending} />}
          {section === "Customization" && <Suspense fallback={<p role="status">{tr("Loading themes…")}</p>}><Customization themes={themes} editing={editing} edit={setEditing}
            pending={pending} setPending={setPending} /></Suspense>}
          {section === "Telegram" && <Telegram />}
          {section === "Notifications" && <>
            <CompletionSound />
            <h4>{tr("Account limits")}</h4>
            {option('forecast', tr('Quota may run out within an hour'))}
            {option('warning',tr("20% remaining"))}
            {option('critical',tr("5% remaining"))}
            {option('exhausted',tr("Quota exhausted (0%)"))}
            {option('recovery',tr("Quota available again"))}
            <h4>{tr("Subscription")}</h4>
            {option('subscription',tr("Three days before the subscription date"))}
            <p>{tr("Pult shows in-app notifications for enabled profiles only. Set subscription dates under Accounts.")}</p>
          </>}
          {section === "Updates" && <>
            <UpdatePanel updates={updates} drafts={book.unsaved} signingIn={signingIn} canRestart={() => book.canRestart()} />
            {book.hasContent && !book.unsaved && <small>{tr('Saved text drafts will be available after the update.')}</small>}
            {draftLink}
            {option('autoCheck', tr("Automatically check for updates"))}
            <p>{tr("Pult checks GitHub at startup and every 6 hours. Download and installation start only when you click Install.")}</p>
          </>}
          {section === "Backups" && <>
            <Backups drafts={book.error || book.hasContent || !!book.queues.count || !!document.querySelector('.compose .attachment')}
              pending={pending} setPending={setPending} />
            {draftLink}
          </>}
        </div>
        {!editing && !policyDirty && <div className="prefs-footer"><button className="primary" disabled={pending} onClick={close}>{tr("Done")}</button></div>}
      </div>
    </div>
  </dialog>
}

type Alert = { id: string, identity?: string, text: string, kind: Exclude<keyof Settings,'masked' | 'autoCheck' | 'classicPicker' | 'backgroundAgents'> }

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
    for (const event of journal.observe(p.id, { ...a, windows }, {
      ...options, forecast: options.forecast && fresh(a, +now / 1000),
    })) {
      alerts.push({ ...event, id: p.id, identity: a.identity })
    }
  }
  return alerts
}

export function useReminders(profiles: Profile[] | undefined, accounts: Accounts, settings: Settings, now: Date, defer: boolean) {
  const [journal] = useState(() => new QuotaJournal())
  const revision = useSyncExternalStore(journal.subscribe, journal.snapshot)
  const forecasts = useMemo(() => estimates(journal, accounts, Math.floor(+now / 1000)), [journal, revision, accounts, now])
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
  return { journal, reminder, forecasts }
}
