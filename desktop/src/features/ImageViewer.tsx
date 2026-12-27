import { invoke } from '@tauri-apps/api/core'
import { Maximize, Minus, Plus, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { tr } from '../i18n'
import type { FilePreview } from '../state/attachments'

export function ImageViewer({ item, turn, agentImage, close }: { item: FilePreview, turn?: number, agentImage?: string, close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number, x: number, y: number } | null>(null)
  const [src, setSrc] = useState(item.data ?? item.thumbnail)
  const [natural, measure] = useState({ w: 0, h: 0 })
  const [bounds, resize] = useState({ w: 0, h: 0 })
  const [zoom, setZoom] = useState<number | null>(null)
  const fit = natural.w && bounds.w ? Math.min(bounds.w / natural.w, bounds.h / natural.h) : 1
  const scale = zoom ?? fit
  const max = Math.max(8, fit * 2)
  const min = Math.min(.25, fit)
  const center = useRef({ x: .5, y: .5 })

  useLayoutEffect(() => {
    const box = dialog.current!
    const area = stage.current!
    box.showModal()
    const update = () => resize({ w: area.clientWidth, h: area.clientHeight })
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(area)
    return () => { observer?.disconnect(); box.close() }
  }, [])

  useEffect(() => {
    if (item.data || (!agentImage && !(turn && item.key))) return
    let current = true
    const request = agentImage ? invoke<string>('agent_image', { id:agentImage, large:true })
      : invoke<string>('preview_image', { turn, key: item.key })
    void request.then(url => {
      if (current) setSrc(url)
    }).catch(() => { /* Keep the thumbnail if the large preview is unavailable. */ })
    return () => { current = false }
  }, [turn, item.key, item.data, agentImage])

  function adjust(next: number | null) {
    const area = stage.current!
    center.current = next === null ? { x: .5, y: .5 } : {
      x: (area.scrollLeft + area.clientWidth / 2) / (area.scrollWidth || 1),
      y: (area.scrollTop + area.clientHeight / 2) / (area.scrollHeight || 1),
    }
    setZoom(next === null ? null : Math.max(min, Math.min(max, next)))
  }
  useLayoutEffect(() => {
    const area = stage.current!
    area.scrollLeft = center.current.x * area.scrollWidth - area.clientWidth / 2
    area.scrollTop = center.current.y * area.scrollHeight - area.clientHeight / 2
  }, [scale, natural, bounds])

  return <dialog ref={dialog} className="image-viewer" aria-label={item.name} onCancel={close}
    onClick={e => { if (e.target === e.currentTarget) close() }}
    onKeyDown={e => {
      if (e.key === '+' || e.key === '=') adjust(scale * 1.25)
      else if (e.key === '-') adjust(scale / 1.25)
      else if (e.key === '0') adjust(null)
      else return
      e.preventDefault()
    }}>
    <div className="image-toolbar">
      <span className="truncate" title={item.name}>{item.name}</span>
      <button type="button" aria-label={tr('Zoom out')} disabled={scale <= min} onClick={() => adjust(scale / 1.25)}><Minus /></button>
      <button type="button" title={tr('Actual size')} aria-label={tr('Actual size')} onClick={() => adjust(1)}>
        {Math.round(scale * 100)}%
      </button>
      <button type="button" aria-label={tr('Zoom in')} disabled={scale >= max} onClick={() => adjust(scale * 1.25)}><Plus /></button>
      <button type="button" aria-label={tr('Fit to window')} title={tr('Fit to window')} aria-pressed={zoom === null}
        onClick={() => adjust(null)}><Maximize /></button>
      <button type="button" aria-label={tr('Close')} onClick={close}><X /></button>
    </div>
    <div className="image-stage" ref={stage}
      onClick={e => { if (e.target === e.currentTarget) close() }}
      onDoubleClick={() => adjust(zoom === null ? Math.max(fit * 2, 1) : null)}
      onWheel={e => {
        if (e.deltaY && !e.ctrlKey && !e.metaKey) adjust(scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15))
      }}>
      <img src={src} alt={item.name} draggable={false}
        style={natural.w ? { width: natural.w * scale, height: natural.h * scale, cursor: scale > fit ? 'grab' : 'zoom-in' } : undefined}
        onLoad={e => {
          measure({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
          adjust(null)
        }}
        onError={() => { if (src !== item.thumbnail) setSrc(item.thumbnail) }}
        onPointerDown={e => {
          if (e.button || scale <= fit) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { id: e.pointerId, x: e.clientX + stage.current!.scrollLeft, y: e.clientY + stage.current!.scrollTop }
        }}
        onPointerMove={e => {
          const start = drag.current
          if (start?.id !== e.pointerId) return
          stage.current!.scrollLeft = start.x - e.clientX
          stage.current!.scrollTop = start.y - e.clientY
        }}
        onLostPointerCapture={() => { drag.current = null }} />
    </div>
  </dialog>
}
