import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Snapshot } from './ipc/workspace'
import { until, useWorkspace } from './state/workspace'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn(() => false), Channel: class {} }))

function seed(): Snapshot {
  return {
    revision: 3, imported: false, sourceAvailable: true,
    profiles: [
      { id: 'a', name: 'Студия', provider: 'codex', enabled: true, eventKind: null, eventDate: null },
      { id: 'b', name: 'Личный', provider: 'codex', enabled: true, eventKind: null, eventDate: null },
    ],
    projects: [
      { id: 'atlas', name: 'Atlas', restricted: false, allowed: [], note: '', pinned: null, turns: 0 },
      { id: 'forma', name: 'Forma', restricted: true, allowed: ['a'], note: '', pinned: 'a', turns: 0 },
    ],
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(isTauri).mockReturnValue(false)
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
    await user.click(await screen.findByRole('button', { name: /^Чат/ }))
    await screen.findByText('Только Atlas')
    expect(invoke).toHaveBeenLastCalledWith('history', { project: 'atlas' })
    await user.click(screen.getByRole('button', { name: 'Forma' }))
    await waitFor(() => expect(screen.queryByText('Только Atlas')).toBeNull())
    expect(screen.getByText('История пока пуста')).toBeDefined()
  })
})

it('shows remaining quota, streams a reply and drops shared context when switching profiles', async () => {
  const user = userEvent.setup()
  vi.mocked(isTauri).mockReturnValue(true)
  const state = seed()
  state.projects[0]!.note = 'Private note'
  let resolve!: () => void
  const pending = new Promise<void>(done => { resolve = done })
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      ready: true, version: '1', identity: args.profile, user: 'user-' + args.profile, space: '', plan: 'Pro',
      windows: [{ label: 'Неделя', left: 67, reset: null }], seen: {},
    }
    if (cmd === 'choose_profile') return [state, { ready: true, identity: args.choice.profile, user: 'user-b', plan: 'Pro', space: '', version: '1', windows: [], seen: {} }]
    if (cmd === 'send_message') {
      args.stream.onmessage('partial')
      return pending
    }
    if (cmd === 'cancel_turn') resolve()
  }) as typeof invoke)
  render(<App />)
  await screen.findAllByText('67%')
  await user.click(screen.getByRole('button', { name: 'Чат' }))
  await user.click(screen.getByRole('button', { name: 'Контекст' }))
  await user.click(screen.getByLabelText('Заметка проекта'))
  await user.click(screen.getByRole('button', { name: 'Применить' }))
  expect(screen.getByDisplayValue('Private note')).toBeDefined()
  await user.selectOptions(screen.getByLabelText('Получатель'), 'b')
  await user.click(screen.getByRole('button', { name: 'Перейти' }))
  expect(screen.queryByDisplayValue('Private note')).toBeNull()
  await user.type(screen.getByLabelText('Сообщение'), 'hello{Enter}')
  await screen.findByText('partial')
  expect(invoke).toHaveBeenCalledWith('send_message', expect.objectContaining({
    request: expect.objectContaining({ profile: 'b', identity: 'b', context: '', text: 'hello', project: 'atlas' }),
  }))
  await user.click(screen.getByRole('button', { name: 'Остановить' }))
  await screen.findByRole('button', { name: 'Отправить' })
  expect(invoke).toHaveBeenCalledWith('cancel_turn', expect.objectContaining({ operation: expect.any(String) }))
})

it('restores scoped drafts and only proposes completed turns newer than the target cursor', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.projects[0]!.turns = 3
  const status = (id: string) => ({
    ready: true, version: '1', identity: id, user: 'user-' + id, space: '', plan: 'Pro',
    windows: [], seen: { atlas: id === 'a' ? 1 : 0 },
  })
  let reject = true
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return status(args.profile)
    if (cmd === 'history') return [
      { id: 1, profile: 'a', text: 'first', answer: 'redact me', state: 'done' },
      { id: 2, profile: 'a', text: 'partial', answer: 'interrupted', state: 'stopped' },
      { id: 3, profile: 'b', text: 'last', answer: 'handoff', state: 'done' },
    ]
    if (cmd === 'choose_profile') {
      if (reject) throw 'Смена входа'
      return [state, status(args.choice.profile)]
    }
    throw new Error('Unexpected send')
  }) as typeof invoke)
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Чат/ }))
  await screen.findByText('handoff')
  const input = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
  const picker = screen.getByLabelText('Получатель') as HTMLSelectElement
  await user.type(input, 'draft A')
  await user.selectOptions(picker, 'b')
  const preview = () => (screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value
  expect(preview()).toContain('redact me')
  expect(preview()).not.toContain('interrupted')
  await user.click(screen.getByText('Перейти с контекстом'))
  await screen.findByText('Смена входа', { selector: 'dialog p' })
  expect(picker.value).toBe('a')
  expect(input.value).toBe('draft A')
  reject = false
  await user.clear(screen.getByLabelText('Предпросмотр контекста'))
  await user.type(screen.getByLabelText('Предпросмотр контекста'), 'approved')
  await user.click(screen.getByText('Перейти с контекстом'))
  expect(picker.value).toBe('b')
  expect(input.value).toBe('')
  expect(screen.getByDisplayValue('approved')).toBeDefined()
  await user.type(input, 'draft B')
  await user.click(screen.getByText('Вернуться'))
  expect(preview()).toContain('handoff')
  expect(preview()).not.toContain('redact me')
  await user.click(screen.getByText('Без контекста'))
  expect(picker.value).toBe('a')
  expect(input.value).toBe('draft A')
  expect(screen.queryByDisplayValue('approved')).toBeNull()
  await user.click(screen.getByText('Forma'))
  expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('')
  expect(screen.queryByText('Вернуться')).toBeNull()
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message')).toBe(false)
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
