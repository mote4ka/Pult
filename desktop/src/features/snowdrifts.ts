export type Point = { x: number, y: number }
export type Flake = Point & { vx: number, vy: number, depth: number, phase: number, source?: Snowdrift }

const spacing = 3
const brush = 11

// Heights are in CSS pixels. A ledge keeps its profile as it moves or resizes.
export class Snowdrift {
  private readonly heights: Float32Array
  private readonly limits: Float32Array
  private outline?: Path2D | string
  private anchor?: HTMLElement
  private inset = 0
  private left = 0
  private top = 0
  private step = spacing

  constructor(width: number, private readonly depth: number) {
    const count = Math.max(2, Math.ceil(width / spacing) + 1)
    this.heights = new Float32Array(count)
    this.limits = new Float32Array(count)
    let ridge = .5
    let target = ridge
    const phase = Math.random() * Math.PI * 2
    for (let i = 0; i < count; i++) {
      // Wind forms shallow hollows between the higher ridges. Taper both ends.
      if (i % 13 === 0) target = Math.random()
      ridge += (target - ridge) * .16
      const peak = .14 + .66 * ridge + .1 * Math.sin(i * .37 + phase) + Math.random() * .1
      const taper = Math.min(1, i / 4, (count - 1 - i) / 4)
      this.limits[i] = depth * peak * taper
      this.heights[i] = Math.max(0, (peak - .36) * 1.9) * taper
    }
  }

  place(left: number, top: number, width: number, anchor?: HTMLElement, inset = 0) {
    if (this.anchor !== anchor) {
      this.detach()
      this.anchor = anchor
    }
    if (inset !== this.inset) {
      this.inset = inset
      this.outline = undefined
    }
    this.left = left
    this.top = top
    this.step = width / (this.heights.length - 1)
  }

  detach() {
    if (!this.anchor) return
    this.anchor.removeAttribute('data-snow-edge')
    this.anchor.style.removeProperty('--snow-shape')
    this.anchor.style.removeProperty('--snow-inset')
    this.anchor = undefined
    this.outline = undefined
  }

  // Only a downward crossing can add snow. Flakes in front of the ledge
  // and flakes above a full patch keep falling to the surfaces below.
  catchFlake(x: number, before: number, after: number, size: number) {
    if (before > this.top || after < this.top - this.depth || before >= after) return false
    const at = (x - this.left) / this.step
    if (at < 0 || at > this.heights.length - 1) return false
    const index = Math.round(at)
    const height = this.heights[index]!
    const surface = this.top - height
    if (before > surface || after <= surface || height >= this.limits[index]! || Math.random() > .68) return false
    const spread = (13 + 15 * size) / this.step
    const end = Math.min(this.heights.length - 1, Math.floor(at + spread))
    for (let i = Math.max(0, Math.ceil(at - spread)); i <= end; i++) {
      const weight = 1 - ((i - at) / spread) ** 2
      this.heights[i] = Math.min(this.limits[i]!, this.heights[i]! + (.85 + size) * weight * weight)
    }
    this.outline = undefined
    return true
  }

  sweep(from: Point, to: Point, loose: Flake[]) {
    if (Math.min(from.y, to.y) > this.top + brush || Math.max(from.y, to.y) < this.top - this.depth - brush) return
    const dx = to.x - from.x, dy = to.y - from.y
    const lengthSq = dx * dx + dy * dy
    const start = Math.max(0, Math.ceil((Math.min(from.x, to.x) - brush - this.left) / this.step))
    const end = Math.min(this.heights.length - 1, Math.floor((Math.max(from.x, to.x) + brush - this.left) / this.step))
    let lastReleased = -Infinity
    for (let i = start; i <= end; i++) {
      const amount = this.heights[i]!
      if (!amount) continue
      const x = this.left + i * this.step, y = this.top - amount / 2
      const t = lengthSq ? Math.max(0, Math.min(1, ((x - from.x) * dx + (y - from.y) * dy) / lengthSq)) : 0
      const distance = Math.hypot(x - from.x - dx * t, y - from.y - dy * t)
      if (distance >= brush) continue
      const removed = amount * Math.min(1, (brush - distance) / 4)
      this.heights[i] = amount - removed
      this.outline = undefined
      if (removed > .35 && x - lastReleased >= 10) {
        lastReleased = x
        if (loose.length >= 100) loose.shift()
        loose.push({ x, y, source: this, depth: .35 + Math.random() * .65, phase: Math.random() * 2 * Math.PI,
          vx: Math.max(-120, Math.min(120, dx * 6)) + (Math.random() - .5) * 85,
          vy: -90 - Math.random() * 50 })
      }
    }
  }

