import { useEffect, useState } from 'react'
import { ContextMenus, useMenu } from './features/ContextMenu'
import { useWorkspaceMenus } from './features/WorkspaceMenus'
import { Search, Settings2, Users, Power, CalendarDays, CircleHelp, ChevronRight, ClipboardList, FileText, FolderSync, LockKeyhole, MessageSquare, PanelLeftOpen, Pencil, Pin, PinOff, Plus, RefreshCw, ShieldCheck, SquarePen } from 'lucide-react'
import { useUpdates } from './features/Updates'
import { Wallpaper } from './features/Wallpaper'
import { useThemes } from './state/themes'
import { Sidebar, titleOf } from './features/Sidebar'
import mark from '../mark.svg'
import { Repository } from './features/Repository'
import { SidebarResize } from './features/SidebarResize'
import { Chat } from './features/Chat'
import { Setup, useCliInstall, useLogin } from './features/Setup'
import { QuotaHistory, Usage, useAccounts } from './features/Usage'
import type { Status } from './features/Usage'
import type { Profile, Project } from './ipc/workspace'
import { available, canUse, until, useWorkspace } from './state/workspace'
import { maskProfile, useTray } from './state/daily'
import { Preferences, readSettings, useReminders } from './features/Preferences'
import { useStreams } from './state/streams'
import { emptyChat, useRouting } from './state/routing'
import { Avatar, Dialogs } from './features/Dialogs'
import type { Dialog } from './features/Dialogs'

const dateLabel = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('ru', {
  day: 'numeric', month: 'short', year: 'numeric',
})
const eventLabel = (p: Profile) => p.eventKind === 'end' ? 'Окончание' : 'Продление'

function Account({ p, project, open, now, status, remember, connect, signingIn }: {
  signingIn: boolean
  connect: () => void
  p: Profile, project: Project, open: (model: Dialog) => void, now: Date, status: Status | undefined, remember: () => void,
}) {
  const { save, busy } = useWorkspace()
  const menu = useMenu()
  const pin = project.pinned === p.id
  const allowed = canUse(project, p.id)
  const pinLabel = pin ? 'Открепить' : 'Закрепить'
  return <div className="account grid-row" onContextMenu={e => menu(e, 'Действия с аккаунтом', [
    { text: 'Переименовать', icon: Pencil, run: () => open({ kind: 'renameProfile', profile: p }) },
    { text: 'Срок подписки', icon: CalendarDays, run: () => open({ kind: 'subscription', profile: p }) },
    { text: pinLabel, icon: pin ? PinOff : Pin, disabled: busy || !allowed || (!pin && (!p.enabled || !status?.ready)),
      run: () => pin ? save({ type: 'pin', project: project.id, profile: null }) : remember() },
    { text: p.enabled ? 'Выключить в пуле' : 'Включить в пуле', icon: Power, separate: true, disabled: busy || signingIn,
      run: () => p.enabled ? open({ kind: 'pool', profile: p }) : save({ type: 'pool', profile: p.id, enabled: true }) },
  ])}>
    <div className="identity flex items-center gap-3 min-w-0">
      <Avatar />
      <div className="min-w-0"><strong title={p.name} className="block truncate">{p.name}</strong>
        <small className="block truncate">Codex CLI{p.id.startsWith('legacy:') && ' · Этап 0'}</small></div>
      <button className="icon edit" title="Переименовать" aria-label={'Переименовать ' + p.name}
        onClick={() => open({ kind: 'renameProfile', profile: p })}><Pencil /></button>
    </div>
    <div className="limits">{!p.enabled ? <small>Выключен</small> :
      signingIn || status?.missingCli || status?.login ?
        <button className="setup-link" onClick={connect}>{signingIn ? 'Продолжить вход' : status?.missingCli ? 'Установка Codex CLI' : 'Войти через ChatGPT'}</button>
        : <Usage status={status} />}</div>
    <button className="plain cell date" aria-label={'Подписка ' + p.name} onClick={() => open({ kind: 'subscription', profile: p })}>
      {p.eventDate ? <span><span className="block">{eventLabel(p)} · {until(p.eventDate, now).toLowerCase()}</span>
        <small>{dateLabel(p.eventDate)}</small></span> : <><CalendarDays />Добавить дату</>}
    </button>
    <div>
      {!allowed ? <button className="plain cell" onClick={() => open({ kind: 'access' })}><LockKeyhole />Нет доступа</button> :
        pin || p.enabled ? <button className={`plain cell ${pin ? 'pinned' : ''}`}
          aria-label={pinLabel + ' ' + p.name} aria-pressed={pin}
          disabled={busy || (!pin && !status?.ready)} onClick={() => pin ? void save({ type: 'pin', project: project.id, profile: null }) : remember()}>
          {pin ? <Pin /> : <PinOff />}
          <span>{pin ? (p.enabled ? 'Закреплён' : 'Приостановлен') : 'Закрепить'}</span>
        </button> : <small>Вне пула</small>}
    </div>
    <div className="flex justify-center">
      <button className="toggle" role="switch" aria-label={p.name + ' в пуле'} aria-checked={p.enabled} disabled={busy || signingIn}
        onClick={() => p.enabled ? open({ kind: 'pool', profile: p }) : void save({ type: 'pool', profile: p.id, enabled: true })}>
        <span />
      </button>
    </div>
  </div>
}

