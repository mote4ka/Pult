import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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

type Browser = {
  select: (item: Picture) => void
  previews: Map<string, string>
}
const BrowserContext = createContext<Browser | null>(null)

// A turn may contain many separate strips. Keep one viewer for the turn,
// and separate the agent's deliveries from the images it inspected.
export function ImageBrowser({ steps = [], children }: { steps?: Step[], children: ReactNode }) {
  const parent = useContext(BrowserContext)
  if (parent) return children
  return <BrowserOwner steps={steps}>{children}</BrowserOwner>
}

function BrowserOwner({ steps, children }: { steps: Step[], children: ReactNode }) {
  const [selected, select] = useState<Picture>()
  const browser = useMemo<Browser>(() => ({ select, previews: new Map() }), [])
  const pictures = selected ? steps.filter(hasImage).filter(p => p.kind === selected.kind) : []
  const index = pictures.findIndex(p => p.image === selected?.image)
  const current = pictures[index]
  return <BrowserContext.Provider value={browser}>
    {children}
    {current && <ImageViewer
      item={{ name: current.detail || tr('View image'), thumbnail: browser.previews.get(current.image) }}
      agentImage={current.image} close={() => select(undefined)}
      navigation={pictures.length > 1 ? {
        index, count: pictures.length,
        move: direction => select(previous => {
          const from = pictures.findIndex(p => p.image === previous?.image)
          return from < 0 ? previous : pictures[(from + direction + pictures.length) % pictures.length]
        }),
      } : undefined} />}
  </BrowserContext.Provider>
}

function Thumbnail({ item }: {item: Picture}) {
  const button = useRef<HTMLButtonElement>(null)
  const [src, set] = useState<string | null>()
  const browser = useContext(BrowserContext)!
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

  useEffect(() => {
    if (!src) return
    browser.previews.set(item.image, src)
    return () => { browser.previews.delete(item.image) }
  }, [browser, item.image, src])

  return <button ref={button} type="button" className="agent-thumbnail" onClick={() => browser.select(item)}
    aria-label={name} title={src === null ? name + ' · ' + tr('Image preview unavailable.') : name}
    disabled={!src} aria-busy={src === undefined}>
    {src ? <img src={src} alt={name} onError={() => set(null)} /> : src === null && <ImageOff />}
  </button>
}

export function Gallery({ items }: { items: Picture[] }) {
  const sent = items[0]?.kind === 'image'
  const strip = <ImageBrowser steps={items}>
    <div className={'agent-gallery' + (sent ? ' agent-sent' : '')}>
      {items.map(item => <Thumbnail key={item.image} item={item} />)}
    </div>
  </ImageBrowser>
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
