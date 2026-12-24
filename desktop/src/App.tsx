import { Schedules } from './features/Schedules'
import { Columns2, FolderGit2, Globe, X as ClosePeer } from 'lucide-react'
import { Workbench } from './features/Workbench'
import { locale, tr, useLanguage } from './i18n'
import { useEffect, useMemo, useState } from 'react'
import { QueueRunner } from './features/QueueRunner'
import { DraftBook } from './state/drafts'
import { draftTargets, type DraftTarget } from './state/draftAccess'
import { DraftsDialog } from './features/Drafts'
import { ContextMenus, useMenu } from './features/ContextMenu'
import { useWorkspaceMenus } from './features/WorkspaceMenus'
import { Download, Search, Settings2, Users, Power, CalendarDays, CircleHelp, ChevronRight, ClipboardList, FileText, FolderSync, LockKeyhole, MessageSquare, PanelLeftOpen, Pencil, Pin, PinOff, Plus, RefreshCw, ShieldCheck, SquarePen, SquareTerminal } from 'lucide-react'
import { Startup } from './features/ReleaseNotes'
import { PendingUpdate, localUpdates, useUpdates } from './features/Updates'
import { Wallpaper } from './features/Wallpaper'
import { Snowfall } from './features/Snowfall'
import { AgentQueue } from './features/AgentQueue'
import { useAgents } from './state/agents'
import { ThemeWelcome } from './features/ThemeWelcome'
import { ClassicPicker } from './features/ModelPicker'
import { foreground, needsThemeChoice, useThemes } from './state/themes'
import { Sidebar, titleOf } from './features/Sidebar'
import { LocalChat, useLocalChats } from './features/LocalChats'
import mark from '../mark.svg'
import { Repository } from './features/Repository'
import { SidebarResize } from './features/SidebarResize'
import { Chat } from './features/Chat'
import { Setup, useCliInstall, useLogin } from './features/Setup'
import { UsageReport } from './features/UsageReport'
import { SubscriptionCalendar } from './features/SubscriptionCalendar'
import { QuotaForecast, QuotaHistory, Usage, useAccounts } from './features/Usage'
import { AccountSuggestion, ModelComparison } from './features/AccountTools'
import type { Status } from './features/Usage'
import type { Profile, Project } from './ipc/workspace'
import { available, canUse, until, useWorkspace } from './state/workspace'
import { maskProfile, useTray } from './state/daily'
import { Preferences, readSettings, useReminders } from './features/Preferences'
import { useStreams } from './state/streams'
import { hasDraft } from './state/attachments'
import { emptyChat, useRouting } from './state/routing'
import { Avatar, Dialogs } from './features/Dialogs'
import type { Dialog } from './features/Dialogs'

const dateLabel = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString(locale, {
  day: 'numeric', month: 'short', year: 'numeric',
})
const eventLabel = (p: Profile) => p.eventKind === 'end' ? tr("Expires") : tr("Renews")

