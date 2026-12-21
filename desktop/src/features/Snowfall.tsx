import { memo, useEffect, useRef } from 'react'

type Point = { x: number, y: number }
type Flake = Point & { vx: number, vy: number, depth: number, phase: number }
const turn = Math.PI * 2

// Measure distance to the whole stroke so a quick swipe cannot skip over flakes.
export function scatter(flakes: Flake[], from: Point, to: Point) {
  const dx = to.x - from.x, dy = to.y - from.y
  const length = Math.hypot(dx, dy)
  if (!length) return
  const radius = 105
  for (const f of flakes) {
    const along = ((f.x - from.x) * dx + (f.y - from.y) * dy) / (length * length)
    const t = Math.max(0, Math.min(1, along))
    const x = f.x - from.x - dx * t, y = f.y - from.y - dy * t
    const distance = Math.hypot(x, y)
    if (distance >= radius) continue
    const push = Math.min(290, length * 5) * (1 - distance / radius) * (.65 + f.depth * .5)
    f.vx += push * (x / Math.max(distance, 1) + dx / length * .56)
    f.vy += push * (y / Math.max(distance, 1) + dy / length * .56)
    const limit = Math.max(1, Math.hypot(f.vx, f.vy) / 425)
    f.vx /= limit
    f.vy /= limit
  }
}

export function fall(f: Flake, dt: number, width: number, height: number) {
  const drag = Math.exp(-3.3 * dt)
  f.vx *= drag
  f.vy *= drag
  f.phase += dt * (.55 + f.depth)
  f.x += (f.vx + 5 + Math.sin(f.phase) * (7 + 11 * f.depth)) * dt
  f.y += (f.vy + 22 + 48 * f.depth) * dt
  if (f.y > height + 8) {
    f.y = -8
    f.x = Math.random() * width
    f.vx = f.vy = 0
  }
  if (f.x < -8) f.x = width + 8
  if (f.x > width + 8) f.x = -8
}

function draw(ctx: CanvasRenderingContext2D, f: Flake) {
  ctx.globalAlpha = .26 + f.depth * .55
  ctx.beginPath()
  if (f.depth < .91) {
    ctx.arc(f.x, f.y, .7 + f.depth * 1.65, 0, turn)
    ctx.fill()
  } else {
    const radius = 3.5 + (f.depth - .91) * 28
    for (let i = 0; i < 6; i++) {
      const angle = f.phase * .45 + turn * i / 6
      const x = Math.cos(angle) * radius, y = Math.sin(angle) * radius
      ctx.moveTo(f.x, f.y)
      ctx.lineTo(f.x + x, f.y + y)
      ctx.moveTo(f.x + .76 * x - .24 * y, f.y + .76 * y + .24 * x)
      ctx.lineTo(f.x + .52 * x, f.y + .52 * y)
      ctx.lineTo(f.x + .76 * x + .24 * y, f.y + .76 * y - .24 * x)
    }
    ctx.stroke()
  }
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
    let previous: PointerEvent | undefined

    // Resize and paint in the same frame. Setting either canvas dimension
    // clears the bitmap, even during a drag with many resize events per frame.
    const resize = (w: number, h: number, scale: number) => {
      if (width === w && height === h && ratio === scale) return
      previous = undefined
      if (width !== w || height !== h) {
        const count = Math.min(240, Math.ceil(w * h / 7900))
        if (flakes.length > count) flakes.length = count
        // Preserve the relative positions, motion and rotation of existing snow.
        if (width && height) {
          for (const f of flakes) {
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
    }
    const move = (event: PointerEvent) => {
      if (previous && previous.pointerId === event.pointerId && event.timeStamp - previous.timeStamp < 150) {
        scatter(flakes, previous, event)
      }
      previous = event
    }
    const animate = (now: number) => {
      const dt = Math.max(0, Math.min(.05, (now - last) / 1000))
      last = now
      const w = window.innerWidth, h = window.innerHeight
      if (w <= 0 || h <= 0) {
        previous = undefined
        frame = requestAnimationFrame(animate)
        return
      }
      resize(w, h, Math.min(window.devicePixelRatio || 1, 2))
      ctx.clearRect(0, 0, width, height)
      for (const f of flakes) {
        fall(f, dt, width, height)
        draw(ctx, f)
      }
      frame = requestAnimationFrame(animate)
    }
    const pause = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move, true)
      previous = undefined
    }
    const visibility = () => {
      pause()
      if (document.hidden) return
      last = performance.now()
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
