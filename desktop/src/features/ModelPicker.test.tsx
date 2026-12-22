import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ModelPicker, useChatSpeed } from './ModelPicker'
import type { Model } from './Usage'
import { tr } from '../i18n'

afterEach(cleanup)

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
  await open()
  expect(screen.getByLabelText(tr('Fast mode · 1.5×')).hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByRole('slider'), { target: { value: '0' } })
  expect(pick).toHaveBeenLastCalledWith('m', 'low')
  await open()
  await user.click(screen.getByLabelText(tr('Highest available effort')))
  expect(pick).toHaveBeenLastCalledWith('m', 'high')
  await open()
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
  view.rerender(<ModelPicker {...props} disabled />)
  await user.click(screen.getByLabelText(tr('Select model')))
  expect(screen.queryByRole('group')).toBeNull()
})
function Picker({ current, pick, scope }: { current: Model, pick: () => void, scope: string }) {
  const speed = useChatSpeed(scope, current)
  return <>
    <ModelPicker chat={{ id: scope, model: current.id, effort: 'ultra' }} models={[model, current]}
      disabled={false} speed={speed} onPick={pick} />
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

it('reserves Persistent for a drag past the panel, allows returning and cancels without a save', async () => {
  const user = userEvent.setup()
  const pick = vi.fn()
  render(<Picker current={astra} pick={pick} scope="drag" />)
  await user.click(screen.getByLabelText(tr('Select model')))
  const slider = screen.getByRole('slider')
  const panel = screen.getByRole('group')
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 280, 100))
  expect(slider.getAttribute('max')).toBe('2')
  const move = (clientX: number) => fireEvent.pointerMove(slider, { pointerId: 2, clientX })
  fireEvent.pointerDown(slider, { pointerId: 2, button: 0 })
  move(380)
  expect(slider.getAttribute('aria-valuetext')).toBe(tr('Ultra'))
  move(381)
  expect(slider.getAttribute('aria-valuetext')).toBe(tr('Persistent'))
  move(350)
  expect(slider.getAttribute('aria-valuetext')).toBe(tr('Ultra'))
  move(400)
  fireEvent.pointerCancel(slider, { pointerId: 2 })
  expect(slider.getAttribute('aria-valuetext')).toBe(tr('Ultra'))
  expect(pick).not.toHaveBeenCalled()
  fireEvent.pointerDown(slider, { pointerId: 2, button: 0 })
  move(395)
  fireEvent.pointerUp(slider, { pointerId: 2, clientX: 395 })
  expect(pick).toHaveBeenCalledExactlyOnceWith('astra', 'persistent')
})
