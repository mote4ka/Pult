import { memo, useEffect, useRef } from 'react'
import { measureDrifts, snowSurfaces } from './snowdrifts'
import type { Point, Flake, Snowdrift } from './snowdrifts'

const turn = Math.PI * 2

// Measure distance to the whole stroke so a quick swipe cannot skip over flakes.
export function scatter(flakes: Flake[], from: Point, to: Point) {
  const dx = to.x - from.x, dy = to.y - from.y
  const length = Math.hypot(dx, dy)
  if (!length) return
  const radius = 44
  const left = Math.min(from.x,to.x) - radius, right = Math.max(from.x,to.x) + radius
  const top = Math.min(from.y,to.y) - radius, bottom = Math.max(from.y,to.y) + radius
  for (const f of flakes) {
    if (f.x < left || f.x > right || f.y < top || f.y > bottom) continue
    const along = ((f.x - from.x) * dx + (f.y - from.y) * dy) / (length * length)
    const t = Math.max(0, Math.min(1, along))
    const x = f.x - from.x - dx * t, y = f.y - from.y - dy * t
    const square = x*x + y*y
    if (square >= radius*radius) continue
    const distance = Math.sqrt(square)
    const push = Math.min(290, length * 5) * (1 - distance / radius) * (.65 + f.depth * .5)
    f.vx += push * (x / Math.max(distance, 1) + dx / length * .56)
    f.vy += push * (y / Math.max(distance, 1) + dy / length * .56)
    const limit = Math.max(1, Math.hypot(f.vx, f.vy) / 425)
    f.vx /= limit
    f.vy /= limit
  }
}

export function fall(f: Flake, dt: number, width: number, height: number, drifts: Snowdrift[] = [], drag = Math.exp(-3.3 * dt)) {
  const before = f.y
  f.vx *= drag
  f.vy *= drag
  f.phase += dt * (.55 + f.depth)
  f.x += (f.vx + 5 + Math.sin(f.phase) * (7 + 11 * f.depth)) * dt
  f.y += (f.vy + 22 + 48 * f.depth) * dt
  let landed = f.y > height + 8
  if (!landed && before < f.y) {
    for (const drift of drifts) {
      if (drift !== f.source && drift.catchFlake(f.x, before, f.y, f.depth)) {
        landed = true
        break
      }
    }
  }
  if (landed) {
    if (f.source) return false
    f.y = -8
    f.x = Math.random() * width
    f.vx = f.vy = 0
  }
  if (f.x < -8) f.x = width + 8
  if (f.x > width + 8) f.x = -8
  return true
}

// Most flakes are dots. Batch them by opacity instead of issuing hundreds
// of separate fills. Only the larger six-point flakes need stroke paths.
function draw(ctx: CanvasRenderingContext2D, layers: Flake[][]) {
  for (let i = 0; i < 6; i++) {
    const layer = layers[i]!
    if (!layer.length) continue
    ctx.globalAlpha = .26 + (i + .5) * .55 * .91 / 6
    ctx.beginPath()
    for (const f of layer) {
      const radius = .55 + f.depth * 1.32
      ctx.moveTo(f.x + radius, f.y)
      ctx.arc(f.x, f.y, radius, 0, turn)
    }
    ctx.fill()
    layer.length = 0
  }
  const stars = layers[6]!
  if (!stars.length) return
  ctx.globalAlpha = .8
  ctx.beginPath()
  for (const f of stars) {
    const radius = 2.8 + (f.depth - .91) * 22
    for (let i = 0; i < 6; i++) {
      const angle = f.phase * .45 + turn * i / 6
      const x = Math.cos(angle) * radius, y = Math.sin(angle) * radius
      ctx.moveTo(f.x, f.y)
      ctx.lineTo(f.x + x, f.y + y)
      ctx.moveTo(f.x + .76 * x - .24 * y, f.y + .76 * y + .24 * x)
      ctx.lineTo(f.x + .52 * x, f.y + .52 * y)
      ctx.lineTo(f.x + .76 * x + .24 * y, f.y + .76 * y - .24 * x)
    }
  }
  ctx.stroke()
  stars.length = 0
}

