import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { CompletionSound } from './CompletionSound'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Звук завершения задачи' })
const preview = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Прослушать' })

it('loads the shared preference silently and previews only the saved choice on demand', async () => {
  vi.mocked(invoke).mockResolvedValueOnce('ding').mockResolvedValueOnce('chimes').mockResolvedValueOnce(undefined)
  render(<CompletionSound />)
  await waitFor(() => expect(picker().value).toBe('ding'))
  expect(picker().options).toHaveLength(5)
  fireEvent.change(picker(), { target: { value: 'chimes' } })
  await waitFor(() => expect(picker().value).toBe('chimes'))
  expect(invoke).toHaveBeenCalledTimes(2)
  fireEvent.click(preview())
  await waitFor(() => expect(preview().disabled).toBe(false))
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['completion_sound', { sound: null }],
    ['completion_sound', { sound: 'chimes' }],
    ['preview_completion_sound', { sound: 'chimes' }],
  ])
})

it('allows muting and keeps the previous choice if a write fails', async () => {
  vi.mocked(invoke).mockResolvedValueOnce('pop').mockResolvedValueOnce('off').mockRejectedValueOnce('write')
  render(<CompletionSound />)
  await waitFor(() => expect(picker().value).toBe('pop'))
  fireEvent.change(picker(), { target: { value: 'off' } })
  await waitFor(() => expect(picker().value).toBe('off'))
  expect(preview().disabled).toBe(true)
  fireEvent.change(picker(), { target: { value: 'notify' } })
  await screen.findByRole('alert')
  expect(picker().value).toBe('off')
  expect(preview().disabled).toBe(true)
})

it('recovers from a bad preference and reports missing audio without disabling the picker', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('read').mockResolvedValueOnce('ding').mockRejectedValueOnce('audio')
  render(<CompletionSound />)
  await screen.findByRole('alert')
  expect(preview().disabled).toBe(true)
  fireEvent.change(picker(), { target: { value: 'ding' } })
  await waitFor(() => expect(preview().disabled).toBe(false))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(preview())
  await screen.findByRole('alert')
  expect(picker().disabled).toBe(false)
  expect(picker().value).toBe('ding')
})
