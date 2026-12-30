import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fall, scatter, Snowfall } from './Snowfall'
import { measureDrifts, Snowdrift, type Flake } from './snowdrifts'
import { useThemes } from '../state/themes'

class Outline {
  heights = [0]
  moveTo() {}
  lineTo(x: number, y: number) { this.heights[x] = -y }
}

function canvasContext() {
  vi.stubGlobal('Path2D', Outline)
  return {
    setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(),
    save: vi.fn(), restore: vi.fn(), scale: vi.fn(), translate: vi.fn(),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('pushes flakes away from both sides of a fast swipe, then lets them drift down again', () => {
  const top = { x: 200, y: 180, vx: 0, vy: 0, depth: .8, phase: 0 }
  const bottom = { ...top, y: 220 }, distant = { ...top, y: 150 }
  scatter([top, bottom, distant], { x: 10, y: 200 }, { x: 390, y: 200 })
  expect(top.vy).toBeLessThan(0)
  expect(bottom.vy).toBeGreaterThan(0)
  expect(top.vx).toBeGreaterThan(0)
  expect(distant).toMatchObject({ vx: 0, vy: 0 })
  fall(top, .016, 400, 400)
  expect(top.y).toBeLessThan(180)
  for (let i = 0; i < 150; i++) fall(top, .016, 400, 400)
  expect(top.y).toBeGreaterThan(180)
  expect(Math.abs(top.vy)).toBeLessThan(1)
  const edge = { ...top, y: 409 }
  fall(edge, .016, 400, 400)
  expect(edge.y).toBeLessThan(0)
})

it('builds a bounded layer on downward impacts, sweeps only the touched stretch and lets it refill', () => {
  const ctx = canvasContext()
  vi.spyOn(Math, 'random').mockReturnValue(.4)
  const drift = new Snowdrift(300, 5)
  drift.place(20, 200, 300)
  const profile = () => {
    drift.paint(ctx as unknown as CanvasRenderingContext2D, false)
    return (ctx.fill.mock.calls.at(-1)![0] as Outline).heights
  }
  const before = profile()
  expect(drift.catchFlake(4, 192, 202, 1)).toBe(false)
  expect(drift.catchFlake(170, 202, 192, 1)).toBe(false)
  expect(drift.catchFlake(170, 190, 192, 1)).toBe(false)
  const flake = { x: 170, y: 198, vx: 0, vy: 0, depth: 1, phase: 0 }
  fall(flake, .05, 400, 400, [drift])
  expect(flake.y).toBeLessThan(0)
  expect(profile()[50]).toBeGreaterThan(before[50]!)
  for (let x = 20; x < 320; x += 3) drift.catchFlake(x, 192, 202, 1)
  const full = profile()
  expect(Math.max(...full)).toBeLessThanOrEqual(5)
  expect(drift.catchFlake(170, 192, 202, 1)).toBe(false)
  const powder: Flake[] = []
  drift.sweep({ x: 110, y: 198 }, { x: 230, y: 201 }, powder)
  const cleared = profile()
  expect(cleared[50]).toBe(0)
  expect(cleared[25]).toBe(full[25])
  expect(cleared[12]).toBe(full[12])
  expect(cleared[88]).toBe(full[88])
  expect(powder.length).toBeGreaterThan(0)
  expect(powder.every(p => p.vx > 0 && p.vy < 0)).toBe(true)
  const loose = powder[0]!
  expect(loose.source).toBe(drift)
  for (let i=0; i<60; i++) expect(fall(loose, .02, 500, 500, [drift])).toBe(true)
  expect(loose.y).toBeGreaterThan(200)
  const below = new Snowdrift(300,5)
  below.place(20,300,300)
  Object.assign(loose, {x: 100, y: 298, vy: 150})
  expect(fall(loose, .04, 500, 500, [drift,below])).toBe(false)
  loose.y = 510
  expect(fall(loose, .02, 500, 500, [drift])).toBe(false)
  expect(drift.catchFlake(170, 198, 202, 1)).toBe(true)
  expect(profile()[50]).toBeGreaterThan(0)
})

it('tracks a moving ledge, clips it to chat history and preserves its snow offscreen', () => {
  const view = render(<div>
    <canvas /><div className="archive"><div className="feed"><div className="question" /></div></div>
  </div>)
  const canvas = view.container.querySelector('canvas')!
  const archive = view.container.querySelector('.archive')!
  const bubble = view.container.querySelector('.question')!
  vi.spyOn(archive, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 200))
  const bounds = vi.spyOn(bubble, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 125, 210, 36))
  const cache = new WeakMap<Element, Snowdrift>()
  const measure = () => measureDrifts(canvas, cache, 400, 500)
  const [ledge, floor] = measure()
  expect(ledge).not.toBe(floor)
  bounds.mockReturnValue(new DOMRect(12, 80, 210, 36))
  expect(measure()).toEqual([floor])
  bounds.mockReturnValue(new DOMRect(22, 240, 240, 36))
  expect(measure()[0]).toBe(ledge)
  vi.spyOn(Math, 'random').mockReturnValue(.1)
  expect(ledge!.catchFlake(122, 120, 126, .5)).toBe(false)
  expect(ledge!.catchFlake(122, 235, 241, .5)).toBe(true)
  view.unmount()
})

