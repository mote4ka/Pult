import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fall, scatter, Snowfall } from './Snowfall'
import { useThemes } from '../state/themes'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('pushes flakes away from both sides of a fast swipe, then lets them drift down again', () => {
  const top = { x: 200, y: 180, vx: 0, vy: 0, depth: .8, phase: 0 }
  const bottom = { ...top, y: 220 }, distant = { ...top, y: 60 }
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
  const arc = vi.fn()
  const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), arc, fill: vi.fn() }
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
  expect(arc).toHaveBeenCalledTimes(2)
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([30, 25])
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
  expect(arc).toHaveBeenCalledTimes(4)
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([90, 20])
  expect(arc.mock.calls[2]!.slice(0, 2)).toEqual([180, 40])
  size(90, 80)
  paint()
  expect(arc).toHaveBeenCalledTimes(1)
  expect(arc.mock.calls[0]!.slice(0, 2)).toEqual([22.5, 20])
  view.unmount()
})
