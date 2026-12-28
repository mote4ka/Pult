import { teamBusy, teamPending, useTeams } from '../state/team'
import { AppIcon } from './AppIcon'
import { tr } from '../i18n'
import { useAgents } from '../state/agents'
import { useEffect, useRef, useState } from 'react'
import { Cpu, Globe, ShieldAlert, Archive, ArchiveRestore, ArrowDownToLine, CalendarDays, CircleHelp, Ellipsis,
  Folder, FolderOpen, FolderPlus, MessageSquare, PanelLeftClose, Pencil, Trash2, Plus, Search, Settings2, SquarePen, Users, X } from 'lucide-react'
import { useMenu } from './ContextMenu'
import { useWorkspaceMenus } from './WorkspaceMenus'
import type { Accounts } from './Usage'
import type { Conversation, Profile, Project, Snapshot } from '../ipc/workspace'
import { emptyChat } from '../state/routing'
import { DraftMark } from './Drafts'
import { draftTargets } from '../state/draftAccess'
import { useStreams } from '../state/streams'
import { available, daysLeft, until, useWorkspace } from '../state/workspace'
import { LocalSection, type LocalLibrary } from './LocalChats'
import type { Dialog } from './Dialogs'

type Props = {
  tool: 'web' | 'ollama' | null, openTool: (tool:'web'|'ollama')=>void,
  library: LocalLibrary, manageDrafts: () => void,
  accounts: Accounts, preferences: () => void, pick: (p: Profile) => void,
  data: Snapshot, now: Date, project: Project, chat?: Conversation | undefined, pool: boolean,
  searching: boolean, showSearch: (value: boolean) => void,
  collapse: () => void, open: (dialog: Dialog) => void,
  showPool: () => void, showChat: () => void, create: (id: string, group?: string) => void, locked: boolean,
}

export const titleOf = (chat: Conversation) => chat.title || tr("New chat")

