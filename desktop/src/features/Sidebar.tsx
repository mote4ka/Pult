import { useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, ArrowDownToLine, CalendarDays, Check, ChevronDown, CircleHelp, Ellipsis,
  Cpu, Folder, FolderOpen, Globe, MessageSquare, Palette, PanelLeftClose, Pencil, Pin, PinOff, Plus, Search, Settings2, SquarePen, Users, X } from 'lucide-react'
import { Popup } from './Popup'
import mark from '../../mark.svg'
import type { Accounts } from './Usage'
import type { Conversation, Profile, Project, Snapshot } from '../ipc/workspace'
import { emptyChat } from '../state/routing'
import { useStreams } from '../state/streams'
import { available, daysLeft, until, useWorkspace } from '../state/workspace'
import type { Dialog } from './Dialogs'

const themes = [
  { id: 'standard', title: 'Стандартная' },
  { id: 'codex', title: 'Codex' },
  { id: 'claude', title: 'Claude Code' },
] as const
export type Theme = typeof themes[number]['id']
export function savedTheme(): Theme {
  return themes.find(t => t.id === localStorage.getItem('theme'))?.id ?? 'standard'
}

type Props = {
  local: boolean, openLocal: () => void,
  webActive: boolean, openWeb: () => void,
  accounts: Accounts, preferences: () => void, pick: (p: Profile) => void,
  drafts: Map<string, string>, data: Snapshot, now: Date, project: Project, chat?: Conversation | undefined, pool: boolean, theme: Theme,
  searching: boolean, showSearch: (value: boolean) => void,
  setTheme: (theme: Theme) => void, collapse: () => void, open: (dialog: Dialog) => void,
  showPool: () => void, showChat: () => void, create: (id: string) => void, locked: boolean,
}

export const titleOf = (chat: Conversation) => chat.title || 'Новый чат'

