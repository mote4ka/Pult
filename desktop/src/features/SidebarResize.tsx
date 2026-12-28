import { tr } from '../i18n'
import { useLayoutEffect, useRef, useState } from 'react'

const min = 204
const storage = 'sidebar-width'
const max = () => Math.max(min, Math.min(520, window.innerWidth - 536))
const clamp = (width: number, limit = max()) => Math.round(Math.max(min, Math.min(width, limit)))

function columnWidth(layout: HTMLElement) {
  // A tiled panel also has margins inside its grid column.
  return Math.round(parseFloat(getComputedStyle(layout).gridTemplateColumns)) || layout.querySelector('aside')!.offsetWidth
}

export function SidebarResize() {
  const grip = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number, start: number, x: number, limit: number, next: number } | null>(null)
  const [width, setWidth] = useState(min)
  function change(value: number | null, save: boolean) {
    const layout = grip.current!.parentElement!
    if (value === null) layout.style.removeProperty('--side-width')
    else layout.style.setProperty('--side-width', clamp(value) + 'px')
    if (save) {
      if (value === null) localStorage.removeItem(storage)
      else localStorage.setItem(storage, String(clamp(value)))
    }
    setWidth(value === null ? columnWidth(layout) : clamp(value))
  }
  function cancel(id?: number) {
    const handle = grip.current
    const from = drag.current
    if (!handle || !from || (id !== undefined && from.id !== id)) return
    drag.current = null
    handle.style.removeProperty('transform')
    delete handle.dataset.width
    if (handle.hasPointerCapture?.(from.id)) handle.releasePointerCapture(from.id)
  }
  useLayoutEffect(() => {
    const resize = () => {
      cancel()
      const saved = Number(localStorage.getItem(storage))
      change(Number.isFinite(saved) && saved > 0 ? saved : null, false)
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  return <div ref={grip} className="sidebar-resize" role="separator" aria-orientation="vertical"
    aria-label={tr("Sidebar width")} aria-valuenow={width} aria-valuemin={min} aria-valuemax={max()}
    title={tr("Drag to resize. Double-click to reset the width.")} tabIndex={0}
    onDoubleClick={() => change(null, true)}
    onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary || drag.current) return
      const start = columnWidth(e.currentTarget.parentElement!)
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { id: e.pointerId, start, x: e.clientX, limit: max(), next: start }
    }}
    onPointerMove={e => {
      const from = drag.current
      if (!from || from.id !== e.pointerId) return
      const next = clamp(from.start + e.clientX - from.x, from.limit)
      if (next === from.next) return
      // Only move the guide. Reflowing all open conversations per event is costly.
      from.next = next
      e.currentTarget.style.transform = `translateX(${next - from.start}px)`
      e.currentTarget.dataset.width = String(next)
    }}
    onPointerUp={e => {
      const from = drag.current
      if (!from || from.id !== e.pointerId) return
      cancel(e.pointerId)
      if (from.x !== e.clientX) change(from.start + e.clientX - from.x, true)
    }}
    onPointerCancel={e => cancel(e.pointerId)}
    onLostPointerCapture={e => cancel(e.pointerId)}
    onKeyDown={e => {
      if (e.key === 'Escape') cancel()
      if (drag.current) return
      const step = e.shiftKey ? 40 : 10
      const sizes: Record<string, number | null> = {
        ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max(), Enter: null,
      }
      const next = sizes[e.key]
      if (next !== undefined) { e.preventDefault(); change(next, true) }
    }}
  />
}
