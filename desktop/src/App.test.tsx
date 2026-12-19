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
  localStorage.clear()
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

it('shows recovery only on the first confirmed refresh of the same enabled profile', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.profiles[1]!.enabled = false
  let check = 0
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') {
      check++
      return {
        ready: check > 1, identity: 'same', checkedAt: 100 + check, seen: {},
        windows: [{ label: '5 ч', left: check === 1 ? 0 : 90, reset: null }],
      }
    }
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('0%')
  const refresh = screen.getByRole('button', { name: 'Обновить список' })
  await user.click(refresh)
  await screen.findByText('Лимит восстановлен · 5 ч')
  await user.click(refresh)
  await waitFor(() => expect(check).toBe(3))
  await screen.findByText('90%')
  expect(screen.queryByText(/Лимит восстановлен/)).toBeNull()
})

it('retains the alert log and preferences across app restarts without repeating the notice', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.profiles[1]!.enabled = false
  let check = 100
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      identity: 'same', checkedAt: ++check, seen: {}, ready: true,
      windows: [{ label: 'Неделя', left: 14, reset: null }],
    }
  }) as typeof invoke)
  const first = render(<App />)
  await screen.findByText('Неделя · осталось 14%')
  await user.click(screen.getByText('Уведомления о лимитах'))
  await user.click(await screen.findByLabelText('5%'))
  first.unmount()
  render(<App />)
  await screen.findByText('14%')
  expect(screen.queryByText('Неделя · осталось 14%')).toBeNull()
  await user.click(screen.getByText('Уведомления о лимитах'))
  expect((await screen.findByLabelText('5%') as HTMLInputElement).checked).toBe(false)
  expect(screen.getByText(/Неделя · осталось 14%/)).toBeDefined()
  await user.click(screen.getByText('Очистить всю историю квот'))
  expect(screen.queryByText(/Неделя · осталось 14%/)).toBeNull()
})

it('rechecks just the due profile on focus, without retrying a stale deadline', async () => {
  const state = seed()
  const now = Math.floor(Date.now() / 1000)
  vi.mocked(isTauri).mockReturnValue(true)
  const probes: string[] = []
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') {
      probes.push(args.profile)
      return {
        identity: args.profile, ready: true, checkedAt: now, seen: {},
        windows: [{ label: '5 ч', left: 80, reset: now + (args.profile === 'a' ? 60 : 5000) }],
      }
    }
  }) as typeof invoke)
  render(<App />)
  await screen.findAllByText('80%')
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime((now + 90) * 1000)
    window.dispatchEvent(new Event('focus'))
    await screen.findByText(/Время сброса прошло/)
    await waitFor(() => expect(probes).toEqual(['a', 'b', 'a']))
    window.dispatchEvent(new Event('focus'))
    await screen.findByText(/Время сброса прошло/)
    expect(probes).toEqual(['a', 'b', 'a'])
  } finally { vi.useRealTimers() }
})

describe('Account setup', () => {
  const loggedOut = { user: '', login: "CODEX_HOME='/example/one' codex login", identity: '', ready: false,
    checkedAt: 1, windows: [], seen: {}, version: '1', reason: 'Требуется вход' }
  const missing = { ...loggedOut, login: null, version: '', missingCli: true }
  const signedIn = { ...loggedOut, login: null, identity: 'demo', user: 'one@example.org',
    space: '', plan: 'plus', ready: true, reason: '' }
  const initial = () => {
    const data = seed()
    data.profiles[0]!.enabled = false
    data.profiles[1]!.enabled = false
    data.profiles.push({ ...data.profiles[0]!, id: 'one', name: '1', enabled: true })
    return data
  }

  it('walks an existing profile through installation and browser login and selects it for chat', async () => {
    const user = userEvent.setup()
    const state = initial()
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(state).mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(loggedOut).mockResolvedValueOnce(undefined).mockResolvedValueOnce(signedIn)
      .mockResolvedValueOnce([state, signedIn])
    render(<App />)
    await screen.findByText('Установите Codex CLI')
    expect(screen.getByText('ChatGPT · 1')).toBeDefined()
    expect(screen.queryByText('Мои профили')).toBeNull()
    await user.click(screen.getByText('Проверить установку'))
    await user.click(await screen.findByText('Войти через ChatGPT'))
    expect(invoke).toHaveBeenCalledWith('login_profile', { profile: 'one' })
    expect(await screen.findByText(/one@example.org/)).toBeDefined()
    await user.click(screen.getByText('Открыть чат'))
    expect((await screen.findByLabelText('Получатель') as HTMLSelectElement).value).toBe('one')
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('opens the guide for the new account even with another ready profile', async () => {
    const user = userEvent.setup()
    const state = seed()
    state.profiles[1]!.enabled = false
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'apply_change') return { ...state, profiles: [...state.profiles, initial().profiles[2]] }
      if (cmd === 'inspect_profile') return args.profile === 'one' ? loggedOut : signedIn
    }) as typeof invoke)
    render(<App />)
    await user.click(await screen.findByText('Добавить профиль'))
    await user.type(screen.getByPlaceholderText('Рабочий'), '1')
    await user.click(screen.getByText('Продолжить'))
    await screen.findByText('Войти через ChatGPT')
    await user.click(screen.getByText('Войти через терминал'))
    expect(screen.getByText(loggedOut.login)).toBeDefined()
    await user.click(screen.getByText('Все профили'))
    await user.click(screen.getByText('Как подключить'))
    expect(screen.getByText('ChatGPT · 1')).toBeDefined()
  })

  it('does not replace a connected account when quota is exhausted', async () => {
    const user = userEvent.setup()
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(initial()).mockResolvedValueOnce({
      ...signedIn, ready: false, reason: 'Лимит исчерпан',
    })
    render(<App />)
    await user.click(await screen.findByText('Как подключить'))
    await screen.findByText('Вход выполнен, чат недоступен')
    expect(screen.queryByText('Войти через ChatGPT')).toBeNull()
    expect(screen.queryByText('Открыть чат')).toBeNull()
  })
})