export default function App() {
  return <ContextMenus><Workspace /></ContextMenus>
}

function Workspace() {
  const menu = useMenu()
  const { data: source, projectId, chatId, load, save, busy, error, clearError } = useWorkspace()
  const [settings, configure] = useState(readSettings)
  const updates = useUpdates(settings.autoCheck)
  const [preferences, showPreferences] = useState(false)
  const [review, setReview] = useState<{ chat: string, id: string }>()
  const data = settings.masked && source ? { ...source, profiles: source.profiles.map(maskProfile) } : source
  const login = useLogin()
  const { accounts, now, update, refresh: refreshUsage } = useAccounts(data?.profiles, settings.masked, login.pending)
  const installer = useCliInstall(refreshUsage)
  const routing = useRouting(accounts, update)
  useEffect(() => {
    if (!source) return
    const chats = new Set(source.chats.map(c => c.id))
    for (const key of routing.drafts.keys()) {
      if (!chats.has(JSON.parse(key)[0])) routing.drafts.delete(key)
    }
  }, [source, routing.drafts])
  const [dialog, openDialog] = useState<Dialog | null>(null)
  const [pool, showPool] = useState(false)
  const [setupId, setSetupId] = useState<string | null>()
  const { journal, reminder } = useReminders(data?.profiles, accounts, settings, now, !!setupId)
  function setPool(value: boolean) {
    setSetupId(null)
    showPool(value)
  }
  function guide(id: string) {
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
    if (!data || !project || setupId !== undefined || busy || dialog || preferences || searching) return
    if (data.chats.some(c => c.turns > 0) || routing.drafts.size) {
      setSetupId(null)
      return
    }
    const eligible = data.profiles.filter(p => available(project, p))
    if (!eligible.length || !eligible.every(p => accounts[p.id])) return
    if (eligible.every(p => accounts[p.id]?.missingCli || accounts[p.id]?.login)) {
      guide((eligible.find(p => accounts[p.id]?.login) ?? eligible[0]!).id)
    } else setSetupId(null)
  }, [data, project, setupId, accounts, busy, dialog, preferences, searching])
  const [composer, resetComposer] = useState(0)
  async function create(id: string, group?: string) {
    const { jobs, status } = useStreams.getState()
    const blank = data?.chats.find(c => c.project === id && (c.group ?? undefined) === group && !jobs[c.id] && !status[c.id] && emptyChat(c, routing.drafts))
    if (blank) {
      for (const [key, text] of routing.drafts) {
        if (!text.trim() && JSON.parse(key)[0] === blank.id) routing.drafts.delete(key)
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
          e.code === 'Digit2' ? '.account-actions button' : '.compose textarea[aria-label="Сообщение"]:enabled, .route select:enabled'
        )?.focus())
      }
      if (e.code === 'Comma') { e.preventDefault(); showPreferences(true) }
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
  const chat = list.find(c => c.id === chatId) ?? list.find(c => !emptyChat(c, routing.drafts)) ?? list[0]
  useEffect(() => {
    if (project && chat && (chatId !== chat.id || project.id !== projectId)) {
      useWorkspace.getState().select(project.id, chat.id)
    }
  }, [chatId, chat?.id, projectId, project?.id])
  useEffect(() => {
    if (review && (review.chat !== chat?.id || pool || !data?.profiles.some(p => p.id === review.id && project && available(project, p)))) setReview(undefined)
  }, [review, chat?.id, pool, data, project])
  function chooseRecipient(p?: Profile) {
    clearError()
    setReview(p && chat ? { chat: chat.id, id: p.id } : undefined)
  }
  if (!data || !project) return <div className="empty h-screen">
    <img src={mark} width={44} alt="" /><h2>Pult</h2>
    <p>{error || 'Открываю проекты…'}</p>
    {error && <button onClick={() => void load()}>Повторить</button>}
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
    menu(e, 'Действия Pult', [
      { text: 'Новый чат', icon: SquarePen, run: () => create(project.id) },
      { text: 'Новый проект', icon: Plus, run: () => open({ kind: 'newProject' }) },
      { text: 'Поиск чатов', icon: Search, run: find },
      { text: 'Аккаунты', icon: Users, separate: true, run: () => setPool(true) },
      { text: 'Настройки', icon: Settings2, run: () => showPreferences(true) },
    ])
  }} data-update={updates.available || undefined} className={`layout${collapsed ? ' collapsed' : ''}`}>
    {themes.theme === themes.active && <Wallpaper theme={themes.theme} motion={themes.motion} />}
    {!collapsed && <Sidebar accounts={accounts} preferences={() => showPreferences(true)} pick={chooseRecipient} drafts={routing.drafts} {...{ data, project, chat, pool, open, create, searching, showSearch, now }}
      locked={busy} collapse={() => collapse(true)} showChat={() => setPool(false)} showPool={() => setPool(true)} />}
    {!collapsed && <SidebarResize />}
    <main className={pool ? 'pool-page' : 'chat-page'}>
      <header inert={busy} className="topline">
        {collapsed && <button className="icon" title="Открыть панель" aria-label="Открыть панель" onClick={() => collapse(false)}><PanelLeftOpen /></button>}
        <button onContextMenu={e => projectMenu(e, project)} className="plain location" title="Переименовать проект" aria-label="Переименовать проект" onClick={() => open({ kind: 'renameProject' })}>
          <span className="truncate">{project.name}</span><Pencil />
        </button>
        {!pool && chat && <><ChevronRight /><span onContextMenu={e => chatMenu(e, chat)} className="truncate chat-title">{titleOf(chat)}</span></>}
        <div className="ml-auto flex items-center gap-1">
          <button className={`plain project-files${project.files ? ' linked' : ''}`} title={project.files || 'Папка проекта на компьютере'} aria-label="Рабочая папка" onClick={() => open({ kind: 'files' })}>
            <FolderSync /><span className="truncate">{project.files ? project.files.split(/[\\/]/).at(-1) : 'Папка'}</span>
          </button>
          {pool && <button className="plain" onClick={() => setPool(false)}><MessageSquare />Чат</button>}
          {!pool && chat && <button className="icon" title="Карточка задачи" aria-label="Карточка задачи" onClick={() => open({ kind: 'task', chat })}><ClipboardList /></button>}
          <button className="icon" title="Заметка проекта" aria-label="Заметка проекта" onClick={() => open({kind:'note'})}><FileText /></button>
          <button className="icon" aria-label="Доступ" title="Доступ" onClick={() => open({ kind: 'access' })}><ShieldCheck /></button>
          <button className="icon" aria-label="Обновить список" title="Обновить список" onClick={() => { void load(); refreshUsage() }}><RefreshCw /></button>
          {!pool && <button className="icon" aria-label="Создать чат" title="Новый чат" onClick={() => void create(project.id)}><SquarePen /></button>}
        </div>
      </header>
      {reminder}
      {error && !dialog && <p className="warning my-4" role="alert">{error}</p>}
      {pool && setup ? <Setup key={setup.id} profiles={profiles} profile={setup} status={accounts[setup.id]}
        allowed={canUse(project, setup.id)} busy={busy} project={project.id} login={login} installer={installer}
        choose={guide} close={() => setPool(true)} refresh={() => refreshUsage(setup.id)}
        enable={() => void save({ type: 'pool', profile: setup.id, enabled: true })}
        access={() => open({ kind: 'access' })}
        chat={async () => {
          const route = routing.resolve(project, profiles)
          const switching = route.current.id !== setup.id || route.changed
          if (switching && chat && !emptyChat(chat, routing.drafts) && !useStreams.getState().jobs[chat.id]) {
            setPool(false)
            chooseRecipient(setup)
            return
          }
          if (!await routing.choose(project, setup, false)) return
          if (!chat || useStreams.getState().jobs[chat.id]) await create(project.id)
          else setPool(false)
        }} /> : pool ? <>
        <div className="summary flex items-center justify-between gap-3">
          <div><h2>Пул аккаунтов</h2><small className={count ? '' : 'warning'}>{project.restricted && 'Доступ ограничен · '}В проекте {count} из {profiles.length} · Готово к чату {ready}</small></div>
          <div className="account-actions">
            <button disabled={busy} onClick={quickStart}><CircleHelp />Как подключить</button>
            <button disabled={busy} className="primary" onClick={() => open({ kind: 'newProfile' })}><Plus />Добавить профиль</button>
          </div>
        </div>
        {!count && <div className="notice">Нет доступных аккаунтов. Включите профиль в пуле или проверьте доступ к проекту.</div>}
        <section aria-label="Профили">
          <div className="grid-row columns" aria-hidden="true"><span>Профиль</span><span className="limits">Вход и лимиты</span><span>Дата подписки</span><span>В проекте</span><span className="text-center">В пуле</span></div>
          {profiles.map(p => <Account p={p} project={project} open={open} key={p.id} now={now} status={accounts[p.id]} signingIn={p.id === login.pending} connect={() => guide(p.id)} remember={() => void routing.choose(project, p, true)} />)}
        </section>
        <p className="hint">Для входа дата подписки не нужна. Она используется для напоминаний. Перед отправкой Pult проверяет получателя и лимиты.</p>
        <QuotaHistory journal={journal} profiles={profiles} accounts={accounts} />
        <section className="note">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2"><FileText />Заметка проекта</h2>
            <button className="plain" onClick={() => open({ kind: 'note' })}><Pencil />{project.note ? 'Изменить' : 'Добавить заметку'}</button>
          </div>
          {project.note ? <p>{project.note}</p> : <p className="muted">Запишите цель, принятые решения и следующий шаг.</p>}
        </section>
        <Repository project={project} />
      </> : chat ? <Chat theme={themes.theme} glass={themes.glass && themes.theme === themes.active} effect={themes.effect} target={review?.chat === chat.id ? profiles.find(p => p.id === review.id) : undefined} review={chooseRecipient} chat={chat} routing={routing} accounts={accounts} guide={guide} refresh={refreshUsage} key={chat.id + ':' + composer} project={project} profiles={profiles} openImport={importReady ? () => open({ kind: 'import' }) : undefined} /> :
        <div className="empty"><h2>В проекте нет активных чатов</h2><button className="primary" onClick={() => void create(project.id)}>Начать чат</button></div>}
    </main>
    {preferences && <Preferences updates={updates} signingIn={!!login.pending} themes={themes} drafts={routing.drafts.size > 0} settings={settings} tray={tray} save={configure} close={() => showPreferences(false)} />}
    {dialog && dialogProject && <Dialogs created={guide} model={dialog} data={data} project={dialogProject} close={() => open(null)} />}
  </div>
}