function Account({ p, project, open, now, status, remember, connect, signingIn }: {
  signingIn: boolean
  connect: () => void
  p: Profile, project: Project, open: (model: Dialog) => void, now: Date, status: Status | undefined, remember: () => void,
}) {
  const { save, busy } = useWorkspace()
  const menu = useMenu()
  const proxy = useWorkspace(s => s.data?.proxies?.[p.id])
  const pin = project.pinned === p.id
  const allowed = canUse(project, p.id)
  const pinLabel = pin ? tr("Unpin") : tr("Pin")
  return <div className="account grid-row" onContextMenu={e => menu(e, tr("Account actions"), [
    { text: tr("Rename"), icon: Pencil, run: () => open({ kind: 'renameProfile', profile: p }) },
    { text: tr("Profile proxy"), icon: Globe, disabled: busy || signingIn, run: () => open({ kind: 'proxy', profile: p }) },
    { text: tr("Subscription date"), icon: CalendarDays, run: () => open({ kind: 'subscription', profile: p }) },
    { text: pinLabel, icon: pin ? PinOff : Pin, disabled: busy || !allowed || (!pin && (!p.enabled || !status?.ready)),
      run: () => pin ? save({ type: 'pin', project: project.id, profile: null }) : remember() },
    { text: p.enabled ? tr("Disable in pool") : tr("Enable in pool"), icon: Power, separate: true, disabled: busy || signingIn,
      run: () => p.enabled ? open({ kind: 'pool', profile: p }) : save({ type: 'pool', profile: p.id, enabled: true }) },
  ])}>
    <div className="identity flex items-center gap-3 min-w-0">
      <Avatar />
      <div className="min-w-0 flex-1"><strong className="block">{p.name}</strong>
        <small className="block">Codex CLI{p.id.startsWith('legacy:') && tr(" · Stage 0")}</small>
        <button className="plain proxy-link" aria-label={tr("Proxy for {0}", p.name)}
          title={tr("Profile proxy")} data-enabled={!!proxy?.enabled} disabled={busy || signingIn}
          onClick={() => open({kind:'proxy',profile:p})}><Globe />
          {proxy?.enabled ? proxy.endpoint.split('://')[0]?.toUpperCase() : tr("Proxy")}
        </button>
      </div>
      <button className="icon edit" title={tr("Rename")} aria-label={tr("Rename ") + p.name}
        onClick={() => open({ kind: 'renameProfile', profile: p })}><Pencil /></button>
    </div>
    <div className="limits">{!p.enabled ? <small>{tr("Disabled")}</small> :
      signingIn || status?.missingCli || status?.login ?
        <button className="setup-link" onClick={connect}>{signingIn ? tr("Continue sign-in") : status?.missingCli ? tr("Install Codex CLI") : tr("Sign in with ChatGPT")}</button>
        : <Usage status={status} now={now.getTime() / 1000} />}</div>
    <button className="plain cell date" aria-label={tr("Subscription ") + p.name} onClick={() => open({ kind: 'subscription', profile: p })}>
      {p.eventDate ? <span><span className="block">{eventLabel(p)} · {until(p.eventDate, now).toLowerCase()}</span>
        <small>{dateLabel(p.eventDate)}</small></span> : <><CalendarDays />{tr("Add date")}</>}
    </button>
    <div>
      {!allowed ? <button className="plain cell" onClick={() => open({ kind: 'access' })}><LockKeyhole />{tr("No access")}</button> :
        pin || p.enabled ? <button className={`plain cell ${pin ? 'pinned' : ''}`}
          aria-label={pinLabel + ' ' + p.name} aria-pressed={pin}
          disabled={busy || (!pin && !status?.ready)} onClick={() => pin ? void save({ type: 'pin', project: project.id, profile: null }) : remember()}>
          {pin ? <Pin /> : <PinOff />}
          <span>{pin ? (p.enabled ? tr("Pinned") : tr("Paused")) : tr("Pin")}</span>
        </button> : <small>{tr("Outside pool")}</small>}
    </div>
    <div className="flex justify-center">
      <button className="toggle" role="switch" aria-label={p.name + tr(" in pool")} aria-checked={p.enabled} disabled={busy || signingIn}
        onClick={() => p.enabled ? open({ kind: 'pool', profile: p }) : void save({ type: 'pool', profile: p.id, enabled: true })}>
        <span />
      </button>
    </div>
  </div>
}

export default function App() {
  useLanguage()
  return <ContextMenus><Workspace /></ContextMenus>
}

