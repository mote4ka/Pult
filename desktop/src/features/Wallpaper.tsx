import { tr, useLanguage } from '../i18n'
import { memo, useEffect, useRef, useState } from 'react'
import { defaults } from '../state/appearance'
import { wallpaperUrl } from '../state/wallpaper'
import { readMedia } from '../state/themeMedia'
import type { SavedTheme } from '../state/themes'

function Still({ url }: { url: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const img = new Image()
    const canvas = ref.current!
    img.onload = () => {
      const ratio = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight))
      canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio))
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
      img.removeAttribute('src')
    }
    img.src = url
    return () => { img.onload = null; img.removeAttribute('src') }
  }, [url])
  return <canvas ref={ref} />
}

function Video({ url, play }: { url: string, play: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current!
    if (play) void video.play().catch(() => { /* Keep the first frame if autoplay is unavailable. */ })
    else video.pause()
    return () => video.pause()
  }, [url, play])
  return <video src={url} ref={ref} muted playsInline loop preload="auto" />
}

export const Wallpaper = memo(function Wallpaper({ theme, motion }: { theme: SavedTheme, motion: boolean }) {
  useLanguage()
  const { media, file } = theme
  const [local, setLocal] = useState<{ id?: string, file?: Blob, type: string, url: string, moving: boolean }>()
  const [failed, setFailed] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    if (!media && !file) return
    const update = () => setVisible(!document.hidden)
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [media, file])
  useEffect(() => {
    let cancelled = false
    let url = ''
    setFailed(false)
    setLocal(undefined)
    if (!media && !file) return
    void (file ? Promise.resolve(file) : readMedia(media!)).then(async blob => {
      const header = new Uint8Array(await blob.slice(0, 64).arrayBuffer())
      const moving = blob.type === 'image/gif' ||
        blob.type === 'image/webp' && !!(header[20]! & 2) && String.fromCharCode(...header.slice(12, 16)) === 'VP8X' ||
        blob.type === 'image/png' && String.fromCharCode(...header).includes('acTL')
      if (cancelled) return
      url = URL.createObjectURL(blob)
      setLocal({ id: media, file, url, type: blob.type, moving })
    }).catch(() => { if (!cancelled) setFailed(true) })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [media, file])
  const a = { ...defaults, ...theme.look }
  const current = local?.id === media && local?.file === file ? local : undefined
  const url = current?.url ?? (media || file ? '' : wallpaperUrl(theme))
  if (failed) return <small role="status" className="wallpaper-error">{tr("Background unavailable. Choose the file again in theme settings.")}</small>
  if (!url) return null
  const animate = visible && motion
  const dynamic = current?.moving
  return <div className="wallpaper" aria-hidden="true" style={{
    opacity: 1 - a.veil / 100, objectFit: a.fit, objectPosition: a.positionX + '% ' + a.positionY + '%',
  }} onErrorCapture={() => setFailed(true)}>
    {current?.type.startsWith('video/') ? <Video url={url} play={animate} /> :
      dynamic && !animate ? <Still url={url} /> : <img alt="" src={url} data-moving={dynamic || undefined} />}
  </div>
})