export function Sidebar({ tool, openTool, library, manageDrafts, accounts, preferences, pick, data, now, project, chat, pool, open, create, collapse, searching, showSearch, showPool, showChat, locked }: Props) {
  const { select, save, busy } = useWorkspace()
  const menu = useMenu()
  const { chatMenu, projectMenu } = useWorkspaceMenus(open, create)
  const results = useRef<HTMLElement>(null)
  const mod = /mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'
  const [query, search] = useState('')
  const [archive, showArchive] = useState(false)
  const [expanded, expand] = useState<Record<string, boolean>>({})
  const [folded, fold] = useState<Record<string, boolean>>({})
  useEffect(() => {
    const group = chat?.group
    if (group) fold(prev => prev[group] ? { ...prev, [group]: false } : prev)
  }, [chat?.id, chat?.group])
  const service = useAgents(s => s.tasks)
  const status = { ...useStreams(s => s.status) }
  const teams = useTeams(s => s.jobs)
  for (const [id, team] of Object.entries(teams)) if (teamBusy(team)) status[id] = 'running'
  for (const task of service) status[task.chat] = 'running'
  const waiting = useStreams(s => Object.entries(s.jobs).filter(([, job]) => job?.permission).map(([id]) => id).join(' '))
  const visibleDrafts = draftTargets(library.book, data, accounts)
  const draftIds = new Set(visibleDrafts.map(item => item.id))
  const active = data.chats.filter(c => !c.archived && (
    (!library.selected && !pool && chat?.id === c.id) || status[c.id] || teamPending(teams[c.id]) || !emptyChat(c, library.book)
  ))
  const pinned = active.filter(c => c.pinned)
  const recent = active.filter(c => !c.pinned && (c.turns || c.title))
  const archived = data.chats.filter(c => c.archived)
  const dates = data.profiles.filter(p => p.enabled && p.eventDate && daysLeft(p.eventDate, now) >= 0)
    .sort((a, b) => a.eventDate!.localeCompare(b.eventDate!)).slice(0, 2)
  const term = query.trim().toLocaleLowerCase()
  const matching = !searching ? [] : active.filter(c => [titleOf(c), data.projects.find(p => p.id === c.project)?.name, data.projects.find(p => p.id === c.project)?.groups?.find(g => g.id === c.group)?.name].join(' ').toLocaleLowerCase().includes(term))
  const candidates = searching && chat && status[chat.id] !== 'running' ? data.profiles.filter(p =>
    available(project,p) && accounts[p.id]?.ready && p.name.toLocaleLowerCase().includes(term)) : []
  function navigate(e: React.KeyboardEvent) {
    if (!searching || e.nativeEvent.isComposing || !results.current) return
    const buttons = Array.from(results.current.querySelectorAll<HTMLButtonElement>('.entry'))
    if (!buttons.length) return
    const current = buttons.findIndex(b => b === document.activeElement)
    if (e.key === 'Enter' && e.target === document.getElementById('chat-search')) {
      e.preventDefault()
      buttons[0]?.click()
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = e.key === 'ArrowDown' ? current + 1 : (current < 0 ? buttons.length : current) - 1
      if (next < 0 || next === buttons.length) document.getElementById('chat-search')?.focus()
      else buttons[next]?.focus()
    }
  }
  useEffect(() => { if (!searching) search('') }, [searching])
  function reset() { search(''); showSearch(false); showArchive(false) }
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (locked || busy || document.querySelector('dialog[open]')) return
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) {
        reset()
        if (searching) document.querySelector<HTMLTextAreaElement>('.chat-pane[data-focused=true] .compose > textarea, .local-chat .compose > textarea')?.focus()
      }
    }
    document.addEventListener('keydown', keys)
    return () => { document.removeEventListener('keydown', keys) }
  }, [locked, busy, searching])

  function go(c: Conversation) {
    reset()
    expand(prev => ({ ...prev, [c.project]: true }))
    if (c.group) fold(prev => ({ ...prev, [c.group!]: false }))
    select(c.project, c.id)
    showChat()
  }
  function row(c: Conversation, nested = false) {
    const isCurrent = !tool && !library.selected && !pool && chat?.id === c.id &&
      (searching || (c.pinned ? !nested : nested === (expanded[c.project] ?? true)))
    const state = status[c.id] ?? (c.interrupted ? 'failed' : undefined)
    const hint = state === 'running' ? tr("Reply in progress") : state === 'failed' ? tr("Reply interrupted") : tr("New reply")
    const q = library.book.queues.chats.get(c.id)
    const queued = q && accounts[q.profile]?.identity === q.identity ? q.items.length - Number(!!q.sending) : 0
    const queueLabel = tr('Message queue ({0})', queued) + (q?.paused ? ' · ' + tr('Queue paused') : '')
    const name = titleOf(c)
    const group = data.projects.find(p => p.id === c.project)?.name ?? ''
    return <div key={c.id} onContextMenu={e => chatMenu(e, c)} className={`nav-row thread${isCurrent ? ' current' : ''}`}>
      <button className="plain entry" aria-current={isCurrent ? 'page' : undefined}
        onClick={() => go(c)} title={group + ' / ' + name}>
        {c.pinned && <MessageSquare />}<span className="truncate">{name}</span>
        {queued > 0 && <span className="thread-queue" data-paused={!!q?.paused}
          aria-label={queueLabel} title={queueLabel}>{q?.paused && 'Ⅱ '}{queued}</span>}
        {draftIds.has(c.id) && <DraftMark />}
        {(teams[c.id]?.permission || waiting.split(' ').includes(c.id))
          ? <span className="thread-permission" title={tr('Permission requested')}><ShieldAlert size={15} aria-label={tr('Permission requested')} /></span>
          : state && <span className={'thread-dot ' + state} aria-label={hint} title={hint} />}
      </button>
      <button className="icon reveal" data-menu aria-label={tr("Chat actions for ") + name}
        onClick={e => chatMenu(e, c)}><Ellipsis /></button>
    </div>
  }
  function folder(p: Project) {
    const items = active.filter(c => c.project === p.id)
    const expandedNow = expanded[p.id] ?? p.id === project.id
    return <div key={p.id} className="folder-group">
      <div onContextMenu={e => projectMenu(e, p, () => expand(prev => ({ ...prev, [p.id]: true })))} className={`nav-row folder${pool && p.id === project.id ? ' current' : ''}`}>
        <button className="plain entry" title={p.name} aria-expanded={expandedNow} onClick={() => {
          const same = p.id === project.id
          select(p.id)
          expand(prev => ({ ...prev, [p.id]: !same || !expandedNow }))
          if (!pool) showChat()
        }}>{expandedNow ? <FolderOpen /> : <Folder />}<span className="truncate">{p.name}</span></button>
        <button className="icon reveal second" aria-label={tr("New chat folder in project ") + p.name} title={tr("New chat folder")} onClick={() => {
          expand(prev => ({ ...prev, [p.id]: true }))
          open({ kind: 'newGroup', project: p.id })
        }}><FolderPlus /></button>
        <button className="icon reveal" aria-label={tr("New chat in project ") + p.name} title={tr("New chat")}
          onClick={() => { expand(prev => ({ ...prev, [p.id]: true })); create(p.id) }}><SquarePen /></button>
      </div>
      {expandedNow && <div className="nested">
        {p.groups?.map(group => {
          const children = items.filter(c => c.group === group.id)
          return <div key={group.id} className="chat-folder">
            <div className="nav-row" onContextMenu={e => menu(e, tr("Folder actions"), [
              { text: tr("New chat"), icon: SquarePen, run: () => { fold(prev => ({ ...prev, [group.id]: false })); create(p.id, group.id) } },
              { text: tr("Rename"), icon: Pencil, run: () => open({ kind: 'renameGroup', group }) },
              { text: tr("Delete folder"), icon: Trash2, danger: true, separate: true, run: () => open({ kind: 'renameGroup', group, remove: true }) },
            ])}>
              <button className="plain entry" aria-expanded={!folded[group.id]} title={group.name}
                onClick={() => fold(prev => ({ ...prev, [group.id]: !prev[group.id] }))}>
                {folded[group.id] ? <Folder /> : <FolderOpen />}<span className="truncate">{group.name}</span><small>{children.length}</small>
              </button>
              <button className="icon reveal second" title={tr("Edit folder")} aria-label={tr("Edit folder ") + group.name}
                onClick={() => open({ kind: 'renameGroup', group })}><Ellipsis /></button>
              <button className="icon reveal" title={tr("New chat in folder")} aria-label={tr("New chat in folder ") + group.name}
                onClick={() => { fold(prev => ({ ...prev, [group.id]: false })); create(p.id, group.id) }}><SquarePen /></button>
            </div>
            {!folded[group.id] && children.map(c => row(c, true))}
          </div>
        })}
        {items.filter(c => !c.group).map(c => row(c, true))}
      </div>}
    </div>
  }
  return <aside inert={locked}>
    <div className="side-logo"><AppIcon size={26} sidebar />Pult
      <button className="icon ml-auto" aria-label={tr("Hide sidebar")} onClick={collapse}><PanelLeftClose /></button>
    </div>
    <div className="quick">
      <button className="plain" onClick={() => { reset(); expand(prev => ({ ...prev, [project.id]: true })); create(project.id) }}>
        <SquarePen />{tr("New chat")}<kbd>{mod} N</kbd></button>
      <button className="plain" onClick={() => { reset(); showSearch(true); document.getElementById('chat-search')?.focus() }}><Search />{tr("Search chats")}<kbd>{mod} K</kbd></button>
      <button className="plain" aria-pressed={pool} onClick={() => { reset(); showPool() }}><Users />{tr("Accounts")}<span className="ml-auto">{data.profiles.length}</span></button>
      <button className="plain" aria-label="Codex Web" aria-pressed={tool==='web'} onClick={()=>{reset();openTool('web')}}><Globe/>Codex Web{mod === '⌘' && <kbd aria-hidden="true">⌘ 3</kbd>}</button>
      <button className="plain" aria-label={tr('Open Ollama workspace')} aria-pressed={tool==='ollama'} onClick={()=>{reset();openTool('ollama')}}><Cpu/>Ollama{mod === '⌘' && <kbd aria-hidden="true">⌘ 4</kbd>}</button>
      {library.book.hasContent && <button className="plain draft-shortcut" aria-label={tr('Drafts')} onClick={manageDrafts}>
        <Pencil />{tr('Drafts')}<span className="ml-auto">{library.book.drafts.length}</span>
      </button>}
    </div>
    {searching && <div className="side-search">
      <input autoFocus id="chat-search" placeholder={tr("Chat, project or profile")} onKeyDown={navigate} aria-label={tr("Search chats")}
        value={query} onChange={e => search(e.target.value)} />
      <button className="icon" aria-label={tr("Close search")} onClick={reset}><X /></button>
    </div>}
    <nav ref={results} onKeyDown={navigate} className="tree" aria-label={tr("Chats and projects")}>
      {searching ? <>
        {candidates.length > 0 && <>
          <h3>{tr("Profiles ·")} {project.name}</h3>
          {candidates.map(p => <div key={p.id} className="nav-row">
            <button type="button" className="plain entry" aria-label={tr("Select profile ") + p.name}
              onClick={() => { reset(); showChat(); pick(p) }}>
              <Users /><span className="truncate">{p.name}</span>
            </button>
          </div>)}
        </>}
        {matching.length > 0 && <><h3>{tr("Chats")}</h3>{matching.map(c => row(c))}</>}
        {!matching.length && !candidates.length && <small className="empty-search">{tr("No results")}</small>}
      </> : archive ? <>
        <div className="side-heading"><h3>{tr("Archive")}</h3><button className="icon ml-auto" aria-label={tr("Close archive")} onClick={reset}><X /></button></div>
        {archived.map(c => <div key={c.id} className="nav-row" onContextMenu={e => chatMenu(e, c, () => go(c))}>
          <span className="truncate">{titleOf(c)}</span>
          <button className="icon ml-auto" aria-label={tr("Restore ") + titleOf(c)} title={tr("Restore")}
            onClick={async () => { if (await save({ type: 'archiveChat', id: c.id, archived: false })) go(c) }}><ArchiveRestore /></button>
          <button className="icon" aria-label={tr("Delete chat ") + titleOf(c)} title={tr("Delete chat")}
            onClick={() => open({ kind: 'deleteChat', chat: c })}><Trash2 /></button>
        </div>)}
        {!archived.length && <small className="empty-search">{tr("Archive is empty")}</small>}
      </> : <>
        {pinned.length > 0 && <><h3>{tr("Pinned chats")}</h3>{pinned.map(c => row(c))}</>}
        <div className="side-heading"><h3>{tr("Projects")}</h3>
          <button className="icon ml-auto" aria-label={tr("New project")} title={tr("New project")} onClick={() => open({ kind: 'newProject' })}><Plus /></button>
        </div>
        {data.projects.map(folder)}
        <LocalSection draftIds={draftIds} library={library} select={thread => { reset(); showChat(); library.open(thread) }} />
        {recent.length > 0 && <><h3>{tr("Recent")}</h3>{recent.slice(0, 15).map(c => row(c))}</>}
      </>}
    </nav>
    {dates.length > 0 && !searching && !archive && <section className="upcoming" aria-label={tr("Upcoming dates")}>
      {dates.map(p => <button className="plain" key={p.id} onClick={() => open({ kind: 'subscription', profile: p })}>
        <CalendarDays /><span className="min-w-0"><span className="block truncate">{p.name}</span>
          <small>{until(p.eventDate!, now)} · {p.eventKind === 'end' ? tr("expiry") : tr("renewal")}</small></span>
      </button>)}
    </section>}
    <div className="side-bottom">
      <button className="plain" onClick={() => {reset(); showArchive(true)}}><Archive />{tr("Archive")}</button>
      <button className="icon" title={tr("Import chat history")} aria-label={tr("Import chat history")} disabled={data.imported} onClick={() => open({ kind: 'import' })}><ArrowDownToLine /></button>
      <button className="icon" title={tr("About")} aria-label={tr("About")} onClick={() => open({ kind: 'about' })}><CircleHelp /></button>
      <button className="plain preferences-link" aria-label={tr("Settings")} onClick={() => {reset(); preferences()}}>
        <Settings2 />{tr("Settings")}<kbd className="ml-auto">{mod} ,</kbd>
      </button>
    </div>
  </aside>
}