export const Snowfall = memo(function Snowfall({ light }: { light: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let width = 0, height = 0, frame = 0, last = 0
    let ratio = 0
    const flakes: Flake[] = []
    const loose: Flake[] = []
    const layers = Array.from({length:7}, () => [] as Flake[])
    const queue = (f: Flake) => layers[f.depth >= .91 ? 6 : Math.floor(f.depth * 6 / .91)]!.push(f)
    let nodes: ReturnType<typeof snowSurfaces> | undefined
    const cache = new WeakMap<Element, Snowdrift>()
    let drifts: Snowdrift[] = []
    let dirty = true
    const invalidate = (records?: MutationRecord[]) => {
      if (records?.some(r => r.type === 'childList' || r.attributeName === 'class' || r.attributeName === 'aria-pressed')) nodes = undefined
      dirty = true
    }
    let previous: PointerEvent | undefined
    const scroll = () => {
      previous = undefined
      invalidate()
    }

    // Resize and paint in the same frame. Setting either canvas dimension
    // clears the bitmap, even during a drag with many resize events per frame.
    const resize = (w: number, h: number, scale: number) => {
      if (width === w && height === h && ratio === scale) return
      previous = undefined
      if (width !== w || height !== h) {
        dirty = true
        const count = Math.min(440, Math.ceil(w * h / 5300))
        if (flakes.length > count) flakes.length = count
        // Preserve the relative positions, motion and rotation of existing snow.
        if (width && height) {
          for (const f of [...flakes, ...loose]) {
            f.x *= w / width
            f.y *= h / height
          }
        }
        while (flakes.length < count) {
          flakes.push({
            x: Math.random() * w, y: Math.random() * h, vx: 0, vy: 0,
            depth: Math.random(), phase: Math.random() * turn,
          })
        }
        width = w
        height = h
      }
      ratio = scale
      const pixelsX = Math.max(1, Math.round(width * ratio))
      const pixelsY = Math.max(1, Math.round(height * ratio))
      if (canvas.width !== pixelsX) canvas.width = pixelsX
      if (canvas.height !== pixelsY) canvas.height = pixelsY
      ctx.setTransform(pixelsX / width, 0, 0, pixelsY / height, 0, 0)
      ctx.fillStyle = ctx.strokeStyle = light ? '#7394bd' : '#f0f8ff'
      ctx.lineCap = 'round'
      ctx.lineWidth = .85
    }
    const move = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('dialog, .popup')) {
        previous = undefined
        return
      }
      const start = previous && previous.pointerId === event.pointerId && event.timeStamp - previous.timeStamp < 150
        ? previous : event
      scatter(flakes, start, event)
      scatter(loose, start, event)
      if (!dirty) for (const drift of drifts) drift.sweep(start, event, loose)
      previous = event
    }
    const animate = (now: number) => {
      const w = window.innerWidth, h = window.innerHeight
      // Cap the transparent backing store on high-DPI and 4K displays.
      const scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3_000_000 / (w*h)))
      if (now > last && now - last < 32 && w === width && h === height && scale === ratio) {
        frame = requestAnimationFrame(animate)
        return
      }
      const dt = Math.max(0, Math.min(.05, (now - last) / 1000))
      last = now
      if (w <= 0 || h <= 0) {
        previous = undefined
        frame = requestAnimationFrame(animate)
        return
      }
      resize(w, h, scale)
      if (dirty) {
        nodes ??= snowSurfaces(canvas)
        const next = measureDrifts(canvas, cache, width, height, nodes)
        const visible = new Set(next)
        for (const drift of drifts) if (!visible.has(drift)) drift.detach()
        drifts = next
        dirty = false
      }
      ctx.clearRect(0, 0, width, height)
      for (const drift of drifts) drift.paint(ctx, light)
      // Only our synchronous paint/detach writes are pending here. Don't let
      // --snow-shape or --snow-inset trigger a new layout pass.
      changes.takeRecords()
      const drag = Math.exp(-3.3 * dt)
      for (const f of flakes) {
        fall(f, dt, width, height, drifts, drag)
        queue(f)
      }
      let kept = 0
      for (const f of loose) {
        if (fall(f, dt, width, height, drifts, drag)) {
          loose[kept++] = f
          queue(f)
        }
      }
      loose.length = kept
      draw(ctx, layers)
      frame = requestAnimationFrame(animate)
    }
    // Batch layout reads into a single frame when the workspace changes.
    const changes = new MutationObserver(invalidate)
    const pause = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('scroll', scroll, true)
      changes.disconnect()
      for (const drift of drifts) drift.detach()
      drifts = []
      nodes = undefined
      previous = undefined
    }
    const visibility = () => {
      pause()
      if (document.hidden) return
      last = performance.now()
      dirty = true
      changes.observe(canvas.parentElement!, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'open', 'aria-pressed'],
      })
      changes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-frame', 'style'] })
      window.addEventListener('scroll', scroll, { capture: true, passive: true })
      window.addEventListener('pointermove', move, { capture: true, passive: true })
      frame = requestAnimationFrame(animate)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      pause()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [light])
  return <canvas className="snowfall" ref={ref} aria-hidden="true" />
})