export function Sidebar({ local, openLocal, webActive, openWeb, accounts, preferences, pick, drafts, data, now, project, chat, pool, open, create, collapse, theme, setTheme, searching, showSearch, showPool, showChat, locked }: Props) {
  const { select, save, busy } = useWorkspace()
  const trigger = useRef<HTMLButtonElement>(null)
  const results = useRef<HTMLElement>(null)
  const mod = /mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'
  const [query, search] = useState('')
  const [archive, showArchive] = useState(false)
  const [menu, setMenu] = useState<{ chat: Conversation, top: number, left: number }>()
  const [palette, showPalette] = useState(false)
  const [expanded, expand] = useState<Record<string, boolean>>({})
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
  const matching = !searching ? [] : active.filter(c => [titleOf(c), data.projects.find(p => p.id === c.project)?.name].join(' ').toLocaleLowerCase().includes(term))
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
  function reset() { search(''); showSearch(false); showArchive(false); setMenu(undefined); showPalette(false) }
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.popup, [data-menu]')) { setMenu(undefined); showPalette(false) }
    }
    const keys = (e: KeyboardEvent) => {
      if (locked || busy || document.querySelector('dialog[open]')) return
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) {
        reset()
        if (searching) document.querySelector<HTMLTextAreaElement>('.compose textarea[aria-label="Сообщение"]')?.focus()
      }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', keys)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', keys) }
  }, [locked, busy, searching])

  function go(c: Conversation) {
    reset()
    expand(prev => ({ ...prev, [c.project]: true }))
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
    return <div key={c.id} className={`nav-row thread${isCurrent ? ' current' : ''}`}>
      <button className="plain entry" aria-current={isCurrent ? 'page' : undefined}
        onClick={() => go(c)} title={group + ' / ' + name}>
        {c.pinned && <MessageSquare />}<span className="truncate">{name}</span>
        {state && <span className={'thread-dot ' + state} aria-label={hint} title={hint} />}
      </button>
      <button className="icon reveal" data-menu aria-label={'Действия с чатом ' + name}
        onClick={e => {
          trigger.current = e.currentTarget
          const bounds = e.currentTarget.getBoundingClientRect()
          showPalette(false)
          setMenu({ chat: c, top: Math.min(bounds.bottom, window.innerHeight - 162), left: bounds.right - 194 })
        }}><Ellipsis /></button>
    </div>
  }
  function folder(p: Project) {
    const items = active.filter(c => c.project === p.id)
    const expandedNow = expanded[p.id] ?? p.id === project.id
    return <div key={p.id} className="folder-group">
      <div className={`nav-row folder${pool && p.id === project.id ? ' current' : ''}`}>
        <button className="plain entry" title={p.name} aria-expanded={expandedNow} onClick={() => {
          const same = p.id === project.id
          select(p.id)
          expand(prev => ({ ...prev, [p.id]: !same || !expandedNow }))
          if (!pool) showChat()
        }}>{expandedNow ? <FolderOpen /> : <Folder />}<span className="truncate">{p.name}</span></button>
        <button className="icon reveal" aria-label={'Новый чат в проекте ' + p.name} title="Новый чат"
          onClick={() => { expand(prev => ({ ...prev, [p.id]: true })); create(p.id) }}><SquarePen /></button>
      </div>
      {expandedNow && <div className="nested">{items.map(c => row(c, true))}</div>}
    </div>
  }
  return <aside inert={locked}>
    <div className="side-logo"><img src={mark} width={26} height={26} alt="" />Пульт
      <button className="icon ml-auto" aria-label="Скрыть панель" onClick={collapse}><PanelLeftClose /></button>
    </div>
    <div className="quick">
      <button className="plain" onClick={() => { reset(); expand(prev => ({ ...prev, [project.id]: true })); create(project.id) }}>
        <SquarePen />Новый чат<kbd>{mod} N</kbd></button>
      <button className="plain" onClick={() => { reset(); showSearch(true); document.getElementById('chat-search')?.focus() }}><Search />Поиск чатов<kbd>{mod} K</kbd></button>
      <button className="plain" aria-pressed={pool && !local && !webActive} onClick={() => { reset(); showPool() }}><Users />Аккаунты<span className="ml-auto">{data.profiles.length}</span></button>
      <button className="plain" aria-label="Перейти к Codex Web" aria-pressed={webActive} onClick={() => { reset(); openWeb() }}><Globe />Codex Web</button>
      <button className="plain" aria-pressed={local} onClick={() => { reset(); openLocal() }}><Cpu />Ollama и агенты</button>
    </div>
    {searching && <div className="side-search">
      <input autoFocus id="chat-search" placeholder="Чат, проект или профиль" onKeyDown={navigate} aria-label="Поиск чатов"
        value={query} onChange={e => search(e.target.value)} />
      <button className="icon" aria-label="Закрыть поиск" onClick={reset}><X /></button>
    </div>}
    <nav ref={results} onKeyDown={navigate} className="tree" aria-label="Чаты и проекты" onScroll={() => setMenu(undefined)}>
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
        {archived.map(c => <div key={c.id} className="nav-row">
          <span className="truncate">{titleOf(c)}</span>
          <button className="icon ml-auto" aria-label={'Восстановить ' + titleOf(c)} title="Восстановить"
            onClick={async () => { if (await save({ type: 'archiveChat', id: c.id, archived: false })) go(c) }}><ArchiveRestore /></button>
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
      <button className="icon" title="Настройки" aria-label="Настройки" onClick={() => {reset(); preferences()}}><Settings2 /></button>
      <button className="plain theme-toggle" data-menu aria-expanded={palette} onClick={e => {trigger.current = e.currentTarget; setMenu(undefined); showPalette(!palette)}}>
        <Palette />Оформление<ChevronDown className="ml-auto" /></button>
    </div>
    {palette && <Popup trigger={trigger} close={() => showPalette(false)} className="theme-options" label="Оформление">
      {themes.map(t => <button key={t.id} className="plain" aria-pressed={theme === t.id}
        onClick={() => { setTheme(t.id); showPalette(false); trigger.current?.focus() }}>
        <span className={'swatch ' + t.id} />{t.title}{theme === t.id && <Check className="ml-auto" />}
      </button>)}
    </Popup>}
    {menu && <Popup trigger={trigger} close={() => setMenu(undefined)} label="Действия с чатом" className="chat-options" style={{ top: menu.top, left: menu.left }}>
      <button className="plain" onClick={() => { trigger.current?.focus(); open({ kind: 'renameChat', chat: menu.chat }); setMenu(undefined) }}><Pencil />Переименовать</button>
      <button className="plain" onClick={() => { trigger.current?.focus(); void save({ type: 'pinChat', id: menu.chat.id, pinned: !menu.chat.pinned }); setMenu(undefined) }}>
        {menu.chat.pinned ? <PinOff /> : <Pin />}{menu.chat.pinned ? 'Открепить' : 'Закрепить'}
      </button>
      <button className="plain" disabled={status[menu.chat.id] === 'running'} onClick={() => { void save({ type: 'archiveChat', id: menu.chat.id, archived: true }); setMenu(undefined) }}><Archive />В архив</button>
    </Popup>}
  </aside>
}
