import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ModelPicker, useChatSpeed } from './ModelPicker'
import type { Model } from './Usage'
import { useWorkspace } from '../state/workspace'
import { tr } from '../i18n'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const chat = { id: 'local', model: null, effort: null }
const model = { id: 'm', label: 'One', default: true, preferred: 'medium', efforts: ['high', 'low', 'medium'] }

const normal = { tier: undefined, toggle: vi.fn() }

it('previews a drag, saves once on release and maps shortcuts to supported efforts', async () => {
  const user = userEvent.setup()
  const pick = vi.fn()
  render(<ModelPicker speed={normal} chat={chat} models={[model]} disabled={false} onPick={pick} />)
  const open = () => user.click(screen.getByLabelText(tr('Select model')))
  await open()
  const slider = screen.getByRole('slider')
  expect(document.activeElement).toBe(slider)
  fireEvent.pointerDown(slider)
  fireEvent.change(slider, { target: { value: '0' } })
  expect(slider.getAttribute('aria-valuetext')).toBe(tr('Low'))
  expect(pick).not.toHaveBeenCalled()
  fireEvent.change(slider, { target: { value: '2' } })
  fireEvent.pointerUp(slider)
  expect(pick).toHaveBeenCalledExactlyOnceWith('m', 'high')
  expect(screen.getByRole('slider')).toBe(slider)
  expect(screen.getByLabelText(tr('Fast mode · 1.5×')).hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByRole('slider'), { target: { value: '0' } })
  expect(pick).toHaveBeenLastCalledWith('m', 'low')
  await user.click(screen.getByLabelText(tr('Highest available effort')))
  expect(pick).toHaveBeenLastCalledWith('m', 'high')
  expect(screen.getByRole('slider')).toBe(slider)
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('slider')).toBeNull()
  expect(document.activeElement).toBe(screen.getByLabelText(tr('Select model')))
  expect(pick).toHaveBeenCalledTimes(3)
})

it('opens models directly when reasoning is unavailable and respects a disabled composer', async () => {
  const user = userEvent.setup()
  const pick = vi.fn()
  const props = { chat, speed: normal, models: [{ ...model, preferred: null, efforts: [] }], onPick: pick }
  const view = render(<ModelPicker {...props} disabled={false} />)
  await user.click(screen.getByLabelText(tr('Select model')))
  expect(screen.queryByRole('slider')).toBeNull()
  await user.click(screen.getByRole('button', { name: model.label }))
  expect(pick).toHaveBeenCalledExactlyOnceWith('m', null)
  expect(screen.getByRole('group')).toBeDefined()
  await user.click(document.body)
  expect(screen.queryByRole('group')).toBeNull()
  view.rerender(<ModelPicker {...props} disabled />)
  await user.click(screen.getByLabelText(tr('Select model')))
  expect(screen.queryByRole('group')).toBeNull()
})

function Picker({ current, pick, scope }: { current: Model, pick: (model: string, effort: string | null) => void, scope: string }) {
  const [effort, setEffort] = useState<string | null>('ultra')
  const speed = useChatSpeed(scope, current)
  return <>
    <ModelPicker chat={{ id: scope, model: current.id, effort }} models={[model, current]}
      disabled={false} speed={speed} onPick={(id, value) => { setEffort(value); pick(id, value) }} />
    <output>{speed.tier ?? 'standard'}</output>
  </>
}

const astra = { ...model, id: 'astra', label: 'Astra', default: false, fastTier: 'fast',
  efforts: ['persistent', 'ultra', 'low', 'high'], preferred: 'high' }

it('toggles speed without saving another model or level and isolates the choice by chat and model', async () => {
  const user = userEvent.setup()
  const pick = vi.fn()
  const view = render(<Picker current={astra} pick={pick} scope="one" />)
  const open = () => user.click(screen.getByLabelText(tr('Select model')))
  const bolt = () => screen.getByLabelText(tr('Fast mode · 1.5×'))
  await open()
  await user.click(bolt())
  expect(bolt().getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('fast')).toBeDefined()
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe(tr('Ultra'))
  expect(screen.getByLabelText(tr('Select model')).textContent).toContain('Astra')
  expect(screen.getByText('1.5×')).toBeDefined()
  view.rerender(<Picker current={astra} pick={pick} scope="two" />)
  expect(screen.getByText('standard')).toBeDefined()
  view.rerender(<Picker current={{...astra, id: 'different'}} pick={pick} scope="one" />)
  expect(screen.getByText('standard')).toBeDefined()
  view.rerender(<Picker current={astra} pick={pick} scope="one" />)
  await open()
  await user.click(bolt())
  expect(screen.getByText('standard')).toBeDefined()
  expect(pick).not.toHaveBeenCalled()
})

