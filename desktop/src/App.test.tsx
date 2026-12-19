import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { invoke } from '@tauri-apps/api/core'
import type { Snapshot } from './ipc/workspace'
import { until, useWorkspace } from './state/workspace'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

function seed(): Snapshot {
  return {
    revision: 3, imported: false, sourceAvailable: true,
    profiles: [
      { id: 'a', name: 'Студия', provider: 'codex', enabled: true, eventKind: null, eventDate: null },
      { id: 'b', name: 'Личный', provider: 'claude', enabled: true, eventKind: null, eventDate: null },
    ],
    projects: [
      { id: 'atlas', name: 'Atlas', restricted: false, allowed: [], note: '', pinned: null, turns: 0 },
      { id: 'forma', name: 'Forma', restricted: true, allowed: ['a'], note: '', pinned: 'a', turns: 0 },
    ],
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  useWorkspace.setState({ data: null, busy: false, error: '', projectId: '' })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.mocked(invoke).mockResolvedValueOnce(seed())
})
afterEach(cleanup)

describe('Workspace', () => {
  it('only offers allowed profiles and confirms pausing an existing pin', async () => {
    const user = userEvent.setup()
    const off = seed()
    off.profiles[0]!.enabled = false
    vi.mocked(invoke).mockResolvedValueOnce(off)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Forma' }))
    expect(screen.queryByRole('button', { name: 'Закрепить Личный' })).toBeNull()
    await user.click(screen.getByRole('switch', { name: 'Студия в пуле' }))
    expect(screen.getByText('Закрепление приостановится')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Выключить' }))
    expect(invoke).toHaveBeenLastCalledWith('apply_change', { revision: 3, change: { type: 'pool', profile: 'a', enabled: false } })
    expect(await screen.findByText('Приостановлен')).toBeDefined()
    expect(screen.getByText(/Нет доступных аккаунтов/)).toBeDefined()
  })

  it('explicit empty access is distinct from allowing every profile', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockResolvedValueOnce(seed())
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Доступ' }))
    await user.click(screen.getByLabelText('Только выбранные'))
    expect(screen.getByText(/закрыт для всех/)).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(invoke).toHaveBeenLastCalledWith('apply_change', {
      revision: 3, change: { type: 'access', project: 'atlas', restricted: true, allowed: [] },
    })
  })

  it('keeps unsaved notes open when the native revision check fails', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockRejectedValueOnce('Обновите список.')
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Добавить заметку' }))
    const field = screen.getByLabelText('Текст заметки') as HTMLTextAreaElement
    await user.type(field, 'Следующий шаг')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(field.value).toBe('Следующий шаг')
  })

  it('reads history for the selected project only', async () => {
    const state = seed()
    state.projects[0]!.turns = 1
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(state).mockResolvedValueOnce([
      { id: 5, text: 'Тест', profile: 'a', context: '', answer: 'Только Atlas', state: 'done', created: 1 },
    ])
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /История чата/ }))
    await screen.findByText('Только Atlas')
    expect(invoke).toHaveBeenLastCalledWith('history', { project: 'atlas' })
    await user.click(screen.getByRole('button', { name: 'Forma' }))
    await waitFor(() => expect(screen.queryByText('Только Atlas')).toBeNull())
    expect(screen.getByText('История пока пуста')).toBeDefined()
  })
})

it('counts local calendar days across a year boundary', () => {
  const date = new Date(2026, 11, 31, 23, 58)
  expect(until('2026-12-30', date)).toBe('Уточнить дату')
  expect(until('2026-12-31', date)).toBe('Сегодня')
  expect(until('2027-01-01', date)).toBe('Завтра')
  expect(until('2027-01-02', date)).toBe('Через 2 дня')
  expect(until('2027-01-11', date)).toBe('Через 11 дней')
  expect(until('2027-01-21', date)).toBe('Через 21 день')
})
