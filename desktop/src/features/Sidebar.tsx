import { useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, ArrowDownToLine, CalendarDays, CircleHelp, Ellipsis,
  Folder, FolderOpen, FolderPlus, MessageSquare, PanelLeftClose, Pencil, Trash2, Plus, Search, Settings2, SquarePen, Users, X } from 'lucide-react'
import { useMenu } from './ContextMenu'
import { useWorkspaceMenus } from './WorkspaceMenus'
import type { Accounts } from './Usage'
import type { Conversation, Profile, Project, Snapshot } from '../ipc/workspace'
import { emptyChat } from '../state/routing'
import { useStreams } from '../state/streams'
import { available, daysLeft, until, useWorkspace } from '../state/workspace'
import type { Dialog } from './Dialogs'

type Props = {
  accounts: Accounts, preferences: () => void, pick: (p: Profile) => void,
  drafts: Map<string, string>, data: Snapshot, now: Date, project: Project, chat?: Conversation | undefined, pool: boolean,
  searching: boolean, showSearch: (value: boolean) => void,
  collapse: () => void, open: (dialog: Dialog) => void,
  showPool: () => void, showChat: () => void, create: (id: string, group?: string) => void, locked: boolean,
}

export const titleOf = (chat: Conversation) => chat.title || 'Новый чат'