it('keeps settled snow on the scrolling content between wheel events and paint frames', () => {
  const ctx = canvasContext()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(81)
  const content = <div className="archive"><div className="feed">
    <div className="question">Question</div><div className="code-block">Code</div>
  </div></div>
  const view = render(<div>{content}<Snowfall light={false} /></div>)
  const archive = view.container.querySelector('.archive')!
  const question = screen.getByText('Question')
  const code = screen.getByText('Code')
  vi.spyOn(archive, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 200))
  let y = 165
  vi.spyOn(question, 'getBoundingClientRect').mockImplementation(() => new DOMRect(12, y, 210, 36))
  vi.spyOn(code, 'getBoundingClientRect').mockImplementation(() => new DOMRect(12, y + 80, 360, 40))
  vi.spyOn(Math, 'random').mockReturnValue(.4)
  const paint = () => {
    ctx.translate.mockClear()
    request.mock.calls.at(-1)![0](0)
    // Only the floor is painted on the fixed canvas.
    expect(ctx.translate.mock.calls).toEqual([[0, window.innerHeight]])
  }
  paint()
  const profile = question.style.getPropertyValue('--snow-shape')
  expect(profile).toMatch(/^polygon\(/)
  expect(code.dataset.snowEdge).toBe('dark')
  fireEvent.wheel(archive, { deltaY: 100 })
  y -= 100
  fireEvent.scroll(archive)
  expect(question.style.getPropertyValue('--snow-shape')).toBe(profile)
  paint()
  expect(question.dataset.snowEdge).toBeUndefined()
  expect(code.dataset.snowEdge).toBe('dark')
  y += 100
  fireEvent.scroll(archive)
  paint()
  expect(question.style.getPropertyValue('--snow-shape')).toBe(profile)
  view.rerender(<div>{content}</div>)
  expect(question.style.getPropertyValue('--snow-shape')).toBe('')
  expect(code.dataset.snowEdge).toBeUndefined()
  view.unmount()
})

it('suspends animation on hide, power saver and reduced motion and cleans up on unmount', () => {
  const motion = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => motion)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
  const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(81)
  const cancel = vi.spyOn(window, 'cancelAnimationFrame')
  const remove = vi.spyOn(window, 'removeEventListener')
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  function Preview() {
    const themes = useThemes()
    return <>
      <button onClick={() => themes.setWinter(!themes.winter)}>snow</button>
      <button onClick={() => themes.economy(!themes.eco)}>eco</button>
      {themes.winter && themes.motion && <Snowfall light={false} />}
    </>
  }
  const first = render(<Preview />)
  expect(first.container.querySelector('canvas')).toBeNull()
  fireEvent.click(screen.getByText('snow'))
  expect(first.container.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true')
  hidden = true
  fireEvent(document, new Event('visibilitychange'))
  expect(cancel).toHaveBeenLastCalledWith(81)
  expect(remove).toHaveBeenCalledWith('pointermove', expect.any(Function), true)
  expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function), true)
  hidden = false
  fireEvent(document, new Event('visibilitychange'))
  expect(request).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('eco'))
  expect(first.container.querySelector('canvas')).toBeNull()
  first.unmount()
  const second = render(<Preview />)
  expect(second.container.querySelector('canvas')).toBeNull()
  fireEvent.click(screen.getByText('eco'))
  expect(second.container.querySelector('canvas')).not.toBeNull()
  motion.matches = true
  act(() => { motion.dispatchEvent(new Event('change')) })
  expect(second.container.querySelector('canvas')).toBeNull()
  second.unmount()
})

it('keeps the same snow during a resize burst, zero-size minimize and display scale changes', () => {
  const ctx = canvasContext()
  const { arc } = ctx
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(42)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('devicePixelRatio', 1)
  const size = (w: number, h: number) => {
    vi.stubGlobal('innerWidth', w)
    vi.stubGlobal('innerHeight', h)
    window.dispatchEvent(new Event('resize'))
  }
  size(120, 100)
  const view = render(<Snowfall light={false} />)
  const canvas = view.container.querySelector('canvas')!
  const random = vi.spyOn(Math, 'random').mockReturnValue(.25)
  const paint = () => {
    arc.mockClear()
    request.mock.calls.at(-1)![0](0)
  }
  paint()
  expect(arc).toHaveBeenCalledTimes(3)
  expect(ctx.fill).toHaveBeenCalledTimes(3) // Two drift fills, one batch of dots.
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([30, 25])
  expect(arc.mock.calls[0]![2]).toBeCloseTo(.88)
  random.mockReturnValue(.5)
  size(300, 240)
  size(180, 80)
  expect(canvas.width).toBe(120)
  paint()
  expect(canvas.width).toBe(180)
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([45, 20])
  size(0, 0)
  paint()
  expect(canvas.height).toBe(80)
  size(180, 80)
  vi.stubGlobal('devicePixelRatio', 1.5)
  paint()
  expect(canvas.width).toBe(270)
  expect(ctx.setTransform).toHaveBeenLastCalledWith(1.5, 0, 0, 1.5, 0, 0)
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([45, 20])
  size(360, 80)
  paint()
  expect(arc).toHaveBeenCalledTimes(6)
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([90, 20])
  expect(arc.mock.calls[3]!.slice(0, 2)).toEqual([180, 40])
  size(90, 80)
  paint()
  expect(arc).toHaveBeenCalledTimes(2)
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([22.5, 20])
  view.unmount()
})
it('batches star strokes and caps fast frames and high-density canvas pixels', () => {
  const ctx = canvasContext()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.spyOn(Math, 'random').mockReturnValue(.95)
  vi.stubGlobal('devicePixelRatio', 2)
  vi.stubGlobal('innerWidth', 3840)
  vi.stubGlobal('innerHeight', 2160)
  const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(81)
  const view = render(<Snowfall light={false} />)
  for (const time of [1000,1016,1034]) request.mock.calls.at(-1)![0](time)
  const canvas = view.container.querySelector('canvas')!
  expect(canvas.width * canvas.height).toBeLessThan(3_005_000)
  expect(ctx.clearRect).toHaveBeenCalledTimes(2)
  expect(ctx.stroke).toHaveBeenCalledTimes(2)
  view.unmount()
})
