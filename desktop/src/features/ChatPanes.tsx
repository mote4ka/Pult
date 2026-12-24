import { createPortal } from 'react-dom'
import { useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import { Columns2, MessageSquare, Plus, X } from 'lucide-react'
import { tr } from '../i18n'
import type { Conversation } from '../ipc/workspace'
import { useStreams } from '../state/streams'
import { useAgents } from '../state/agents'
import type { ChatTabs, Placement } from '../state/chatTabs'
import { titleOf } from './Sidebar'
import './chat-panes.css'

type Props = {
  tabHost: HTMLDivElement | null,
  tabs: ChatTabs, chats: Conversation[], busy: boolean, newTab: (owner: Conversation) => void,
  menu: (event: MouseEvent, chat: Conversation) => void,
  children: (chat: Conversation, focused: boolean) => ReactNode,
}
type Drop = { index: number, position: Placement, overTab: boolean }

export function ChatPanes({ tabHost, tabs, chats, busy, newTab, menu, children }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef('')
  const [drop, preview] = useState<Drop>()
  const byId = new Map(chats.map(c => [c.id, c]))
  const status = useStreams(s => s.status)
  const tasks = useAgents(s => s.tasks)
  const multiple = tabs.panes.length > 1
  const canClose = multiple || (tabs.panes[0]?.tabs.length ?? 0) > 1

  useLayoutEffect(() => {
    const node = root.current
    if (!node || !tabHost) return
    node.querySelector<HTMLElement>('[data-focused=true]')?.scrollIntoView?.({ block:'nearest', inline:'nearest' })
    tabHost.querySelector<HTMLElement>('[data-focused=true]')?.scrollIntoView?.({ block:'nearest', inline:'nearest' })
    for (const tab of tabHost.querySelectorAll<HTMLElement>('.chat-tabs .chat-tab[data-active=true]')) {
      const strip = tab.closest<HTMLElement>('[role=tablist]')!
      const rect = tab.getBoundingClientRect()
      const box = strip.getBoundingClientRect()
      if (rect.left < box.left) strip.scrollLeft += rect.left - box.left
      else if (rect.right > box.right) strip.scrollLeft += rect.right - box.right
    }
  }, [tabHost, tabs.focus, tabs.panes])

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

  return <div ref={root} className={multiple ? 'panes paired' : 'panes'}>
    {tabs.panes.map((pane, index) => {
      const active = byId.get(pane.active)!
      const focused = pane.active === tabs.focus
      const hover = drop?.index === index ? drop : undefined
      const mark = hover?.overTab ? hover.position : undefined
      const placement = hover && !hover.overTab ? hover.position : undefined
      const focus = () => { if (!busy) tabs.select(pane.active) }
      return <section key={active.id} className="chat-pane" data-focused={focused}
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
            data-focused={focused} style={{ order:index }}>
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
                const current = pane.active === id
                const running = tasks.some(t => t.chat === id) || status[id] === 'running'
                const state = running ? 'running' : status[id] ?? (chat.interrupted ? 'failed' : undefined)
                return <div key={id} className="chat-tab" data-active={current} data-tab-index={i}
                  data-before={mark === i} data-after={mark === pane.tabs.length && i === pane.tabs.length - 1}
                  onContextMenu={e => menu(e, chat)} draggable={!busy}
                  onDragStart={e => {
                    drag.current = id
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('application/x-pult-chat', id)
                  }} onDragEnd={finish}>
                  <button className="plain" role="tab" disabled={busy} aria-selected={current} tabIndex={current ? 0 : -1}
                    aria-label={title} aria-controls={current ? 'pane-' + id : undefined}
                    title={title + ' · ' + tr('Drag to a pane edge to split')}
                    onClick={() => tabs.select(id)}
                    onKeyDown={e => {
                      if (e.key === 'Delete' && canClose) { e.preventDefault(); tabs.close(id); return }
                      const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
                      if (!step && e.key !== 'Home' && e.key !== 'End') return
                      e.preventDefault()
                      if (step && e.shiftKey) {
                        tabs.move(id, index, Math.max(0, i + (step > 0 ? 2 : -1)))
                        return
                      }
                      const next = e.key === 'Home' ? 0 : e.key === 'End' ? pane.tabs.length - 1
                        : (i + step + pane.tabs.length) % pane.tabs.length
                      tabs.select(pane.tabs[next]!)
                      requestAnimationFrame(() => tabHost.querySelector<HTMLElement>('[data-focused=true] [aria-selected=true]')?.focus())
                    }}>
                    {state ? <span className={'thread-dot ' + state} aria-hidden="true" /> : <MessageSquare />}
                    <span className="truncate">{title}</span>
                  </button>
                  {canClose && <button className="icon close-tab" tabIndex={-1} aria-label={tr('Close tab {0}', title)}
                    title={tr('Close tab')} disabled={busy} onClick={() => tabs.close(id)}><X /></button>}
                </div>
              })}
            </div>
            <button className="icon pane-new" disabled={busy} aria-label={tr('New chat tab')}
              title={tr('New chat tab')} onClick={() => newTab(active)}><Plus /></button>
            {multiple && pane.tabs.length > 1 && <button className="icon pane-split" disabled={busy}
              aria-label={tr('Split this pane')} title={tr('Split this pane')} onClick={() => tabs.split(index)}><Columns2 /></button>}
          </div>, tabHost)}
        <div role="tabpanel" className="pane-content" id={'pane-' + active.id} aria-label={titleOf(active)}
          onPointerDownCapture={focus} onFocusCapture={focus}>
          {children(active, focused)}
        </div>
        {placement !== undefined && <div className="tab-drop" data-side={typeof placement === 'number' ? 'center' : placement}>
          {typeof placement === 'number' ? tr('Move tab here') : tr('Open in a new pane')}
        </div>}
      </section>
    })}
  </div>
}