  paint(ctx: CanvasRenderingContext2D, light: boolean) {
    // The compositor can scroll text independently of the fixed canvas. Keep
    // settled snow in that same scroll layer, even between animation frames.
    if (this.anchor) {
      if (typeof this.outline !== 'string') {
        const points = Array.from(this.heights, (h, i) =>
          `${(100 * i / (this.heights.length - 1)).toFixed(2)}% ${(5 - h).toFixed(2)}px`)
        this.outline = `polygon(${points.join(',')})`
        this.anchor.style.setProperty('--snow-inset', `${this.inset}px`)
        this.anchor.style.setProperty('--snow-shape', this.outline)
        this.anchor.dataset.snowEdge = light ? 'light' : 'dark'
      }
      return
    }
    // Both fills reuse the same silhouette until snow lands or gets brushed off.
    if (!this.outline || typeof this.outline === 'string') {
      this.outline = new Path2D()
      this.outline.moveTo(0, 0)
      for (let i = 1; i < this.heights.length; i++) this.outline.lineTo(i, -this.heights[i]!)
    }
    ctx.save()
    ctx.translate(this.left, this.top)
    ctx.scale(this.step, 1)
    ctx.globalAlpha = .86
    ctx.fillStyle = light ? '#779abb' : '#f1f8ff'
    ctx.fill(this.outline)
    ctx.scale(1, .52)
    ctx.globalAlpha = .55
    ctx.fillStyle = light ? '#e5f5ff' : '#8caac8'
    ctx.fill(this.outline)
    ctx.restore()
  }
}

// Only solid controls and panel edges catch snow. Keep text and icons clear.
const surfaces = [
  ':scope > aside', ':scope > main', '.upcoming', '.side-bottom', '.nav-row.current',
  '.quick [aria-pressed=true]', '.side-search input', '.local-search input',
  '.route select', '.compose', '.feed .question', '.feed .code-block',
  '.account-suggestion', '.account-actions button', '.quota-settings', '.note p', '.setup-command',
].join(',')

export function snowSurfaces(canvas: HTMLCanvasElement) {
  return canvas.parentElement!.querySelectorAll<HTMLElement>(surfaces)
}

export function measureDrifts(canvas: HTMLCanvasElement, cache: WeakMap<Element, Snowdrift>, width: number, height: number,
  nodes = snowSurfaces(canvas)) {
  const clips = new Map<Element, DOMRect>()
  const drifts: Snowdrift[] = []
  function place(node: HTMLElement, x: number, y: number, length: number, depth: number, inset?: number) {
    let drift = cache.get(node)
    if (!drift) {
      drift = new Snowdrift(length, depth)
      cache.set(node, drift)
    }
    drift.place(x, y, length, inset === undefined ? undefined : node, inset)
    drifts.push(drift)
  }

  for (const node of nodes) {
    const rect = node.getBoundingClientRect()
    if (rect.top < 3 || rect.top >= height || rect.width < 28 || !rect.height) continue
    const clip = node.closest('.archive, .tree')
    if (clip) {
      let bounds = clips.get(clip)
      if (!bounds) {
        bounds = clip.getBoundingClientRect()
        clips.set(clip, bounds)
      }
      if (rect.top < bounds.top || rect.top >= bounds.bottom) continue
    }
    const radius = parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0
    const inset = Math.min(radius, rect.height / 2, rect.width / 3)
    place(node, rect.left + inset, rect.top, rect.width - 2 * inset, rect.width > 350 ? 5 : 3.6,
      clip ? inset : undefined)
  }
  place(canvas, 0, height, width, 7)
  return drifts
}