function Workspace() {
  const menu = useMenu()
  const { data: source, projectId, chatId, load, save, busy, error, clearError } = useWorkspace()
  const [workbench, inspect] = useState(false)
  const [peerId, pair] = useState<string>()
  const [welcome, showWelcome] = useState(needsThemeChoice)
  const [settings, configure] = useState(readSettings)
  const updates = useUpdates(settings.autoCheck)
  const [preferences, showPreferences] = useState<'General' | 'Agent permissions' | 'Updates' | null>(null)
  const [draftsOpen, showDrafts] = useState(false)
  const manageDrafts = () => showDrafts(true)
  const [review, setReview] = useState<{ chat: string, id: string, transfer?: string, recover?: number }>()
  const data = settings.masked && source ? { ...source, profiles: source.profiles.map(maskProfile) } : source
  const login = useLogin()
  const { accounts, now, update, checking, refresh: refreshUsage } = useAccounts(data?.profiles, settings.masked, login.pending)
  const installer = useCliInstall(refreshUsage)
  const [, refreshDrafts] = useState(0)
  const scope = source?.draftScope
  const book = useMemo(() => new DraftBook(scope, () => refreshDrafts(n => n + 1)), [scope])
  const routing = useRouting(accounts, update, book)
  const library = useLocalChats(book, accounts.codex)
  const local = library.selected
  useEffect(() => { if (local) library.open() }, [projectId, chatId])
  useEffect(() => {
    if (!source) return
    book.retain(new Set(source.chats.map(c => c.id)))
  }, [source, book])
  const [dialog, openDialog] = useState<Dialog | null>(null)
  const [pool, showPool] = useState(false)
  function hasJob(id: string) {
    return !!useStreams.getState().jobs[id] || useAgents.getState().tasks.some(t => t.chat === id)
  }
  const detached = useAgents(s => s.tasks.some(t => t.chat === chatId))
  const answering = useStreams(s => !!s.jobs[chatId]) || detached
  const [setupId, setSetupId] = useState<string | null>()
  const { journal, reminder, forecasts } = useReminders(data?.profiles, accounts, settings, now, !!setupId || welcome)
  function setPool(value: boolean) {
    library.open()
    setSetupId(null)
    showPool(value)
  }
  function guide(id: string) {
    library.open()
    clearError()
    showSearch(false)
    setSetupId(id)
    showPool(true)
  }
  const [collapsed, collapse] = useState(false)
  const [searching, showSearch] = useState(false)
  const themes = useThemes()
  useEffect(() => { void load() }, [load])
  const open = (value: Dialog | null) => { clearError(); openDialog(value) }
  const project = data?.projects.find(p => p.id === projectId) ?? data?.projects[0]
  useEffect(() => {
    if (welcome || !data || !project || setupId !== undefined || busy || dialog || preferences || draftsOpen || searching || local) return
    if (data.chats.some(c => c.turns > 0) || Array.from(routing.drafts.values()).some(hasDraft)) {
      setSetupId(null)
      return
    }
    const eligible = data.profiles.filter(p => available(project, p))
    if (!eligible.length || !eligible.every(p => accounts[p.id])) return
    if (eligible.every(p => accounts[p.id]?.missingCli || accounts[p.id]?.login)) {
      guide((eligible.find(p => accounts[p.id]?.login) ?? eligible[0]!).id)
    } else setSetupId(null)
  }, [welcome, data, project, setupId, accounts, busy, dialog, preferences, draftsOpen, searching, local])
  const [composer, resetComposer] = useState(0)
  async function create(id: string, group?: string) {
    const { status } = useStreams.getState()
    const blank = data?.chats.find(c => c.project === id && (c.group ?? undefined) === group && !hasJob(c.id) && !status[c.id] && emptyChat(c, book))
    if (blank) {
      for (const [key, text] of routing.drafts) {
        if (!hasDraft(text) && JSON.parse(key)[0] === blank.id) book.put(key)
      }
    }
    if (await save(blank ? { type: 'reuseChat', id: blank.id, project: id, group } : { type: 'createChat', project: id, group })) {
      if (blank?.id === chatId) resetComposer(n => n + 1)
      showSearch(false)
      setPool(false)
    }
  }
  const { chatMenu, projectMenu } = useWorkspaceMenus(open, create)
  function find() {
    collapse(false)
    showSearch(true)
    document.getElementById('chat-search')?.focus()
  }
  const tray = useTray(action => {
    if (action === 'refresh') { refreshUsage(); return }
    if (busy || !project || document.querySelector('dialog[open]')) return
    if (action === 'new') void create(project.id)
    if (action === 'search') find()
    if (action === 'accounts') { showSearch(false); setPool(true) }
  })
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing || e.repeat || e.altKey || e.shiftKey || e.defaultPrevented || busy || dialog || !project || !(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]')) return
      if (e.code === 'Digit1' || e.code === 'Digit2') {
        e.preventDefault()
        showSearch(false)
        setPool(e.code === 'Digit2')
        requestAnimationFrame(() => document.querySelector<HTMLElement>(
          e.code === 'Digit2' ? '.account-actions button' : '.compose > textarea:enabled, .route select:enabled'
        )?.focus())
      }
      if (e.code === 'Comma') { e.preventDefault(); showPreferences('General') }
      if (e.code === 'KeyN') { e.preventDefault(); void create(project.id) }
      if (e.code === 'KeyK') {
        e.preventDefault()
        find()
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  const list = data?.chats.filter(c => c.project === project?.id && !c.archived) ?? []
  const chat = list.find(c => c.id === chatId) ?? list.find(c => !emptyChat(c, book)) ?? list[0]
  const peer = list.find(c => c.id === peerId && c.id !== chat?.id)
  useEffect(() => { if (!peer || local || pool) pair(undefined) }, [peer,local,pool])
  useEffect(() => {
    if (project && chat && (chatId !== chat.id || project.id !== projectId)) {
      useWorkspace.getState().select(project.id, chat.id)
    }
  }, [chatId, chat?.id, projectId, project?.id])
  useEffect(() => {
    if (review && ((review.chat !== chat?.id && review.chat !== peer?.id) || pool || !data?.profiles.some(p => p.id === review.id && project && available(project, p)))) setReview(undefined)
  }, [review, chat?.id, peer?.id, pool, data, project])
  function chooseRecipient(p?: Profile, recover?: number) {
    clearError()
    setReview(p && chat ? { chat: chat.id, id: p.id, recover } : undefined)
  }
  async function openDraft(item: DraftTarget) {
    if (!data || busy || book.entries.get(item.key) !== item.draft) return false
    const { account, profile, project: destination, chat: conversation } = item
    if (item.native) {
      if (!await library.openDraft(item.id.slice('local:'.length), account.identity)) return false
    } else {
      if (!destination || !conversation || conversation.archived || !available(destination, profile)) return false
      const { current } = routing.resolve(destination, data.profiles, conversation)
      if (current.id !== profile.id || current.identity !== account.identity) {
        if (hasJob(item.id) || !await routing.choose(destination, conversation, profile, false)) return false
      }
      library.open()
      useWorkspace.getState().select(destination.id, conversation.id)
    }
    setReview(undefined)
    setSetupId(null)
    showSearch(false)
    showPool(false)
    showDrafts(false)
    showPreferences(null)
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.compose textarea:enabled')?.focus())
    return true
  }
  async function prepareLocalTransfer(project: string, profile: string, text: string) {
    if (!text || !await save({ type: 'createChat', project })) return false
    const next = useWorkspace.getState()
    const created = next.data?.chats.find(c => c.id === next.chatId && c.project === project)
    if (!created || created.turns || created.archived || source?.chats.some(c => c.id === created.id)) return false
    showSearch(false)
    setPool(false)
    setReview({ chat: created.id, id: profile, transfer: text })
    return true
  }
  if (!data || !project) return <div className="empty h-screen">
    <img src={mark} width={44} alt="" /><h2>Pult</h2>
    <p>{error || tr("Opening projects…")}</p>
    {error && <button onClick={() => void load()}>{tr("Retry")}</button>}
  </div>

  const dialogProject = dialog && 'project' in dialog && dialog.project
    ? data.projects.find(p => p.id === dialog.project) : project
  const profiles = data.profiles
  const setup = profiles.find(p => p.id === setupId)
  function quickStart() {
    const active = profiles.filter(p => project && available(project, p))
    const target = profiles.find(p => p.id === login.pending) ?? active.find(p => accounts[p.id]?.login) ?? active.find(p => accounts[p.id]?.missingCli)
      ?? active[0] ?? profiles[0]
    if (target) guide(target.id)
    else open({ kind: 'newProfile' })
  }
  const count = profiles.filter(p => available(project, p)).length
  const ready = profiles.filter(p => available(project, p) && accounts[p.id]?.ready).length
  const importReady = data.sourceAvailable && !data.imported
  return <div onContextMenu={e => {
    if (busy || (e.target as Element).closest('dialog, .popup')) return
    menu(e, tr("Pult actions"), [
      { text: tr("New chat"), icon: SquarePen, run: () => create(project.id) },
      { text: tr("New project"), icon: Plus, run: () => open({ kind: 'newProject' }) },
      { text: tr("Search chats"), icon: Search, run: find },
      { text: tr("Local Codex chats"), icon: SquareTerminal, run: () => {
        collapse(false); showSearch(false); library.expand(true)
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.local-search input')?.focus())
      } },
      { text: tr("Accounts"), icon: Users, separate: true, run: () => setPool(true) },
      { text: tr("Settings"), icon: Settings2, run: () => showPreferences('General') },
    ])
  }} data-motion={themes.motion ? "on" : "off"} data-update={updates.available || undefined} className={`layout${collapsed ? ' collapsed' : ''}`}>
    {Array.from(book.queues.chats.values(), q =>
      <QueueRunner key={q.chat} q={q} data={data} routing={routing} accounts={accounts} refresh={refreshUsage}
        checking={checking.has(q.profile)} background={settings.backgroundAgents} reviewing={review?.chat === q.chat} />)}
    {themes.theme === themes.active && <Wallpaper theme={themes.theme} motion={themes.motion} />}
    {themes.winter && themes.motion && <Snowfall light={foreground(themes.theme.surface) === '#000000'} />}
    {!collapsed && <Sidebar manageDrafts={manageDrafts} library={library} accounts={accounts} preferences={() => showPreferences('General')} pick={chooseRecipient} {...{ data, project, chat, pool, open, create, searching, showSearch, now }}
      locked={busy} collapse={() => collapse(true)} showChat={() => setPool(false)} showPool={() => setPool(true)} />}
    {!collapsed && <SidebarResize />}
    <ClassicPicker.Provider value={settings.classicPicker}>
    <main className={pool ? 'pool-page' : 'chat-page'}>
      <header inert={busy} className="topline">
        {collapsed && <button className="icon" title={tr("Show sidebar")} aria-label={tr("Show sidebar")} onClick={() => collapse(false)}><PanelLeftOpen /></button>}
        {local ? <>
          <SquareTerminal /><strong className="truncate">{local.folder || 'Codex'}</strong>
          <ChevronRight /><span className="truncate chat-title">{local.title || tr('Untitled chat')}</span>
          <button className="icon ml-auto" title={tr('Refresh list')} aria-label={tr('Refresh list')} onClick={() => library.refresh()}><RefreshCw /></button>
          <button className="icon" title={tr('Return to Pult chats')} aria-label={tr('Return to Pult chats')} onClick={() => library.open()}><MessageSquare /></button>
        </> : <>
          <button onContextMenu={e => projectMenu(e, project)} className="plain location" title={tr("Rename project")} aria-label={tr("Rename project")} onClick={() => open({ kind: 'renameProject' })}>
            <span className="truncate">{project.name}</span><Pencil />
          </button>
          {!pool && chat && <><ChevronRight /><span onContextMenu={e => chatMenu(e, chat)} className="truncate chat-title">{titleOf(chat)}</span></>}
          <div className="ml-auto flex items-center gap-1">
            <button className={`plain project-files${project.files ? ' linked' : ''}`} title={project.roots?.join('\n') || project.files || tr("Local project folder")} aria-label={tr("Working folder")} onClick={() => open({ kind: 'files' })}>
              <FolderSync /><span className="truncate">{project.files ? project.files.split(/[\\/]/).at(-1) : tr("Folder")}</span>
              {project.roots && project.roots.length > 1 && <small>+{project.roots.length - 1}</small>}
            </button>
            {project.files && <button className="icon" title={tr('Workspace')} aria-label={tr('Workspace')} onClick={() => inspect(true)}><FolderGit2 /></button>}
            {!pool && chat && list.length > 1 && <button className="icon" aria-label={tr('Split view')} aria-pressed={!!peer} title={tr('Split view')}
              onClick={() => { if (!peer && window.innerWidth < 1120) collapse(true); pair(peer ? undefined : list.find(c => c.id!==chat.id)?.id) }}><Columns2 /></button>}
            {pool && <button className="plain" onClick={() => setPool(false)}><MessageSquare />{tr("Chat")}</button>}
            {!pool && chat && <button className="icon" title={tr("Task card")} aria-label={tr("Task card")} onClick={() => open({ kind: 'task', chat })}><ClipboardList /></button>}
            <button className="icon" title={tr("Project note")} aria-label={tr("Project note")} onClick={() => open({kind:'note'})}><FileText /></button>
            <button className="icon" aria-label={tr("Access")} title={tr("Access")} onClick={() => open({ kind: 'access' })}><ShieldCheck /></button>
            <button className="icon" aria-label={tr("Refresh list")} title={tr("Refresh list")} onClick={() => { void load(); refreshUsage() }}><RefreshCw /></button>
            {!pool && <button className="icon" aria-label={tr("Create chat")} title={tr("New chat")} onClick={() => void create(project.id)}><SquarePen /></button>}
          </div>
        </>}
        <Schedules data={data} project={project} chat={local ? undefined : chat} accounts={accounts} routing={routing}
          checking={checking} reviewing={review?.chat} background={settings.backgroundAgents} refresh={refreshUsage} />
        <AgentQueue data={data} enabled={settings.backgroundAgents} settings={() => showPreferences('General')}
          show={(projectId, chatId) => {
            setPool(false)
            showSearch(false)
            useWorkspace.getState().select(projectId, chatId)
          }} />
        {localUpdates && !pool && <button className="icon" title={tr('Local update')} aria-label={tr('Local update')}
          onClick={() => showPreferences('Updates')}><Download /></button>}
      </header>
      <PendingUpdate updates={updates} ready={() => !login.pending && !book.unsaved && book.canRestart()} />
      {updates.local && !updates.scheduled && !pool && <div className="reminder" role="status">
        <strong>Pult {updates.local.version}</strong>
        <button className="plain" onClick={() => showPreferences('Updates')}>{tr('Update and restart')}</button>
        <button className="icon ml-auto" aria-label={tr('Cancel')} disabled={!!updates.progress} onClick={() => updates.setLocal(undefined)}>×</button>
      </div>}
      {reminder}
      {book.error && !preferences && <p className="warning my-2" role="alert">{tr('Draft storage failed. Keep Pult open and check Settings.')}</p>}
      {error && !dialog && <p className="warning my-4" role="alert">{error}</p>}
      {local ? <LocalChat manageDrafts={manageDrafts} key={local.id + ':' + local.version} thread={local} library={library} account={accounts.codex} refresh={refreshUsage} themes={themes}
        transfer={{ data, accounts, project: project.id, prepare: prepareLocalTransfer }} />
      : pool && setup ? <Setup key={setup.id} profiles={profiles} profile={setup} status={accounts[setup.id]}
        allowed={canUse(project, setup.id)} busy={busy} project={project.id} login={login} installer={installer}
        choose={guide} close={() => setPool(true)} refresh={() => refreshUsage(setup.id)}
        enable={() => void save({ type: 'pool', profile: setup.id, enabled: true })}
        proxy={() => open({kind:'proxy',profile:setup})} hasProxy={!!data.proxies?.[setup.id]?.enabled}
        access={() => open({ kind: 'access' })}
        chat={async () => {
          const route = routing.resolve(project, profiles, chat)
          const switching = route.current.id !== setup.id || route.changed
          if (switching && chat && !emptyChat(chat, book) && !hasJob(chat.id)) {
            setPool(false)
            chooseRecipient(setup)
            return
          }
          let destination = chat
          if (!destination || hasJob(destination.id)) {
            await create(project.id)
            const next = useWorkspace.getState()
            destination = next.data?.chats.find(c => c.id === next.chatId && c.project === project.id)
            if (!destination || destination.id === chat?.id) return
          }
          if (await routing.choose(project, destination, setup, false)) setPool(false)
        }} /> : pool ? <>
        <div className="summary flex items-center justify-between gap-3">
          <div><h2>{tr("Account pool")}</h2><small className={count ? '' : 'warning'}>{project.restricted && tr("Restricted access · ")}{tr("In project")} {count} {tr("of")} {profiles.length} {tr("· Ready to chat")} {ready}</small></div>
          <div className="account-actions">
            <button disabled={busy} onClick={quickStart}><CircleHelp />{tr("How to connect")}</button>
            <button disabled={busy} className="primary" onClick={() => open({ kind: 'newProfile' })}><Plus />{tr("Add profile")}</button>
          </div>
        </div>
        {!count && <div className="notice">{tr("No accounts available. Enable a profile in the pool or check project access.")}</div>}
        {chat && <AccountSuggestion {...{ project, profiles, accounts, chat, forecasts }} current={routing.resolve(project, profiles, chat).current}
          disabled={busy || answering} review={p => { setPool(false); chooseRecipient(p) }} />}
        <section aria-label={tr("Profiles")}>
          <div className="grid-row columns" aria-hidden="true"><span>{tr("Profile")}</span><span className="limits">{tr("Sign-in and limits")}</span><span>{tr("Subscription reminder")}</span><span>{tr("In project")}</span><span className="text-center">{tr("In pool")}</span></div>
          {profiles.map(p => <Account p={p} project={project} open={open} key={p.id} now={now} status={accounts[p.id]} signingIn={p.id === login.pending} connect={() => guide(p.id)} remember={() => void routing.choose(project, chat, p, true)} />)}
        </section>
        <p className="hint">{tr("The subscription date is only for reminders. You can sign in without it. Pult checks the recipient and limits before sending.")}</p>
        <QuotaForecast {...{ profiles, accounts, forecasts }} />
        <UsageReport data={data} now={now} />
        <SubscriptionCalendar profiles={profiles} scope={scope} now={now}
          edit={profile => open({ kind: 'subscription', profile })} />
        <ModelComparison {...{ project, profiles, accounts, chat, checking }} pending={login.pending} refresh={refreshUsage} />
        <QuotaHistory journal={journal} profiles={profiles} accounts={accounts} now={now} />
        <section className="note">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2"><FileText />{tr("Project note")}</h2>
            <button className="plain" onClick={() => open({ kind: 'note' })}><Pencil />{project.note ? tr("Edit") : tr("Add note")}</button>
          </div>
          {project.note ? <p>{project.note}</p> : <p className="muted">{tr("Record your goal, decisions and next step.")}</p>}
        </section>
        <Repository project={project} />
      </> : chat ? <div className={peer ? 'panes paired' : 'panes'}>
          <Chat background={settings.backgroundAgents} forecasts={forecasts} openPermissions={() => showPreferences('Agent permissions')} manageDrafts={manageDrafts} theme={themes.theme} glass={themes.glass && themes.theme === themes.active} effect={themes.effect} target={review?.chat === chat.id ? profiles.find(p => p.id === review.id) : undefined}
        transfer={review?.chat === chat.id ? review.transfer : undefined} recover={review?.chat === chat.id ? review.recover : undefined} review={chooseRecipient} chat={chat} routing={routing} accounts={accounts} guide={guide} refresh={refreshUsage} key={chat.id + ':' + composer} project={project} profiles={profiles} openImport={importReady ? () => open({ kind: 'import' }) : undefined} />
          {peer && <section className="chat-peer" aria-label={tr('Second chat')}>
            <header><select aria-label={tr('Second chat')} value={peer.id} onChange={e => pair(e.currentTarget.value)}>
              {list.filter(c => c.id!==chat.id).map(c => <option key={c.id} value={c.id}>{titleOf(c)}</option>)}
            </select>
            <button className="icon ml-auto" aria-label={tr('Close')} onClick={() => pair(undefined)}><ClosePeer /></button></header>
            <Chat secondary background={settings.backgroundAgents} forecasts={forecasts} openPermissions={() => showPreferences('Agent permissions')} manageDrafts={manageDrafts} theme={themes.theme} glass={themes.glass && themes.theme === themes.active} effect={themes.effect} target={review?.chat === peer.id ? profiles.find(p => p.id === review.id) : undefined}
        transfer={review?.chat === peer.id ? review.transfer : undefined} recover={review?.chat === peer.id ? review.recover : undefined} review={(p,recover) => setReview(p ? {chat:peer.id,id:p.id,recover}:undefined)} chat={peer} routing={routing} accounts={accounts} guide={guide} refresh={refreshUsage} key={peer.id + ':' + composer} project={project} profiles={profiles} openImport={importReady ? () => open({ kind: 'import' }) : undefined} />
          </section>}
        </div> :
        <div className="empty"><h2>{tr("No active chats in this project")}</h2><button className="primary" onClick={() => void create(project.id)}>{tr("Start chat")}</button></div>}
    </main>
    </ClassicPicker.Provider>
    {workbench && project.files && <Workbench project={project} key={project.id+':'+project.policy} close={() => inspect(false)} />}
    <Startup fresh={welcome} />
    {welcome && <ThemeWelcome themes={themes} done={() => showWelcome(false)} />}
    {preferences && <Preferences initialSection={preferences} manageDrafts={manageDrafts} updates={updates} signingIn={!!login.pending} themes={themes} book={book} settings={settings} tray={tray} save={configure} close={() => showPreferences(null)} />}
    {draftsOpen && <DraftsDialog book={book} entries={draftTargets(book, data, accounts)} routing={routing}
      data={data} busy={busy} open={openDraft} close={() => showDrafts(false)} />}
    {dialog && dialogProject && <Dialogs created={guide} proxyChanged={refreshUsage} model={dialog} data={data} project={dialogProject} close={() => open(null)} />}
  </div>
}
