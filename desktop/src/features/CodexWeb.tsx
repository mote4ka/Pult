import { useLayoutEffect, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { Globe, House, MessageSquare, PanelLeftOpen, RefreshCw } from 'lucide-react'
import { WebChat, type Connection } from './WebChat'
import { tr } from '../i18n'

type Action = 'layout' | 'reload' | 'home' | 'device'
type Bounds = { x: number, y: number, width: number, height: number }

// A single native child can outlive the React tab. Serialize show/hide calls
// across remounts so a slow first load cannot cover the next chat.
let pending = Promise.resolve()
// The child keeps its location even if the user leaves mid-confirmation.
let devicePage = false
const useSite = create(() => ({ status: '' }))
function place(bounds: Bounds | null, action: Action = 'layout') {
  const task = pending.then(() => {
    const events = new Channel<string>()
    events.onmessage = status => useSite.setState({ status })
    return invoke<void>('codex_web', { bounds, action, events })
  })
  pending = task.catch(() => {})
  return task
}

export function CodexWeb({ collapsed, expand, back, connection }: {
  connection: Connection
  collapsed: boolean, expand: () => void, back: () => void,
}) {
  const slot = useRef<HTMLDivElement>(null)
  const request = useRef<(action: Action) => void>(() => {})
  const device = connection.login.device
  const verifying = !!device?.code && device.project === connection.project &&
    connection.profiles.some(p => p.id === device.profile)
  const [failed, fail] = useState(false)
  const status = useSite(s => s.status)
  const warning = status === 'popup' ? tr('The site requested another window. Stay in this tab and choose another sign-in method.')
    : status === 'blocked' ? tr('This destination is blocked.') : ''
  useLayoutEffect(() => {
    const host = slot.current!
    let previous = ''
    let deferred: Action = 'layout'
    let revision = 0
    function sync(action: Action = 'layout') {
      const rect = host.getBoundingClientRect()
      // Native children are above the DOM, including top-layer dialogs.
      const hidden = document.querySelector('dialog[open], .popup') || rect.width < 1 || rect.height < 1
      const bounds = hidden ? null : { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      if (action !== 'layout') deferred = action
      if (bounds && deferred !== 'layout') {
        action = deferred
        deferred = 'layout'
      }
      const key = JSON.stringify(bounds)
      if (action === 'layout' && key === previous) return
      previous = key
      const id = ++revision
      void place(bounds, action).then(() => {
        if (id === revision && bounds) fail(false)
      }).catch(() => {
        if (id === revision) fail(true)
      })
    }
    request.current = sync
    const layout = () => sync()
    const resize = new ResizeObserver(layout)
    resize.observe(host)
    const overlays = new MutationObserver(layout)
    overlays.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] })
    window.addEventListener('resize', layout)
    sync()
    return () => {
      revision++
      overlays.disconnect()
      resize.disconnect()
      window.removeEventListener('resize', layout)
      void place(null)
    }
  }, [])

  useLayoutEffect(() => {
    if (verifying !== devicePage) {
      devicePage = verifying
      request.current(verifying ? 'device' : 'home')
    }
  }, [verifying])

  return <main className="chat-page web-page">
    <header className="topline">
      {collapsed && <button className="icon" aria-label={tr('Show sidebar')} onClick={expand}><PanelLeftOpen /></button>}
      <Globe /><strong>Codex Web</strong>
      {!warning && <small className="truncate">{status}</small>}
      <div className="ml-auto flex items-center gap-1">
        <button className="icon" disabled={verifying} title={tr('Codex Web home')} aria-label={tr('Codex Web home')} onClick={() => request.current('home')}><House /></button>
        <button className="icon" title={tr('Reload page')} aria-label={tr('Reload page')} onClick={() => request.current('reload')}><RefreshCw /></button>
        <button className="plain" onClick={back}><MessageSquare />{tr('Chat')}</button>
      </div>
    </header>
    <WebChat {...connection} />
    {warning && <p className="warning" role="status">{warning}</p>}
    <div ref={slot} className="web-slot">
      {failed ? <div className="empty">
        <p role="alert">{tr('Could not open Codex Web inside Pult.')}</p>
        <button onClick={() => request.current(verifying ? 'device' : 'home')}>{tr('Retry')}</button>
      </div> : !status && <small>{tr('Loading Codex Web…')}</small>}
    </div>
  </main>
}
