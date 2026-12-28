import { useLayoutEffect, useRef, useState } from 'react'
import { tr } from '../i18n'
import { defaultWeight, type Pane } from '../state/chatTabs'

export const paneMinimum = 280

export function resizePair(widths: number[], index: number, delta: number) {
  const left = widths[index]!, right = widths[index + 1]!
  const pair = left + right
  if (pair < 2 * paneMinimum) return
  const width = Math.max(paneMinimum, Math.min(pair - paneMinimum, left + delta))
  // CSS can clamp the displayed panes without changing the saved proportions.
  if (width === left) return
  const next = widths.slice()
  next[index] = width
  next[index + 1] = pair - width
  return next
}

type Drag = { id: number, start: number, widths: number[], panes: Pane[] }

export function PaneDivider({ panes, index, preview, save }: {
  panes: Pane[], index: number, preview: (widths?: number[]) => void, save: (widths: number[]) => void
}) {
  const grip = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [percent, setPercent] = useState(50)
  function measure() {
    return Array.from(grip.current!.parentElement!.querySelectorAll<HTMLElement>(':scope > .chat-pane'),
      node => node.getBoundingClientRect().width)
  }
  useLayoutEffect(() => {
    const node = grip.current!
    const before = node.previousElementSibling!
    const after = node.nextElementSibling!
    const update = () => {
      const left = before.getBoundingClientRect().width
      const total = left + after.getBoundingClientRect().width
      if (total) setPercent(Math.round(left / total * 100))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(before)
    observer.observe(after)
    return () => observer.disconnect()
  }, [panes, index])

  function finish(id: number, x?: number) {
    const from = drag.current
    if (!from || id !== from.id) return
    drag.current = null
    preview()
    if (x === undefined || from.panes !== panes) return
    const next = resizePair(from.widths, index, x - from.start)
    if (next) save(next)
  }

  function adjust(key: string, step = 10) {
    const widths = measure()
    const l = widths[index]!, r = widths[index + 1]!
    const shifts: Record<string,number> = {
      ArrowLeft:-step, ArrowRight:step, Home:-l, End:r, Enter:(r-l)/2,
    }
    if (!Object.hasOwn(shifts,key)) return false
    const next = resizePair(widths,index,shifts[key]!)
    if (next) save(next)
    else if (key === 'Enter' && l === r) {
      // Both panes may be at their minimum. Equalize just this pair for later.
      const weights = panes.map(p => p.weight ?? defaultWeight)
      const half = (weights[index]! + weights[index + 1]!) / 2
      weights[index] = weights[index + 1] = half
      save(weights)
    }
    return true
  }
  return <div ref={grip} className="pane-divider" role="separator" aria-orientation="vertical"
    aria-label={tr('Resize chat panes {0} and {1}',index+1,index+2)}
    aria-controls={'pane-' + panes[index]!.active} aria-valuenow={percent} tabIndex={0}
    title={tr('Drag or use arrow keys to resize. Double-click to equalize.')}
    onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary || drag.current) return
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { id:e.pointerId, start:e.clientX, widths:measure(), panes }
    }}
    onPointerMove={e => {
      const from = drag.current
      if (from && from.id === e.pointerId && from.panes === panes)
        preview(resizePair(from.widths, index, e.clientX - from.start))
    }}
    onPointerUp={e => finish(e.pointerId, e.clientX)}
    onPointerCancel={e => finish(e.pointerId)}
    onLostPointerCapture={e => finish(e.pointerId)}
    onDoubleClick={() => adjust('Enter')}
    onKeyDown={e => {
      if (drag.current && e.key === 'Escape') finish(drag.current.id)
      else if (!drag.current && adjust(e.key, e.shiftKey ? 40 : 10)) e.preventDefault()
    }}
  />
}
