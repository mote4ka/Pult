import { teamBusy, useTeams } from '../state/team'
import { createPortal } from 'react-dom'
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import { Columns2, Plus, X } from 'lucide-react'
import { tr } from '../i18n'
import type { Conversation } from '../ipc/workspace'
import { useStreams } from '../state/streams'
import { useAgents } from '../state/agents'
import { defaultWeight, type ChatTabs, type Placement } from '../state/chatTabs'
import { PaneDivider, paneMinimum } from './PaneDivider'
import { TabLabel } from './TabSettings'
import { titleOf } from './Sidebar'
import './chat-panes.css'

type Props = {
  tabHost: HTMLDivElement | null,
  tabs: ChatTabs, busy: boolean, newTab: (owner: Conversation) => void,
  menu: (event: MouseEvent, chat: Conversation) => void,
  children: (chat: Conversation, focused: boolean) => ReactNode,
}
type Drop = { index: number, position: Placement, overTab: boolean }

export function ChatPanes({ tabHost, tabs, busy, newTab, menu, children }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef('')
  const [drop, preview] = useState<Drop>()
  const byId = tabs.chats
  const titles = new Map<string, number>()
  const projects = new Set<string>()
  for (const pane of tabs.panes) {
    for (const id of pane.tabs) {
      const chat = byId.get(id)!
      const title = titleOf(chat)
      projects.add(chat.project)
      titles.set(title, (titles.get(title) ?? 0) + 1)
    }
  }
  const status = useStreams(s => s.status)
  const teams = useTeams(s => s.jobs)
  const tasks = useAgents(s => s.tasks)
  const multiple = tabs.panes.length > 1
  const [sizing, resize] = useState<{ panes:ChatTabs['panes'], widths:number[] }>()
  const widths = sizing?.panes === tabs.panes ? sizing.widths : undefined
  // Dragging a divider should not render all messages or move the focused pane.
  const bodies = useMemo(() => tabs.focus ? tabs.panes.map(p =>
    children(byId.get(p.active)!, p.active === tabs.focus)) : [], [children,byId,tabs.panes,tabs.focus])
  const stripLayout = JSON.stringify(tabs.panes.map(p => [p.active,p.tabs]))

  useLayoutEffect(() => {
    const node = root.current
    if (!node || !tabHost) return
    node.querySelector<HTMLElement>('[data-focused=true]')?.scrollIntoView?.({ block:'nearest', inline:'nearest' })
    tabHost.querySelector<HTMLElement>('[data-focused=true]')?.scrollIntoView?.({ block:'nearest', inline:'nearest' })
    function reveal(tab: HTMLElement) {
      const strip = tab.closest<HTMLElement>('[role=tablist]')!
      const rect = tab.getBoundingClientRect()
      const box = strip.getBoundingClientRect()
      if (rect.left < box.left) strip.scrollLeft += rect.left - box.left
      else if (rect.right > box.right) strip.scrollLeft += rect.right - box.right
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined :
      new ResizeObserver(entries => {
        for (const { target } of entries) {
          const tab = target.querySelector<HTMLElement>('.chat-tab[data-active=true]')
          if (tab) reveal(tab)
        }
      })
    for (const tab of tabHost.querySelectorAll<HTMLElement>('.chat-tab[data-active=true]')) {
      reveal(tab)
      observer?.observe(tab.parentElement!)
    }
    return () => observer?.disconnect()
  }, [tabHost, tabs.focus, stripLayout])

  // Both strips overflow together if the window cannot fit every chat.
  useLayoutEffect(() => {
    const node = root.current
    if (!node || !tabHost || !multiple) return
    const followContent = () => { if (node.scrollLeft !== tabHost.scrollLeft) tabHost.scrollLeft = node.scrollLeft }
    const followTabs = () => { if (node.scrollLeft !== tabHost.scrollLeft) node.scrollLeft = tabHost.scrollLeft }
    node.addEventListener('scroll',followContent)
    tabHost.addEventListener('scroll',followTabs)
    return () => {
      node.removeEventListener('scroll',followContent)
      tabHost.removeEventListener('scroll',followTabs)
    }
  },[tabHost,multiple])

  function finish() { drag.current = ''; preview(undefined) }

  function destination(e: DragEvent<HTMLElement>, index: number): Drop {
    const el = e.target as HTMLElement
    const tab = el.closest<HTMLElement>('[data-tab-index]')
    if (tab) {
      const rect = tab.getBoundingClientRect()
      return { index, position:Number(tab.dataset.tabIndex) + Number(e.clientX >= rect.left + rect.width / 2), overTab:true }
    }
    const box = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - box.left
    const edge = Math.min(110, box.width * .25)
    const bar = !!el.closest('.pane-bar')
    const position = !bar && x < edge ? 'left' : !bar && x > box.width - edge ? 'right' : tabs.panes[index]!.tabs.length
    return { index, position, overTab:bar }
  }

  function focusTab() {
    requestAnimationFrame(() => tabHost?.querySelector<HTMLElement>('[data-focused=true] [aria-selected=true]')?.focus())
  }

  return <div ref={root} hidden={!tabs.focus} className={multiple ? 'panes paired' : 'panes'}>
    {tabs.panes.map((pane, index) => {
      const active = byId.get(pane.active)!
      const focused = pane.active === tabs.focus
      const hover = drop?.index === index ? drop : undefined
      const mark = hover?.overTab ? hover.position : undefined
      const placement = hover && !hover.overTab ? hover.position : undefined
      const focus = () => { if (!busy) tabs.select(pane.active) }
      const size = { flexGrow:widths?.[index] ?? pane.weight ?? defaultWeight,
        minWidth:multiple ? 'min(100%, ' + paneMinimum + 'px)' : undefined }
      return <Fragment key={active.id}>
        {index > 0 && <PaneDivider index={index - 1} panes={tabs.panes} save={tabs.resize}
          preview={next => resize(next && { panes:tabs.panes, widths:next })} />}
        <section className="chat-pane" data-focused={focused} style={size}
          aria-label={tr('Chat pane {0}', index + 1)}
          onDragOver={e => {
            if (!drag.current || busy) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            const next = destination(e, index)
            if (hover?.position !== next.position || hover.overTab !== next.overTab) preview(next)
          }}
          onDragLeave={e => {
            if (drag.current && (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))) preview(undefined)
          }}
          onDrop={e => {
            if (!drag.current || busy) return
            e.preventDefault()
            const { position } = destination(e, index)
            tabs.move(drag.current, index, position)
            finish()
          }}>
          {tabHost && createPortal(
            <div className="pane-bar" role="group" aria-label={tr('Chat pane {0}', index + 1)}
              data-focused={focused} style={{ order:index, ...size }}>
              <div className="chat-tabs" role="tablist" aria-label={tr('Chat tabs')}
                onWheel={e => {
                  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
                  const strip = e.currentTarget
                  const before = strip.scrollLeft
                  strip.scrollLeft += e.deltaY
                  if (strip.scrollLeft === before) tabHost.scrollLeft += e.deltaY
                }}>
                {pane.tabs.map((id, i) => {
                  const chat = byId.get(id)!
                  const title = titleOf(chat)
                  const project = tabs.projects.get(chat.project)!.name
                  const label = (titles.get(title) ?? 0) > 1 ? project + ' / ' + title : title
                  const current = !!tabs.focus && pane.active === id
                  const running = teamBusy(teams[id]) || tasks.some(t => t.chat === id) || status[id] === 'running'
                  const state = running ? 'running' : status[id] ?? (chat.interrupted ? 'failed' : undefined)
                  return <div key={id} className="chat-tab" data-active={current} data-tab-index={i}
                    data-before={mark === i} data-after={mark === pane.tabs.length && i === pane.tabs.length - 1}
                    onContextMenu={e => menu(e, chat)} draggable={!busy}
                    onMouseDown={e => { if (e.button === 1) e.preventDefault() }}
                    onAuxClick={e => {
                      if (e.button !== 1 || busy) return
                      e.preventDefault()
                      tabs.close(id)
                    }}
                    onDragStart={e => {
                      drag.current = id
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('application/x-pult-chat', id)
                    }} onDragEnd={finish}>
                    <button className="plain tab-label" role="tab" disabled={busy} aria-selected={current}
                      tabIndex={current || (!tabs.focus && i === 0) ? 0 : -1}
                      aria-label={label} aria-description={project} aria-controls={current ? 'pane-' + id : undefined}
                      title={project + ' / ' + title + ' · ' + tr('Drag to a pane edge to split')}
                      onClick={() => tabs.select(id)}
                      onKeyDown={e => {
                        if (e.key === 'Delete') { e.preventDefault(); tabs.close(id); focusTab(); return }
                        const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
                        if (!step && e.key !== 'Home' && e.key !== 'End') return
                        e.preventDefault()
                        if (step && e.shiftKey) {
                          tabs.move(id, index, Math.max(0, i + (step > 0 ? 2 : -1)))
                          focusTab()
                          return
                        }
                        const next = e.key === 'Home' ? 0 : e.key === 'End' ? pane.tabs.length - 1
                          : (i + step + pane.tabs.length) % pane.tabs.length
                        tabs.select(pane.tabs[next]!)
                        focusTab()
                      }}>
                      <TabLabel title={title} id={chat.project} project={projects.size > 1 ? project : ''} status={state} />
                    </button>
                    <button className="icon close-tab" tabIndex={-1} aria-label={tr('Close tab {0}', label)}
                      title={tr('Close tab')} disabled={busy} onClick={() => tabs.close(id)}><X /></button>
                  </div>
                })}
              </div>
              <button className="icon pane-new" disabled={busy} aria-label={tr('New chat tab')}
                title={tr('New chat tab')} onClick={() => newTab(active)}><Plus /></button>
              {multiple && pane.tabs.length > 1 && <button className="icon pane-split" disabled={busy}
                aria-label={tr('Split this pane')} title={tr('Split this pane')} onClick={() => tabs.split(index)}><Columns2 /></button>}
            </div>, tabHost)}
          {tabs.focus && <div role="tabpanel" className="pane-content" id={'pane-' + active.id} aria-label={titleOf(active)}
            onPointerDownCapture={focus} onFocusCapture={focus}>
            {bodies[index]}
          </div>}
          {placement !== undefined && <div className="tab-drop" data-side={typeof placement === 'number' ? 'center' : placement}>
            {typeof placement === 'number' ? tr('Move tab here') : tr('Open in a new pane')}
          </div>}
        </section>
      </Fragment>
    })}
  </div>
}
