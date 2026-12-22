import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ModelPicker } from './ModelPicker'
import { tr } from '../i18n'

afterEach(cleanup)

const chat = { id: 'local', model: null, effort: null }
const model = { id: 'm', label: 'One', default: true, preferred: 'medium', efforts: ['high', 'low', 'medium'] }

it('previews a drag, saves once on release and maps shortcuts to supported efforts', async () => {
  const user = userEvent.setup()
  const pick = vi.fn()
  render(<ModelPicker chat={chat} models={[model]} disabled={false} onPick={pick} />)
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
  await user.click(screen.getByLabelText(tr('Lowest available effort')))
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
  const props = { chat, models: [{ ...model, preferred: null, efforts: [] }], onPick: pick }
  const view = render(<ModelPicker {...props} disabled={false} />)
  await user.click(screen.getByLabelText(tr('Select model')))
  expect(screen.queryByRole('slider')).toBeNull()
  await user.click(screen.getByRole('button', { name: model.label }))
  expect(pick).toHaveBeenCalledExactlyOnceWith('m', null)
  view.rerender(<ModelPicker {...props} disabled />)
  await user.click(screen.getByLabelText(tr('Select model')))
  expect(screen.queryByRole('group')).toBeNull()
})
