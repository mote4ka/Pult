import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ChevronRight, ImageOff, Images } from 'lucide-react'
import type { Step, ToolAction } from '../ipc/workspace'
import { tr } from '../i18n'
import { ImageViewer } from './ImageViewer'

type Picture = ToolAction & { image: string }
export function hasImage(step: Step | undefined): step is Picture {
  return !!step && typeof step !== 'string' && (step.kind === 'view' || step.kind === 'image')
    && step.status === 'done' && !!step.image
}

function Thumbnail({ item }: {item: Picture}) {
  const button = useRef<HTMLButtonElement>(null)
  const [src, set] = useState<string | null>()
  const [open, show] = useState(false)
  const name = item.detail || tr('View image')
  useEffect(() => {
    let current = true
    const load = () => {
      void invoke<string>('agent_image', {id:item.image, large:false}).then(
        url => { if (current) set(url || null) },
        () => { if (current) set(null) })
    }
    // Closed steps and offscreen replies do not load image bytes.
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        observer?.disconnect()
        load()
      }
    }, { rootMargin:'120px' })
    if (observer) observer.observe(button.current!)
    else load()
    return () => { current = false; observer?.disconnect() }
  }, [item.image])

  return <>
    <button ref={button} type="button" className="agent-thumbnail" onClick={() => show(true)}
      aria-label={name} title={src === null ? name + ' · ' + tr('Image preview unavailable.') : name}
      disabled={!src} aria-busy={src === undefined}>
      {src ? <img src={src} alt={name} onError={() => set(null)} /> : src === null && <ImageOff />}
    </button>
    {open && src && <ImageViewer item={{ name, thumbnail:src }} agentImage={item.image} close={() => show(false)} />}
  </>
}

export function Gallery({ items }: { items: Picture[] }) {
  const sent = items[0]?.kind === 'image'
  const strip = <div className={'agent-gallery' + (sent ? ' agent-sent' : '')}>
    {items.map(item => <Thumbnail key={item.image} item={item} />)}
  </div>
  if (sent) return strip
  return <details className="tool-row agent-views" open>
    <summary><Images /><span>{tr('Viewed images · {0}', items.length)}</span><ChevronRight className="tool-caret" /></summary>
    {strip}
  </details>
}

export function SentImages({ steps = [], deliveries }: {steps?: Step[], deliveries?: [string, string][]}) {
  const images: Picture[] = deliveries?.map(([image, detail]) =>
    ({id:image, image, detail, kind:'image', status:'done'} as const))
    ?? steps.filter(hasImage).filter(s => s.kind === 'image')
  return images.length ? <Gallery items={images} /> : null
}