function openDial() {
  const pick = vi.fn()
  const view = render(<Picker current={astra} pick={pick} scope="drag" />)
  const trigger = screen.getByLabelText(tr('Select model'))
  fireEvent.click(trigger)
  const slider = screen.getByRole('slider')
  const panel = screen.getByRole('group')
  const dial = panel.querySelector<HTMLElement>('.depth-dial')!
  const infinity = screen.getByLabelText(tr('Persistent'))
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 280, 100))
  vi.spyOn(slider.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(114, 0, 213, 26))
  const down = (clientX = 310, target = slider) => fireEvent.pointerDown(target, { pointerId: 2, button: 0, clientX })
  const move = (clientX: number) => fireEvent.pointerMove(slider, { pointerId: 2, clientX })
  const up = (clientX: number) => fireEvent.pointerUp(slider, { pointerId: 2, clientX })
  const period = () => parseFloat(dial.style.getPropertyValue('--period'))
  const level = () => slider.getAttribute('aria-valuetext')
  vi.useFakeTimers()
  return { view, pick, trigger, slider, dial, infinity, down, move, up, period, level }
}

it('follows the pointer between stops, snaps on release and accelerates at higher levels', () => {
  const { pick, slider, dial, down, move, up, level, period } = openDial()
  expect(slider.getAttribute('max')).toBe('2')
  const ultra = period()
  down()
  move(220)
  const middle = period()
  const center = dial.style.getPropertyValue('--fraction')
  move(250)
  expect(level()).toBe(tr('High'))
  expect(dial.style.getPropertyValue('--fraction')).not.toBe(center)
  move(125)
  expect(period()).toBeGreaterThan(middle)
  expect(middle).toBeGreaterThan(ultra)
  expect(pick).not.toHaveBeenCalled()
  up(250)
  expect(dial.style.getPropertyValue('--fraction')).toBe('0.5')
  expect(pick).toHaveBeenCalledExactlyOnceWith('astra', 'high')
})

it('requires a continuous second past the edge, then merges with infinity and saves only on release', () => {
  const { pick, trigger, slider, dial, down, move, up, level, period } = openDial()
  const ultra = period()
  down()
  move(340)
  expect(parseFloat(dial.style.getPropertyValue('--pull'))).toBeGreaterThan(0)
  move(380)
  expect(dial.hasAttribute('data-holding')).toBe(false)
  move(381)
  expect(screen.getByText(tr('Keep holding to enable'))).toBeDefined()
  expect(period()).toBeLessThan(ultra)
  act(() => vi.advanceTimersByTime(900))
  move(350)
  expect(screen.queryByText(tr('Keep holding to enable'))).toBeNull()
  move(400)
  act(() => vi.advanceTimersByTime(500))
  move(980)
  expect(dial.style.getPropertyValue('--pull')).toBe('1')
  act(() => vi.advanceTimersByTime(499))
  expect(level()).toBe(tr('Ultra'))
  act(() => vi.advanceTimersByTime(1))
  expect(level()).toBe(tr('Persistent'))
  expect(dial.hasAttribute('data-persistent')).toBe(true)
  expect(trigger.textContent).toContain(tr('Ultra'))
  expect(screen.queryByText(tr('Consumes usage limits faster'))).toBeNull()
  expect(pick).not.toHaveBeenCalled()
  up(980)
  expect(pick).toHaveBeenCalledExactlyOnceWith('astra', 'persistent')
  expect(trigger.textContent).toContain(tr('Persistent'))
  expect(screen.getByRole('slider')).toBe(slider)
  expect(screen.getByText(tr('Consumes usage limits faster'))).toBeDefined()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('slider')).toBeNull()
  fireEvent.click(trigger)
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe(tr('Persistent'))
  expect(screen.getByText(tr('Consumes usage limits faster'))).toBeDefined()
})

