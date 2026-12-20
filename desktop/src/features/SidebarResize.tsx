import { tr } from '../i18n'
import { useLayoutEffect, useRef, useState } from 'react'

const min = 204
const storage = 'sidebar-width'
const max = () => Math.max(min, Math.min(520, window.innerWidth - 536))
const clamp = (width: number) => Math.round(Math.max(min, Math.min(width, max())))

function columnWidth(layout: HTMLElement) {
  // A tiled panel also has margins inside its grid column.
  return Math.round(parseFloat(getComputedStyle(layout).gridTemplateColumns)) || layout.querySelector('aside')!.offsetWidth
}

export function SidebarResize() {
  const grip = useRef<HTMLDivElement>(null)
  const drag = useRef<{ start: number, x: number } | null>(null)
  const [width, setWidth] = useState(min)
  function change(value: number | null, save: boolean) {
    const layout = grip.current!.parentElement!
    if (value === null) {
      layout.style.removeProperty('--side-width')
      localStorage.removeItem(storage)
    } else {
      layout.style.setProperty('--side-width', clamp(value) + 'px')
      if (save) localStorage.setItem(storage, String(clamp(value)))
    }
    setWidth(columnWidth(layout))
  }
  useLayoutEffect(() => {
    const resize = () => {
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
      if (e.button !== 0 || !e.isPrimary) return
      const start = columnWidth(e.currentTarget.parentElement!)
      drag.current = { start, x: e.clientX }
      e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onPointerMove={e => {
      if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
        change(drag.current.start + e.clientX - drag.current.x, false)
      }
    }}
    onPointerUp={e => {
      const from = drag.current
      if (from && from.x !== e.clientX) change(from.start + e.clientX - from.x, true)
      drag.current = null
    }}
    onLostPointerCapture={() => { drag.current = null }}
    onKeyDown={e => {
      const step = e.shiftKey ? 40 : 10
      const sizes: Record<string, number | null> = {
        ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max(), Enter: null,
      }
      const next = sizes[e.key]
      if (next !== undefined) { e.preventDefault(); change(next, true) }
    }}
  />
}