export function Sidebar({ accounts, preferences, pick, drafts, data, now, project, chat, pool, open, create, collapse, searching, showSearch, showPool, showChat, locked }: Props) {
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
  const status = useStreams(s => s.status)
  const active = data.chats.filter(c => !c.archived && (
    (!pool && chat?.id === c.id) || status[c.id] || !emptyChat(c, drafts)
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
        if (searching) document.querySelector<HTMLTextAreaElement>('.compose textarea[aria-label="Сообщение"]')?.focus()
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
    const isCurrent = !pool && chat?.id === c.id &&
      (searching || (c.pinned ? !nested : nested === (expanded[c.project] ?? true)))
    const state = status[c.id]
    const hint = state === 'running' ? 'Готовится ответ' : state === 'failed' ? 'Ответ прерван' : 'Новый ответ'
    const name = titleOf(c)
    const group = data.projects.find(p => p.id === c.project)?.name ?? ''
    return <div key={c.id} onContextMenu={e => chatMenu(e, c)} className={`nav-row thread${isCurrent ? ' current' : ''}`}>
      <button className="plain entry" aria-current={isCurrent ? 'page' : undefined}
        onClick={() => go(c)} title={group + ' / ' + name}>
        {c.pinned && <MessageSquare />}<span className="truncate">{name}</span>
        {state && <span className={'thread-dot ' + state} aria-label={hint} title={hint} />}
      </button>
      <button className="icon reveal" data-menu aria-label={'Действия с чатом ' + name}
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
        <button className="icon reveal second" aria-label={'Новая папка чатов в проекте ' + p.name} title="Новая папка чатов" onClick={() => {
          expand(prev => ({ ...prev, [p.id]: true }))
          open({ kind: 'newGroup', project: p.id })
        }}><FolderPlus /></button>
        <button className="icon reveal" aria-label={'Новый чат в проекте ' + p.name} title="Новый чат"
          onClick={() => { expand(prev => ({ ...prev, [p.id]: true })); create(p.id) }}><SquarePen /></button>
      </div>
      {expandedNow && <div className="nested">
        {p.groups?.map(group => {
          const children = items.filter(c => c.group === group.id)
          return <div key={group.id} className="chat-folder">
            <div className="nav-row" onContextMenu={e => menu(e, 'Действия с папкой', [
              { text: 'Новый чат', icon: SquarePen, run: () => { fold(prev => ({ ...prev, [group.id]: false })); create(p.id, group.id) } },
              { text: 'Переименовать', icon: Pencil, run: () => open({ kind: 'renameGroup', group }) },
              { text: 'Удалить папку', icon: Trash2, danger: true, separate: true, run: () => open({ kind: 'renameGroup', group, remove: true }) },
            ])}>
              <button className="plain entry" aria-expanded={!folded[group.id]} title={group.name}
                onClick={() => fold(prev => ({ ...prev, [group.id]: !prev[group.id] }))}>
                {folded[group.id] ? <Folder /> : <FolderOpen />}<span className="truncate">{group.name}</span><small>{children.length}</small>
              </button>
              <button className="icon reveal second" title="Изменить папку" aria-label={'Изменить папку ' + group.name}
                onClick={() => open({ kind: 'renameGroup', group })}><Ellipsis /></button>
              <button className="icon reveal" title="Новый чат в папке" aria-label={'Новый чат в папке ' + group.name}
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
    <div className="side-logo"><svg className="brand-mark" aria-hidden="true" width="26" height="26" viewBox="0 0 32 32">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="var(--accent)" />
      <path d="M7.5 22 12 10 M14 24 20 8 M21.5 21 25.5 11" stroke="var(--on-accent)" strokeWidth="2.7" strokeLinecap="round" />
    </svg>Pult
      <button className="icon ml-auto" aria-label="Скрыть панель" onClick={collapse}><PanelLeftClose /></button>
    </div>
    <div className="quick">
      <button className="plain" onClick={() => { reset(); expand(prev => ({ ...prev, [project.id]: true })); create(project.id) }}>
        <SquarePen />Новый чат<kbd>{mod} N</kbd></button>
      <button className="plain" onClick={() => { reset(); showSearch(true); document.getElementById('chat-search')?.focus() }}><Search />Поиск чатов<kbd>{mod} K</kbd></button>
      <button className="plain" aria-pressed={pool} onClick={() => { reset(); showPool() }}><Users />Аккаунты<span className="ml-auto">{data.profiles.length}</span></button>
    </div>
    {searching && <div className="side-search">
      <input autoFocus id="chat-search" placeholder="Чат, проект или профиль" onKeyDown={navigate} aria-label="Поиск чатов"
        value={query} onChange={e => search(e.target.value)} />
      <button className="icon" aria-label="Закрыть поиск" onClick={reset}><X /></button>
    </div>}
    <nav ref={results} onKeyDown={navigate} className="tree" aria-label="Чаты и проекты">
      {searching ? <>
        {candidates.length > 0 && <>
          <h3>Профили · {project.name}</h3>
          {candidates.map(p => <div key={p.id} className="nav-row">
            <button type="button" className="plain entry" aria-label={'Выбрать профиль ' + p.name}
              onClick={() => { reset(); showChat(); pick(p) }}>
              <Users /><span className="truncate">{p.name}</span>
            </button>
          </div>)}
        </>}
        {matching.length > 0 && <><h3>Чаты</h3>{matching.map(c => row(c))}</>}
        {!matching.length && !candidates.length && <small className="empty-search">Ничего не найдено</small>}
      </> : archive ? <>
        <div className="side-heading"><h3>Архив</h3><button className="icon ml-auto" aria-label="Закрыть архив" onClick={reset}><X /></button></div>
        {archived.map(c => <div key={c.id} className="nav-row" onContextMenu={e => chatMenu(e, c, () => go(c))}>
          <span className="truncate">{titleOf(c)}</span>
          <button className="icon ml-auto" aria-label={'Восстановить ' + titleOf(c)} title="Восстановить"
            onClick={async () => { if (await save({ type: 'archiveChat', id: c.id, archived: false })) go(c) }}><ArchiveRestore /></button>
          <button className="icon" aria-label={'Удалить чат ' + titleOf(c)} title="Удалить чат"
            onClick={() => open({ kind: 'deleteChat', chat: c })}><Trash2 /></button>
        </div>)}
        {!archived.length && <small className="empty-search">Архив пуст</small>}
      </> : <>
        {pinned.length > 0 && <><h3>Закреплённые</h3>{pinned.map(c => row(c))}</>}
        <div className="side-heading"><h3>Проекты</h3>
          <button className="icon ml-auto" aria-label="Новый проект" title="Новый проект" onClick={() => open({ kind: 'newProject' })}><Plus /></button>
        </div>
        {data.projects.map(folder)}
        {recent.length > 0 && <><h3>Недавние</h3>{recent.slice(0, 15).map(c => row(c))}</>}
      </>}
    </nav>
    {dates.length > 0 && !searching && !archive && <section className="upcoming" aria-label="Ближайшие даты">
      {dates.map(p => <button className="plain" key={p.id} onClick={() => open({ kind: 'subscription', profile: p })}>
        <CalendarDays /><span className="min-w-0"><span className="block truncate">{p.name}</span>
          <small>{until(p.eventDate!, now)} · {p.eventKind === 'end' ? 'окончание' : 'продление'}</small></span>
      </button>)}
    </section>}
    <div className="side-bottom">
      <button className="plain" onClick={() => {reset(); showArchive(true)}}><Archive />Архив</button>
      <button className="icon" title="Импорт истории" aria-label="Импорт истории" disabled={data.imported} onClick={() => open({ kind: 'import' })}><ArrowDownToLine /></button>
      <button className="icon" title="О приложении" aria-label="О приложении" onClick={() => open({ kind: 'about' })}><CircleHelp /></button>
      <button className="plain preferences-link" aria-label="Настройки" onClick={() => {reset(); preferences()}}>
        <Settings2 />Настройки<kbd className="ml-auto">{mod} ,</kbd>
      </button>
    </div>
  </aside>
}