it('discards an unfinished hold on release, cancellation, focus loss or a change of chat', () => {
  const { view, pick, slider, down, move, up, level } = openDial()
  fireEvent.click(screen.getByLabelText(tr('Reset reasoning to default')))
  expect(level()).toBe(tr('High'))
  pick.mockClear()
  down(220)
  move(410)
  act(() => vi.advanceTimersByTime(999))
  up(410)
  expect(level()).toBe(tr('High'))
  for (const abort of [
    () => fireEvent.pointerCancel(slider, { pointerId: 2 }),
    () => fireEvent.lostPointerCapture(slider, { pointerId: 2 }),
    () => fireEvent.blur(window),
  ]) {
    down()
    move(410)
    abort()
    act(() => vi.advanceTimersByTime(1100))
    up(410)
    expect(level()).toBe(tr('High'))
  }
  down()
  move(410)
  view.rerender(<Picker current={astra} pick={pick} scope="other" />)
  act(() => vi.advanceTimersByTime(1100))
  expect(screen.queryByRole('slider')).toBeNull()
  expect(pick).not.toHaveBeenCalled()
})

it('allows dragging from infinity, returning to it, and stepping back by keyboard', () => {
  const { pick, slider, infinity, down, move, up, level } = openDial()
  fireEvent.click(infinity)
  expect(level()).toBe(tr('Persistent'))
  down(350, infinity)
  expect(screen.queryByText(tr('Consumes usage limits faster'))).toBeNull()
  move(220)
  expect(level()).toBe(tr('High'))
  move(355)
  expect(level()).toBe(tr('Persistent'))
  up(355)
  expect(pick).toHaveBeenCalledExactlyOnceWith('astra', 'persistent')
  down(350, infinity)
  move(215)
  up(215)
  expect(pick).toHaveBeenLastCalledWith('astra', 'high')
  fireEvent.click(infinity)
  fireEvent.keyDown(slider, { key: 'ArrowLeft' })
  expect(level()).toBe(tr('Ultra'))
  fireEvent.click(screen.getByLabelText(tr('Reset reasoning to default')))
  expect(level()).toBe(tr('High'))
})

it('keeps the picker open during a save and restores the level in place on failure', async () => {
  const user = userEvent.setup()
  const original = useWorkspace.getState().save
  let finish!: (ok: boolean) => void
  const result = new Promise<boolean>(resolve => { finish = resolve })
  useWorkspace.setState({ save: async () => {
    useWorkspace.setState({ busy: true })
    try { return await result }
    finally { useWorkspace.setState({ busy: false }) }
  } })
  try {
    render(<ModelPicker speed={normal} chat={chat} models={[model]} disabled={false} />)
    const trigger = screen.getByLabelText(tr('Select model'))
    await user.click(trigger)
    const slider = screen.getByRole('slider')
    fireEvent.pointerDown(slider)
    fireEvent.change(slider, { target: { value: '2' } })
    fireEvent.pointerUp(slider)
    expect(screen.getByRole('slider')).toBe(slider)
    expect(trigger.textContent).toContain(tr('High'))
    expect(slider.getAttribute('aria-valuetext')).toBe(tr('High'))
    finish(false)
    await waitFor(() => expect(slider.getAttribute('aria-valuetext')).toBe(tr('Medium')))
    expect(screen.getByRole('slider')).toBe(slider)
    await user.click(document.body)
    expect(screen.queryByRole('slider')).toBeNull()
  } finally { useWorkspace.setState({ save: original, busy: false }) }
})

it('saves the last rapid choice and never takes focus back from an outside click', async () => {
  const user = userEvent.setup()
  const original = useWorkspace.getState().save
  let finish!: (ok: boolean) => void
  const result = new Promise<boolean>(resolve => { finish = resolve })
  const save = vi.fn().mockReturnValueOnce(result).mockResolvedValue(true)
  useWorkspace.setState({ save })
  try {
    render(<><ModelPicker speed={normal} chat={chat} models={[model]} disabled={false} /><button>Outside</button></>)
    await user.click(screen.getByLabelText(tr('Select model')))
    const slider = screen.getByRole('slider')
    fireEvent.change(slider, { target: { value: '2' } })
    fireEvent.change(slider, { target: { value: '1' } })
    fireEvent.change(slider, { target: { value: '0' } })
    expect(slider.getAttribute('aria-valuetext')).toBe(tr('Low'))
    expect(save).toHaveBeenCalledTimes(1)
    const outside = screen.getByText('Outside')
    await user.click(outside)
    expect(screen.queryByRole('slider')).toBeNull()
    finish(true)
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save).toHaveBeenLastCalledWith({ type: 'setModel', id: 'local', model: 'm', effort: 'low' })
    expect(document.activeElement).toBe(outside)
    expect(screen.queryByRole('slider')).toBeNull()
  } finally { useWorkspace.setState({ save: original }) }
})
