import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { useStreams } from './state/streams'
import { Answer } from './features/Message'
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
    chats: ['atlas','forma'].map(id => ({
      id, project: id, task: { goal: '', decisions: '', next: '' }, title: '', pinned: false, archived: false, turns: 0, model: null, effort: null,
    })),
    projects: [
      { id: 'atlas', name: 'Atlas', restricted: false, allowed: [], note: '', folder: null, blocked: [], policy: 0, pinned: null, turns: 0 },
      { id: 'forma', name: 'Forma', restricted: true, allowed: ['a'], note: '', folder: null, blocked: [], policy: 0, pinned: 'a', turns: 0 },
    ],
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(isTauri).mockReturnValue(false)
  localStorage.clear()
  useStreams.setState({ jobs: {}, status: {}, errors: {}, view: undefined })
  useWorkspace.setState({ data: null, busy: false, error: '', projectId: '', chatId: '' })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.mocked(invoke).mockResolvedValueOnce(seed())
})
afterEach(cleanup)

describe('Workspace', () => {
  it('runs a local chat without a Codex login and saves it only for this project', async () => {
    const user = userEvent.setup()
    const model = { name: 'qwen2.5:1.5b', digest: 'abc' }
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'ollama_models') return [model]
      if (cmd === 'local_document') return { version: 1, body: args.change?.[1] ?? '{}' }
      if (cmd === 'ollama_chat') {
        args.stream.onmessage('Ответ')
        return 'Ответ'
      }
    }) as typeof invoke)
    render(<App />)
    await user.click(await screen.findByText('Ollama и агенты'))
    await user.type(await screen.findByLabelText('Сообщение для Ollama'), 'Привет')
    await user.click(screen.getByText('Отправить локально'))
    await screen.findByText('История проекта')
    expect(invoke).toHaveBeenCalledWith('ollama_chat', expect.objectContaining({
      model, messages: [{ role: 'user', content: 'Привет' }],
    }))
    expect(invoke).toHaveBeenCalledWith('local_document', {
      project: 'atlas', section: 'chat', change: [1, JSON.stringify({ rows: [{ model, text: 'Привет', answer: 'Ответ' }] })],
    })
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('requires confirmation of the selected backup and keeps the dialog usable on failure', async () => {
    const user = userEvent.setup()
    const first = { id: 'one', created: 1710000000000, bytes: 4096 }
    const second = { id: 'two', created: 1720000000000, bytes: 8192 }
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'list_backups') return [first]
      if (cmd === 'backup_workspace') return [second, first]
      if (cmd === 'restore_workspace') throw 'Копия повреждена'
      return []
    }) as typeof invoke)
    render(<App />)
    await user.click(await screen.findByLabelText('Настройки'))
    await user.click(screen.getByText('Резервные копии'))
    await screen.findByLabelText('Сохранённые копии')
    await user.click(screen.getByText('Создать копию'))
    await screen.findByText('Копия сохранена и проверена.')
    await user.click(screen.getByText('Восстановить…'))
    await user.selectOptions(screen.getByLabelText('Сохранённые копии'), 'one')
    expect(screen.queryByText('Заменить базу')).toBeNull()
    await user.click(screen.getByText('Восстановить…'))
    await user.click(screen.getByText('Отмена'))
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'restore_workspace')).toBe(false)
    await user.click(screen.getByText('Восстановить…'))
    await user.click(screen.getByText('Заменить базу'))
    await screen.findByText('Копия повреждена')
    expect(invoke).toHaveBeenCalledWith('restore_workspace', { id: 'one', revision: 3 })
    await user.click(screen.getByText('Готово'))
    expect(screen.queryByText('Создать копию')).toBeNull()
  })

  it('restores the selected theme independently of the current chat', async () => {
    const user = userEvent.setup()
    const first = render(<App />)
    expect(document.documentElement.dataset.theme).toBe('standard')
    await user.click(await screen.findByLabelText('Настройки'))
    await user.click(screen.getByText('Кастомизация'))
    for (const [label, id] of [['Codex', 'codex'], ['Claude Code', 'claude']] as const) {
      await user.click(screen.getByRole('button', { name: label }))
      expect(document.documentElement.dataset.theme).toBe(id)
      expect(localStorage.getItem('theme')).toBe(id)
    }
    first.unmount()
    vi.mocked(invoke).mockResolvedValueOnce(seed())
    render(<App />)
    await screen.findByText('Чем могу помочь?')
    expect(document.documentElement.dataset.theme).toBe('claude')
  })

  it('previews, cancels and persists a custom theme with its own identity', async () => {
    localStorage.setItem('theme', 'codex')
    const user = userEvent.setup()
    const first = render(<App />)
    const root = document.documentElement
    const click = async (name: string) => user.click(await screen.findByRole('button', { name }))
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    await click('Настройки')
    await click('Кастомизация')
    await click('Создать тему')
    fill('Акцент', '#9e83ff')
    expect(root.style.getPropertyValue('--accent')).toBe('#9e83ff')
    await click('Отмена')
    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(root.dataset.theme).toBe('codex')
    await click('Создать тему')
    fill('Название темы', 'Codex')
    expect(screen.getByText('Это название уже занято.')).toBeDefined()
    fill('Название темы', 'Сирень')
    fill('Акцент', '9e83ff')
    await click('Сохранить тему')
    await click('Готово')
    first.unmount()
    vi.mocked(invoke).mockResolvedValueOnce(seed())
    render(<App />)
    expect(root.dataset.theme).toBe('codex')
    expect(root.style.getPropertyValue('--accent')).toBe('#9e83ff')
    await click('Настройки')
    await click('Кастомизация')
    await click('Изменить Сирень')
    fill('Название темы', 'Сумерки')
    await click('Сохранить')
    await click('Удалить Сумерки')
    await click('Удалить')
    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(root.dataset.theme).toBe('codex')
    expect(screen.queryByText('Сумерки')).toBeNull()
  })

  it('opens a recent chat from another project and searches with a collapsed sidebar', async () => {
    const user = userEvent.setup()
    const state = seed()
    state.chats[0]!.title = 'План'
    state.chats[1]!.title = 'Проработка идеи'
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(state)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Проработка идеи' }))
    expect(useWorkspace.getState().projectId).toBe('forma')
    expect(document.querySelectorAll('.thread.current')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Скрыть панель' }))
    await user.keyboard('{Control>}k{/Control}')
    const search = screen.getByRole('textbox', { name: 'Поиск чатов' })
    expect(document.activeElement).toBe(search)
    await user.type(search, 'atlas')
    expect(screen.queryByRole('button', { name: 'Проработка идеи' })).toBeNull()
    await user.click(screen.getByTitle('Atlas / План'))
    expect(useWorkspace.getState().chatId).toBe('atlas')
  })

  it('keeps the active model, reasoning level and draft scoped to their chat', async () => {
    const user = userEvent.setup()
    const state = seed()
    useWorkspace.setState({ projectId: 'atlas', chatId: 'atlas' })
    state.chats.push({ ...state.chats[0]!, id: 'sibling', title: 'Второй чат' })
    const models = [
      { id: 'one', label: 'One', default: true, efforts: ['low'], preferred: 'low' },
      { id: 'two', label: 'Two', default: false, efforts: ['medium', 'high'], preferred: 'medium' },
    ]
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'inspect_profile') return { models, ready: true, identity: args.profile, version: '1',
        user: 'studio', plan: 'Pro', windows: [] }
      if (cmd === 'apply_change') {
        const { type, id, model, effort } = args.change
        if (type !== 'setModel' || id !== 'atlas') throw Error('Unexpected change')
        state.chats = state.chats.map(c => c.id === id ? { ...c, model, effort } : c)
        return { ...state }
      }
      throw Error('Unexpected IPC')
    }) as typeof invoke)
    render(<App />)
    await screen.findByText('One')
    await user.type(screen.getByLabelText('Сообщение'), 'черновик')
    await user.click(screen.getByLabelText('Выбрать модель'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'One' }))
    await user.keyboard('{ArrowDown}{Enter}')
    expect(invoke).toHaveBeenLastCalledWith('apply_change', {
      revision: 3, change: { type: 'setModel', id: 'atlas', model: 'two', effort: 'medium' },
    })
    await user.click(screen.getByLabelText('Выбрать модель'))
    await user.click(screen.getByRole('button', { name: /Рассуждение/ }))
    await user.click(screen.getByRole('button', { name: 'Высокий' }))
    await user.click(screen.getAllByTitle('Atlas / Второй чат')[0]!)
    expect(screen.getByText('One')).toBeDefined()
    expect(screen.queryByDisplayValue('черновик')).toBeNull()
    await user.click(screen.getByTitle('Atlas / Новый чат'))
    expect(screen.getByText('Two')).toBeDefined()
    expect(screen.getByText('Высокий')).toBeDefined()
    expect(screen.getByDisplayValue('черновик')).toBeDefined()
  })

  it('formats answers and code without loading remote images or active content', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(navigator.clipboard, 'writeText')
    const { container } = render(<Answer text={[
      '## Ответ', '', '**Список**', '', '```ts', 'const a = 1', '```', '',
      '![пиксель](https://example.org/a.png) [клик](javascript:alert)', '<script>alert(1)</script>',
    ].join('\n')} />)
    expect(screen.getByRole('heading', { name: 'Ответ' })).toBeDefined()
    expect(container.querySelector('img,script,a')).toBeNull()
    expect(container.querySelector('strong')?.textContent).toBe('Список')
    await user.click(screen.getByRole('button', { name: 'Копировать код' }))
    expect(copy).toHaveBeenCalledWith('const a = 1\n')
  })

  it('resizes the sidebar by keyboard, clamps it and resets to theme defaults', async () => {
    const user = userEvent.setup()
    render(<App />)
    const handle = await screen.findByRole('separator', { name: 'Ширина боковой панели' })
    handle.setPointerCapture = vi.fn()
    handle.focus()
    await user.keyboard('{End}')
    expect(localStorage.getItem('sidebar-width')).toBe('488')
    await user.keyboard('{Home}')
    expect(localStorage.getItem('sidebar-width')).toBe('204')
    await user.dblClick(handle)
    expect(localStorage.getItem('sidebar-width')).toBeNull()
  })

  it('only offers allowed profiles and confirms pausing an existing pin', async () => {
    const user = userEvent.setup()
    const off = seed()
    off.profiles[0]!.enabled = false
    vi.mocked(invoke).mockResolvedValueOnce(off)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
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
      revision: 3, change: { type: 'access', project: 'atlas', restricted: true, allowed: [], blocked: [] },
    })
  })

  it('keeps unsaved notes open when the native revision check fails', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockRejectedValueOnce('Обновите список.')
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Заметка проекта' }))
    const field = screen.getByLabelText('Текст заметки') as HTMLTextAreaElement
    await user.type(field, 'Следующий шаг')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(field.value).toBe('Следующий шаг')
  })

  it('reads history for the selected project only', async () => {
    const state = seed()
    state.chats[0]!.turns = 1
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(state).mockResolvedValueOnce([
      { id: 5, text: 'Тест', profile: 'a', context: '', answer: 'Только Atlas', state: 'done', created: 1 },
    ])
    const user = userEvent.setup()
    render(<App />)

    await screen.findByText('Только Atlas')
    expect(invoke).toHaveBeenLastCalledWith('history', { chat: 'atlas' })
    await user.click(screen.getByRole('button', { name: 'Forma' }))
    await waitFor(() => expect(screen.queryByText('Только Atlas')).toBeNull())
    expect(screen.getByText('Чем могу помочь?')).toBeDefined()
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
    if (cmd === 'approve_context') return 'approved-token'
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }], ready: true, version: '1', identity: args.profile, user: 'user-' + args.profile, space: '', plan: 'Pro',
      windows: [{ label: 'Неделя', left: 67, reset: null }],
    }
    if (cmd === 'choose_profile') return [state, { models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }], ready: true, identity: args.choice.profile, user: 'user-b', plan: 'Pro', space: '', version: '1', windows: [] }]
    if (cmd === 'send_message') {
      args.stream.onmessage('partial')
      return pending
    }
    if (cmd === 'cancel_turn') resolve()
  }) as typeof invoke)
  render(<App />)
  await screen.findAllByText('67%')

  await user.click(screen.getByRole('button', { name: 'Контекст' }))
  await user.click(screen.getByRole('checkbox', { name: 'Заметка проекта' }))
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
  await user.keyboard('{Control>}k{/Control}{Escape}')
  expect(invoke).not.toHaveBeenCalledWith('cancel_turn', expect.anything())
  expect(document.activeElement).toBe(screen.getByLabelText('Сообщение'))
  await user.keyboard('{Escape}')
  await screen.findByRole('button', { name: 'Отправить' })
  expect(invoke).toHaveBeenCalledWith('cancel_turn', expect.objectContaining({ operation: expect.any(String) }))
})

it('restores scoped drafts and only proposes completed turns newer than the target cursor', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.chats[0]!.turns = 3
  const status = (id: string) => ({
    models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }], ready: true, version: '1', identity: id, user: 'user-' + id, space: '', plan: 'Pro',
    windows: [],
  })
  let reject = true
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'approve_context') return 'approved-token'
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return status(args.profile)
    if (cmd === 'history') return [
      { id: 1, profile: 'a', cursor: 'a', text: 'first', answer: 'redact me', state: 'done' },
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

it('runs two chats independently, keeps drafts and only stops the current operation', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.chats[0]!.title = 'First'
  state.chats[1]!.title = 'Second'
  const pending = new Map<string, { op: string, resolve: () => void }>()
  const results: Record<string, unknown[]> = {}
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return structuredClone(state)
    if (cmd === 'inspect_profile') return { models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [] }
    if (cmd === 'history') return results[args.chat] ?? []
    if (cmd === 'send_message') {
      const { chat, operation, text } = args.request
      args.stream.onmessage('partial-' + chat)
      await new Promise<void>(resolve => pending.set(chat, { op: operation, resolve }))
      results[chat] = [{ id: 1, profile: 'a', cursor: 'a', text, answer: 'final-' + chat, state: 'done' }]
      state.chats.find(c => c.id === chat)!.turns++
      state.revision++
      return
    }
    if (cmd === 'cancel_turn') {
      expect(args.operation).toBe(pending.get('forma')?.op)
      pending.get('forma')?.resolve()
    }
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Model')
  const input = () => screen.getByLabelText('Сообщение')
  await user.type(input(), 'question A{Enter}')
  await screen.findByText('partial-atlas')
  await user.type(input(), 'next draft')
  await user.click(screen.getByLabelText('Настройки'))
  await user.click(screen.getByText('Кастомизация'))
  await user.click(screen.getByRole('button', { name: 'Codex' }))
  await user.click(screen.getByText('Готово'))
  await user.click(screen.getByRole('button', { name: /Аккаунты/ }))
  await user.click(screen.getByTitle('Forma / Second'))
  expect(screen.queryByText('partial-atlas')).toBeNull()
  await user.type(input(), 'question B{Enter}')
  await screen.findByText('partial-forma')
  await user.click(screen.getByLabelText('Остановить'))
  await screen.findByText('final-forma')
  await user.click(screen.getAllByTitle('Atlas / First')[0]!)
  await screen.findByText('partial-atlas')
  expect(screen.getByDisplayValue('next draft')).toBeDefined()
  pending.get('atlas')!.resolve()
  await screen.findByText('final-atlas')
  expect(screen.queryByText('final-forma')).toBeNull()
  expect(screen.getAllByText('question A')).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Контекст' }))
  expect((screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value).toBe('')
  await user.click(screen.getByRole('button', { name: 'Закрыть' }))
  expect(screen.getByDisplayValue('next draft')).toBeDefined()
})
it('adds only selected context, binds it to the local Git state and excludes the folder path', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.projects[0]!.folder = 'C:/private/repository'
  state.projects[0]!.note = 'Private project note'
  state.chats[0]!.task = { goal: 'Draft a plan', decisions: 'No network', next: 'Write tests' }
  const requests: { context: string, approval: string | null }[] = []
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return { models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [] }
    if (cmd === 'repository_status') return { branch: 'main', head: 'abc123456', changes: 3, stamp: 'git-state' }
    if (cmd === 'approve_context') {
      expect(args.review.stamp).toBe('git-state')
      expect(args.review.identity).toBe('a')
      return 'one-time'
    }
    if (cmd === 'send_message') { requests.push(args.request); return }
    throw Error('Unexpected command')
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Model')
  await user.click(screen.getByRole('button', { name: 'Контекст' }))
  await user.click(await screen.findByLabelText('Карточка задачи', { selector: 'input' }))
  const preview = screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(preview.value).toContain('Write tests')
  expect(preview.value).not.toContain('main')
  await user.click(screen.getByLabelText('Ветка, коммит и число правок'))
  const selected = preview.value
  expect(selected).toContain('abc123456')
  expect(selected).not.toContain('Private project note')
  expect(selected).not.toContain('C:/private')
  await user.click(screen.getByText('Применить'))
  await user.type(screen.getByLabelText('Сообщение'), 'one{Enter}')
  await screen.findByRole('button', { name: 'Отправить' })
  await user.type(screen.getByLabelText('Сообщение'), 'two{Enter}')
  await waitFor(() => expect(requests.length).toBe(2))
  expect(requests[0]).toMatchObject({ context: selected, approval: 'one-time' })
  expect(requests[1]).toMatchObject({ context: '', approval: null })
})

it('reuses blank composers without cluttering search, keeping named chats, tasks and drafts', async () => {
  const user = userEvent.setup()
  const state = seed()
  const blank = state.chats[0]!
  state.chats.unshift({ ...blank, id: 'existing', title: 'История проекта' })
  state.chats.push({ ...blank, id: 'old-empty' }, { ...blank, id: 'task', task: { ...blank.task, goal: 'Important' } })
  const changes: string[] = []
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return { models: [], identity: args.profile, plan: 'Pro', windows: [], ready: true }
    if (cmd === 'apply_change') {
      expect(args.change.type).toBe('reuseChat')
      changes.push(args.change.id)
      return { ...state, revision: ++state.revision }
    }
    throw Error(cmd)
  }) as typeof invoke)
  render(<App />)
  const rows = () => screen.queryAllByTitle('Atlas / Новый чат')
  const goBack = () => user.click(screen.getAllByTitle('Atlas / История проекта')[0]!)
  await screen.findByText('Чем могу помочь?')
  expect(rows()).toHaveLength(1) // task only
  await user.keyboard('{Control>}n{/Control}')
  expect(rows()).toHaveLength(2)
  await user.type(screen.getByLabelText('Сообщение'), '   ')
  await goBack()
  expect(rows()).toHaveLength(1)
  await user.keyboard('{Control>}k{/Control}')
  expect(rows()).toHaveLength(1)
  await user.keyboard('{Escape}')
  await user.click(screen.getByLabelText('Создать чат'))
  expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('')
  await user.type(screen.getByLabelText('Сообщение'), 'оставь меня')
  await goBack()
  expect(rows()).toHaveLength(2)
  await user.click(screen.getByLabelText('Новый чат в проекте Atlas'))
  expect(changes).toEqual(['atlas','atlas','old-empty'])
  expect(rows()).toHaveLength(3)
  await user.click(rows()[0]!)
  expect(screen.getByDisplayValue('оставь меня')).toBeDefined()
  expect(rows()).toHaveLength(2)
})

it('routes tray and keyboard choices through project access and reviewed context', async () => {
  const state = seed()
  const user = userEvent.setup()
  state.profiles.push({...state.profiles[0]!, id:'paused', name:'Отключённый', enabled:false})
  state.projects[0]!.blocked = ['b']
  const profile = (id: string) => ({
    identity: id, ready: true, version:'1', user: id + '@example.org', plan:'Pro', space:'studio@example.org', models:[], windows:[],
  })
  let tray!: { onmessage: (value: string) => void }
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'connect_tray') { tray = args.channel; return true }
    if (cmd === 'inspect_profile') return profile(args.profile)
    if (cmd === 'choose_profile') return [state, profile(args.choice.profile)]
    throw Error('Unexpected request')
  }) as typeof invoke)
  render(<App />)
  await screen.findByText(/a@example.org/)
  await user.click(screen.getByLabelText('Настройки'))
  await user.click(screen.getByLabelText('Скрывать адреса аккаунтов'))
  await user.click(screen.getByText('Готово'))
  expect(document.body.textContent).not.toContain('example.org')
  expect(localStorage.getItem('daily-settings')).toContain('"masked":true')
  await act(async () => tray.onmessage('search'))
  expect(screen.queryByLabelText('Выбрать профиль Отключённый')).toBeNull()
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
  await screen.findByText('Перейти в Личный')
  expect(screen.queryByLabelText('Предпросмотр контекста')).toBeNull()
  expect(document.body.textContent).not.toContain('example.org')
  await act(async () => tray.onmessage('accounts'))
  expect(screen.queryByText('Пул аккаунтов')).toBeNull()
  await user.click(screen.getByText('Перейти'))
  await waitFor(() => expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('b'))
  await user.click(screen.getByText('Forma'))
  await user.keyboard('{Control>}k{/Control}')
  expect(screen.getByLabelText('Выбрать профиль Студия')).toBeDefined()
  expect(screen.queryByLabelText('Выбрать профиль Личный')).toBeNull()
  await user.keyboard('{Escape}')
  await act(async () => tray.onmessage('accounts'))
  await screen.findByText('Пул аккаунтов')
  expect(document.body.textContent).not.toContain('example.org')
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message' || cmd === 'approve_context')).toBe(false)
})

it('expires known limits on wake until a fresh CLI response, skipping paused profiles', async () => {
  const state = seed()
  state.profiles[1]!.enabled = false
  let probes = 0
  let resume!: () => void
  const next = new Promise<void>(ok => {resume = ok})
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') {
      expect(args.profile).toBe('a')
      probes++
      if (probes > 1) await next
      return { user:'A', identity:'A', plan:'Pro', ready:true, models:[], checkedAt:Date.now()/1000,
        windows:[{ label:'Неделя', reset:Date.now()/1000 + 60, left:probes === 1 ? 35 : 80 }] }
    }
    return false
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('35%')
  vi.useFakeTimers()
  try {
    vi.setSystemTime(Date.now()+120_000)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByText(/Лимиты устарели/)).toBeDefined()
    expect(screen.queryByText('35%')).toBeNull()
    expect((screen.getByLabelText('Контекст') as HTMLButtonElement).disabled).toBe(true)
    expect(probes).toBe(2)
    await act(async () => { resume() })
    expect(screen.getByText('80%')).toBeDefined()
    expect(screen.queryByText(/Лимиты устарели/)).toBeNull()
  } finally { vi.useRealTimers() }
})

describe('Account setup', () => {
  const loggedOut = { user: '', login: "CODEX_HOME='/example/one' codex login", identity: '', ready: false,
    checkedAt: 1, windows: [], models: [], version: '1', reason: 'Требуется вход' }
  const missing = { ...loggedOut, login: null, version: '', missingCli: true }
  const signedIn = { ...loggedOut, login: null, identity: 'demo', user: 'one@example.org',
    models: [{ id: 'm', label: 'Test Model', default: true, efforts: ['low'], preferred: 'low' }],
    space: '', plan: 'plus', ready: true, reason: '' }
  const initial = () => {
    const data = seed()
    data.profiles[0]!.enabled = false
    data.profiles[1]!.enabled = false
    data.profiles.push({ ...data.profiles[0]!, id: 'one', name: '1', enabled: true })
    return data
  }
  function mock(state: Snapshot, respond: (cmd: string, args: any) => unknown) {
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) =>
      cmd === 'workspace' ? state :
      cmd === 'apply_change' && args.change.type === 'webSlot' ? {
        ...state,revision:state.revision+1,projects:state.projects.map(p=>p.id===args.change.project?{...p,webSlot:args.change.slot}:p),
      } : respond(cmd, args)) as typeof invoke)
  }

  it('saves a local exchange in the internal chat and never sends the project note implicitly', async () => {
    const user = userEvent.setup()
    const state = initial()
    state.projects[0]!.note = 'Личная заметка'
    const model = {name:'qwen2.5:1.5b',digest:'abc'}
    const turns: unknown[] = []
    mock(state,(cmd,args)=>{
      if (cmd === 'inspect_profile') return signedIn
      if (cmd === 'ollama_models') return [model]
      if (cmd === 'ollama_chat') return 'Ответ модели'
      if (cmd === 'history') return turns
      if (cmd === 'record_external_turn') {
        turns.push({...args.request,profile:args.request.source,id:1,state:'done',created:1,model:model.name})
        return {...state,revision:4,chats:[{...state.chats[0]!,turns:1}]}
      }
    })
    render(<App/>)
    await user.selectOptions(await screen.findByLabelText('Получатель'),'auto')
    await user.type(await screen.findByLabelText('Сообщение'),'Привет')
    await user.click(await screen.findByText('Отправить'))
    await screen.findByText('Ответ модели')
    expect(invoke).toHaveBeenCalledWith('ollama_chat',expect.objectContaining({model,messages:[{role:'user',content:'Привет'}]}))
    expect(invoke).toHaveBeenCalledWith('record_external_turn',{request:{
      project:'atlas',chat:'atlas',source:'ollama:qwen2.5:1.5b',revision:3,text:'Привет',answer:'Ответ модели',
    }})
    expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
  })

  it('selects a web slot by task, previews context and records only a manually returned answer', async ()=>{
    const user = userEvent.setup()
    const state = initial()
    state.projects[0]!.note='Заметка для проверки'
    mock(state,cmd=>cmd==='inspect_profile'?signedIn:cmd==='record_external_turn'?state:undefined)
    render(<App/>)
    await user.selectOptions(await screen.findByLabelText('Получатель'),'website')
    await user.selectOptions(screen.getByLabelText('Код и анализ'),'2')
    await user.type(screen.getByLabelText('Сообщение'),'Исправь код на Python')
    await user.click(screen.getByText('Добавить память'))
    expect((screen.getByLabelText('Память для передачи') as HTMLTextAreaElement).value).toContain('Заметка для проверки')
    await user.click(screen.getByText('Убрать память'))
    await user.click(screen.getByText('Скопировать и открыть Web 2'))
    await user.click(await screen.findByText('В Пульт'))
    expect(await navigator.clipboard.readText()).toBe('Исправь код на Python')
    expect(invoke).not.toHaveBeenCalledWith('record_external_turn',expect.anything())
    await user.type(await screen.findByLabelText('Ответ для истории'),'Готово')
    await user.click(screen.getByText('Сохранить в чат'))
    expect(invoke).toHaveBeenCalledWith('record_external_turn',{request:{
      project:'atlas',chat:'atlas',source:'web:2',revision:3,text:'Исправь код на Python',answer:'Готово',
    }})
    expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
  })

  it('routes a coding request through the verified Codex profile with a one-time context approval',async()=>{
    const user=userEvent.setup()
    const state=initial()
    state.projects[0]!.note='Пример'
    mock(state,cmd=>cmd==='inspect_profile'?signedIn:cmd==='approve_context'?'approved':cmd==='ollama_models'?[{name:'fast',digest:'abc'}]:undefined)
    render(<App/>)
    await user.selectOptions(await screen.findByLabelText('Получатель'),'auto')
    await user.type(screen.getByLabelText('Сообщение'),'Исправь код на Python')
    await user.click(await screen.findByText('Добавить память'))
    await user.click(screen.getByText('Отправить'))
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('send_message',expect.objectContaining({request:expect.objectContaining({
      profile:'one',approval:'approved',context:expect.stringContaining('Пример'),text:'Исправь код на Python',
    })})))
    expect(invoke).not.toHaveBeenCalledWith('ollama_chat',expect.anything())
  })
  it('keeps restricted projects out of the automatic web handoff',async()=>{
    const user=userEvent.setup()
    const state=initial()
    state.projects[0]!.restricted=true
    mock(state,cmd=>cmd==='ollama_models'?[]:undefined)
    render(<App/>)
    await user.selectOptions(await screen.findByLabelText('Получатель'),'auto')
    await user.type(screen.getByLabelText('Сообщение'),'Проверь код')
    await screen.findByText('Нет доступного получателя')
    expect((screen.getByText('Отправить') as HTMLButtonElement).disabled).toBe(true)
    expect(invoke).not.toHaveBeenCalledWith('web_chat',expect.anything())
  })

  it('opens the website in one click, saves only the project slot and skips CLI on restart', async () => {
    const user = userEvent.setup()
    const state = initial()
    mock(state, cmd => cmd === 'inspect_profile' ? loggedOut : undefined)
    const view = render(<App />)
    await screen.findByLabelText('Веб-аккаунт')
    await user.click(screen.getByRole('button', { name:'Перейти к Codex Web' }))
    const menu = await screen.findByLabelText('Активный веб-аккаунт')
    expect(invoke).toHaveBeenCalledWith('web_chat',{slot:1})
    await user.selectOptions(menu,'2')
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('apply_change',{revision:4,change:{type:'webSlot',project:'atlas',slot:2}}))
    await user.click(screen.getByText('В Пульт'))
    expect((await screen.findByLabelText('Получатель') as HTMLSelectElement).value).toBe('website')
    expect(vi.mocked(invoke).mock.calls.some(([cmd])=>['login_web_profile','login_profile','choose_profile','send_message'].includes(cmd))).toBe(false)
    view.unmount()
    localStorage.clear()
    const saved=useWorkspace.getState().data!
    mock(saved, cmd => cmd === 'inspect_profile' ? loggedOut : undefined)
    render(<App/>)
    await screen.findByLabelText('Получатель')
    expect(invoke).not.toHaveBeenCalledWith('web_chat',expect.anything())
    await user.click(screen.getByRole('button', { name:'Перейти к Codex Web' }))
    await screen.findByLabelText('Активный веб-аккаунт')
    expect(invoke).toHaveBeenCalledWith('web_chat',{slot:2})
    expect(invoke).not.toHaveBeenCalledWith('login_web_profile',expect.anything())
  })

  it('never binds a slot when the native website fails to open',async()=>{
    const user=userEvent.setup()
    mock(initial(),cmd=>{
      if(cmd==='web_chat') throw 'Ошибка окна'
      if(cmd==='inspect_profile') return loggedOut
    })
    render(<App/>)
    await user.click(await screen.findByRole('button',{name:'Перейти к Codex Web'}))
    await screen.findByText('Ошибка окна')
    expect(invoke).not.toHaveBeenCalledWith('apply_change',expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('login_web_profile',expect.anything())
  })

  it('connects Web 2 by device confirmation and requires a verified recipient before using CLI', async () => {
    const user = userEvent.setup()
    const state = initial()
    let finish!: () => void
    let ready = false
    mock(state, (cmd, args) => {
      if (cmd === 'inspect_profile') return ready ? { ...signedIn, checkedAt: Math.floor(Date.now()/1000) } : loggedOut
      if (cmd === 'login_web_profile') {
        args.link.onmessage('TEST-1234')
        return new Promise<void>(resolve => { finish = () => { ready = true; resolve() } })
      }
      if (cmd === 'choose_profile') return [state, signedIn]
    })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Отдельный вход в Codex CLI'))
    await user.selectOptions(screen.getByLabelText('Веб-аккаунт'), '2')
    await user.click(await screen.findByText('Ввести код устройства для CLI · Web 2'))
    await screen.findByText('TEST-1234')
    expect(invoke).toHaveBeenCalledWith('web_chat', { slot: 2, device: true })
    expect(invoke).toHaveBeenCalledWith('login_web_profile', { profile: 'one', project: 'atlas', link: expect.anything() })
    expect(JSON.stringify(localStorage)).not.toContain('TEST-1234')
    expect(invoke).not.toHaveBeenCalledWith('choose_profile', expect.anything())
    await act(async () => finish())
    await screen.findByText(/one@example.org/)
    expect(screen.queryByText('TEST-1234')).toBeNull()
    await user.click(screen.getByText('Открыть чат'))
    expect((await screen.findByLabelText('Получатель') as HTMLSelectElement).value).toBe('one')
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('opens independent website sessions from chat without transmitting drafts or changing CLI identity', async () => {
    const user = userEvent.setup()
    mock(initial(), cmd => cmd === 'inspect_profile' ? signedIn : undefined)
    render(<App />)
    const recipient = await screen.findByLabelText('Получатель')
    const compose = await screen.findByLabelText('Сообщение')
    await user.type(compose, 'Личный черновик')
    await user.selectOptions(recipient, 'web:2')
    const active = await screen.findByLabelText('Активный веб-аккаунт')
    await user.selectOptions(active, '3')
    await user.click(screen.getByText('В Пульт'))
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'web_chat')).toEqual([
      ['web_chat', { slot: 2 }], ['web_chat', { slot: 3 }], ['web_chat', { slot: 0 }],
    ])
    expect((recipient as HTMLSelectElement).value).toBe('one')
    expect((compose as HTMLTextAreaElement).value).toBe('Личный черновик')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['login_profile','send_message','choose_profile'].includes(cmd))).toBe(false)
  })

  it('adds a web profile without CLI, restores its number without a request and never falls back on failure', async () => {
    const user = userEvent.setup()
    mock(initial(), cmd => cmd === 'inspect_profile' ? missing : undefined)
    const view = render(<App />)
    await screen.findByLabelText('Веб-аккаунт')
    await user.click(screen.getByText('Добавить веб-профиль'))
    await user.click(screen.getByText('Открыть веб-чат'))
    expect(invoke).toHaveBeenCalledWith('web_chat', { slot: 4 })
    await user.click(screen.getByText('В Пульт'))
    view.unmount()
    const saved = useWorkspace.getState().data!
    useWorkspace.setState({data:null})
    localStorage.clear()
    mock(saved, cmd => {
      if (cmd === 'inspect_profile') return missing
      if (cmd === 'web_chat') throw 'Профиль недоступен'
    })
    render(<App />)
    await screen.findByLabelText('Получатель')
    expect(invoke).not.toHaveBeenCalledWith('web_chat', expect.anything())
    await user.click(screen.getByRole('button',{name:'Перейти к Codex Web'}))
    expect((await screen.findByLabelText('Веб-аккаунт') as HTMLSelectElement).value).toBe('4')
    await screen.findByText('Профиль недоступен')
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'web_chat')).toEqual([['web_chat',{ slot: 4 }]])
    expect(invoke).not.toHaveBeenCalledWith('open_codex_web', expect.anything())
  })

  it('opens a blank internal chat only after verifying the selected ChatGPT account twice', async () => {
    const user = userEvent.setup()
    const state = seed()
    let loggedIn = false
    mock(state, (cmd, args) => {
      if (cmd === 'inspect_profile') return loggedIn && args.profile === 'b'
        ? { ...signedIn, checkedAt: Math.floor(Date.now() / 1000) } : loggedOut
      if (cmd === 'login_profile') loggedIn = true
      if (cmd === 'choose_profile') return [state, signedIn]
    })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Отдельный вход в Codex CLI'))
    await user.selectOptions(await screen.findByLabelText('Профиль чата'), 'b')
    expect(document.querySelector('input[type=password],input[type=email]')).toBeNull()
    await user.click(await screen.findByText('Войти и открыть чат'))
    expect((await screen.findByLabelText('Получатель') as HTMLSelectElement).value).toBe('b')
    expect(invoke).toHaveBeenCalledWith('login_profile', { profile: 'b', project: 'atlas' })
    expect(invoke).toHaveBeenCalledWith('choose_profile', { choice: {
      project: 'atlas', profile: 'b', revision: 3, identity: 'demo', version: '1', remember: false,
    } })
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'choose_profile')).toHaveLength(1)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['open_codex_web', 'send_message'].includes(cmd))).toBe(false)
  })

  it('shows the CLI reset time on Web without logging in again or opening an exhausted profile', async () => {
    const user = userEvent.setup()
    const reset = Math.floor(Date.now() / 1000) + 600
    mock(initial(), cmd => cmd === 'inspect_profile' ? { ...signedIn, ready: false,
      windows: [{ label: '5 ч', left: 0, reset }], reason: 'Лимит исчерпан' } : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Отдельный вход в Codex CLI'))
    await screen.findByText('Лимит исчерпан')
    expect(screen.getByText('0%')).toBeDefined()
    expect(screen.getByText(/^до /)).toBeDefined()
    expect(screen.queryByText('Открыть чат')).toBeNull()
    await user.click(screen.getByText('Проверить снова'))
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['login_profile', 'choose_profile', 'send_message'].includes(cmd))).toBe(false)
  })

  it('discards automatic chat opening after leaving the login screen', async () => {
    const user = userEvent.setup()
    let loggedIn = false
    let finish!: () => void
    mock(initial(), cmd => {
      if (cmd === 'inspect_profile') return loggedIn ? { ...signedIn, checkedAt: Math.floor(Date.now()/1000) } : loggedOut
      if (cmd === 'login_profile') return new Promise<void>(resolve => { finish = () => { loggedIn = true; resolve() } })
    })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Отдельный вход в Codex CLI'))
    await user.click(await screen.findByText('Войти и открыть чат'))
    await screen.findByText('Остановить вход')
    await user.click(screen.getByText('Все профили'))
    await act(async () => finish())
    await screen.findByText(/one@example.org/)
    expect(screen.getByText('Пул аккаунтов')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('choose_profile', expect.anything())
  })

  it('keeps a nonempty chat on manual confirmation and hides denied profiles', async () => {
    const user = userEvent.setup()
    const state = seed()
    state.chats[0]!.title = 'Important'
    state.projects[0]!.restricted = true
    state.projects[0]!.allowed = ['b']
    let loggedIn = false
    mock(state, cmd => {
      if (cmd === 'inspect_profile') return loggedIn ? { ...signedIn, checkedAt: Math.floor(Date.now()/1000) } : loggedOut
      if (cmd === 'login_profile') loggedIn = true
    })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Отдельный вход в Codex CLI'))
    expect((await screen.findByLabelText('Профиль чата') as HTMLSelectElement).options).toHaveLength(1)
    await user.click(await screen.findByText('Войти через ChatGPT'))
    await screen.findByText('Открыть чат')
    expect(invoke).toHaveBeenCalledWith('login_profile', { project: 'atlas', profile: 'b' })
    expect(invoke).not.toHaveBeenCalledWith('choose_profile', expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('runs two of three local steps and requires explicit approval for one Codex verification', async () => {
    const user = userEvent.setup()
    const state = initial()
    const account = { ...signedIn, windows: [{ label: 'Неделя', reset: null, left: 80 }] }
    const model = { name: 'qwen2.5:1.5b', digest: 'abc' }
    const created = { ...state, revision: state.revision + 1, chats: [...state.chats, { ...state.chats[0]!, id: 'check' }] }
    let body = '{}'
    let count = 0
    mock(state, (cmd, args) => {
      if (cmd === 'inspect_profile') return account
      if (cmd === 'ollama_models') return [model]
      if (cmd === 'local_document') {
        if (args.section === 'chat') return { version: 0, body: '{}' }
        if (args.change) body = args.change[1]
        return { version: 1, body }
      }
      if (cmd === 'ollama_chat') return 'Ответ ' + ++count
      if (cmd === 'apply_change' && args.change.type === 'createChat') return created
      if (cmd === 'choose_profile') return [created, account]
      if (cmd === 'approve_context') return 'approved'
      if (cmd === 'history') return []
    })
    render(<App />)
    await user.click(await screen.findByText('Ollama и агенты'))
    await user.click(await screen.findByText('Очередь агентов'))
    await user.type(await screen.findByLabelText('Цель работы'), 'Тест')
    await user.click(screen.getByText('Составить план'))
    expect(count).toBe(0)
    await user.click(screen.getAllByText('Отменить шаг')[1]!)
    await user.click(screen.getByText('Запустить очередь (2)'))
    await screen.findByText('Готово 2 из 3')
    expect(JSON.parse(body).tasks.map((t: {state: string}) => t.state)).toEqual(['done', 'cancelled', 'done'])
    expect(count).toBe(2)
    await user.click(screen.getByText('Проверить результаты через Codex CLI'))
    await user.selectOptions(screen.getByLabelText('Профиль для проверки'), 'one')
    expect(screen.getByText('80%')).toBeDefined()
    await user.click(screen.getByText('Создать пустой чат для проверки'))
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
    await user.click(await screen.findByText('Подтвердить и отправить в Codex'))
    await waitFor(() => expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'send_message')).toHaveLength(1))
    expect(invoke).toHaveBeenCalledWith('send_message', expect.objectContaining({ request: expect.objectContaining({
      chat: 'check', profile: 'one', fresh: true, approval: 'approved', context: 'Тест\n\nАналитик\nОтвет 1\n\nРедактор\nОтвет 2',
    }) }))
  })

  it('opens Web from Accounts with two missing CLI installations and no profile changes', async () => {
    const user = userEvent.setup()
    const state = seed()
    mock(state, cmd => cmd === 'inspect_profile' ? missing : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await screen.findByRole('region', { name: 'Codex Web' })
    expect(screen.getAllByText('Как установить Codex')).toHaveLength(2)
    expect(invoke).not.toHaveBeenCalledWith('open_codex_web', expect.anything())
    await user.click(screen.getByText('Другие окна'))
    await user.click(screen.getByRole('button', { name: 'Открыть в браузере' }))
    await screen.findByText('Ссылка передана браузеру.')
    await user.click(screen.getByRole('button', { name: 'Открыть в Пульте' }))
    await screen.findByText('Окно Codex Web открыто.')
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'open_codex_web')).toEqual([
      ['open_codex_web', { target: 'browser' }], ['open_codex_web', { target: 'app' }],
    ])
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) =>
      ['login_profile', 'choose_profile', 'send_message', 'apply_change'].includes(cmd))).toBe(false)
  })

  it('offers an independent Chrome window after a timeout without forwarding login state', async () => {
    const user = userEvent.setup()
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    try {
      mock(initial(), (cmd, args) => {
        if (cmd === 'inspect_profile') return missing
        if (cmd === 'open_codex_web' && args.target === 'chrome') throw 'Не удалось открыть Google Chrome'
      })
      render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Другие окна и помощь со входом'))
      await user.click(screen.getByText('Открыть в Пульте'))
      await screen.findByText(/Если после пароля появилось/)
      await user.click(screen.getByText('В окне Chrome'))
      await screen.findByText('Не удалось открыть Google Chrome')
      await user.click(screen.getByText('Открыть в браузере'))
      await screen.findByText('Ссылка передана браузеру.')
      expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'open_codex_web')).toEqual([
        ['open_codex_web', { target: 'app' }], ['open_codex_web', { target: 'chrome' }], ['open_codex_web', { target: 'browser' }],
      ])
    } finally { platform.mockRestore() }
  })

  it('opens Codex Web without the CLI and never sends the local profile or workspace to it', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    mock(initial(), cmd => cmd === 'inspect_profile' ? missing : undefined)
    render(<App />)
    await screen.findByText('Установите Codex CLI')
    await user.click(screen.getByRole('button', { name: 'Codex Web' }))
    expect(screen.queryByLabelText('Профиль')).toBeNull()
    expect(screen.queryByText('Установите Codex CLI')).toBeNull()
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'open_codex_web')).toHaveLength(0)
    await user.click(screen.getByText('Другие окна и помощь со входом'))
    await user.click(screen.getByText('Открыть в Пульте'))
    expect(await screen.findByText('Окно Codex Web открыто.')).toBeDefined()
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'open_codex_web'))
      .toEqual([['open_codex_web', { target: 'app' }]])
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) =>
      ['login_profile', 'choose_profile', 'send_message', 'apply_change'].includes(cmd))).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Codex CLI' }))
    expect(screen.getByText('Установите Codex CLI')).toBeDefined()
  })

  it('offers the browser after a failed window launch without treating it as a CLI sign-in', async () => {
    const user = userEvent.setup()
    mock(initial(), (cmd, args) => {
      if (cmd === 'inspect_profile') return loggedOut
      if (cmd === 'open_codex_web' && args.target === 'app') throw 'Окно недоступно'
    })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Другие окна и помощь со входом'))
    await user.click(screen.getByText('Открыть в Пульте'))
    expect(await screen.findByText('Окно недоступно')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('open_codex_web', { target: 'browser' })
    await user.click(screen.getByText('Открыть в браузере'))
    expect(invoke).toHaveBeenCalledWith('open_codex_web', { target: 'browser' })
    expect(await screen.findByText('Ссылка передана браузеру.')).toBeDefined()
    expect(screen.queryByText('Окно недоступно')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Codex CLI' }))
    expect(screen.getByText('Войти через ChatGPT')).toBeDefined()
  })

  it('restores the chosen mode without opening an external site and keeps profile login on CLI', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    mock(initial(), cmd => cmd === 'inspect_profile' ? loggedOut : undefined)
    const view = render(<App />)
    await screen.findByText('Войдите через ChatGPT')
    await user.click(await screen.findByRole('button', { name: 'Codex Web' }))
    expect(localStorage.getItem('setup-mode')).toBe('web')
    view.unmount()
    render(<App />)
    expect(await screen.findByText('Codex в облаке')).toBeDefined()
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'open_codex_web')).toBe(false)
    await user.click(screen.getByText('Все профили'))
    await user.click(screen.getByText('Войти через ChatGPT'))
    expect(screen.getByText('Войдите через ChatGPT')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Codex CLI' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps Web available when every CLI profile is paused', async () => {
    const user = userEvent.setup()
    const state = initial()
    state.profiles.forEach(p => { p.enabled = false })
    mock(state, () => undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await user.click(await screen.findByText('Другие окна и помощь со входом'))
    await user.click(screen.getByText('Открыть в Пульте'))
    expect(invoke).toHaveBeenCalledWith('open_codex_web', { target: 'app' })
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'inspect_profile')).toBe(false)
  })

  it('guides a single enabled profile from missing CLI to the correct chat and model without sending', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    const state = initial()
    const checks = [missing, loggedOut, signedIn]
    mock(state, cmd => {
      if (cmd === 'inspect_profile') return { ...checks.shift(), checkedAt: Math.floor(Date.now() / 1000) }
      if (cmd === 'choose_profile') return [state, signedIn]
    })
    render(<App />)
    await screen.findByText('Установите Codex CLI')
    expect(screen.getByText('ChatGPT · 1')).toBeDefined()
    expect(screen.queryByText('Пул аккаунтов')).toBeNull()
    await user.click(screen.getByText('Проверить установку'))
    await user.click(await screen.findByText('Войти через ChatGPT'))
    expect(invoke).toHaveBeenCalledWith('login_profile', { project: 'atlas', profile: 'one' })
    expect(await screen.findByText(/one@example.org/)).toBeDefined()
    await screen.findByText(/Профиль подтверждён в/)
    await user.click(screen.getByText('Открыть чат'))
    expect(invoke).toHaveBeenCalledWith('choose_profile', {
      choice: { project: 'atlas', profile: 'one', revision: 3, identity: 'demo', version: '1', remember: false },
    })
    expect((await screen.findByLabelText('Получатель') as HTMLSelectElement).value).toBe('one')
    expect(screen.getByText('Test Model')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('separates CLI completion from account confirmation and keeps the password outside Pult', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    mock(initial(), cmd => cmd === 'inspect_profile' ? loggedOut : undefined)
    render(<App />)
    await user.click(await screen.findByText('Войти через ChatGPT'))
    await screen.findByText(/профиль не подтвердил вход/)
    expect(screen.getByText(/Попытка входа CLI/)).toBeDefined()
    expect(screen.queryByText(/Профиль подтверждён в/)).toBeNull()
    await user.click(screen.getByText(/Не подходит пароль/))
    expect(screen.getByText(/Google, Apple или Microsoft/)).toBeDefined()
    expect(document.querySelector('input[type=password]')).toBeNull()
  })

  it('requires a fresh read before retrying login and leaves unrelated profiles alone', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    const state = seed()
    const calls: string[] = []
    let finish!: () => void
    const next = new Promise(resolve => { finish = () => resolve(loggedOut) })
    mock(state, (cmd, args) => {
      if (cmd === 'inspect_profile') {
        calls.push(args.profile)
        if (args.profile === 'b') return signedIn
        return calls.filter(id => id === 'a').length === 1 ? loggedOut : next
      }
      if (cmd === 'login_profile') throw 'Вход остановлен'
    })
    render(<App />)
    await user.click(await screen.findByText('Подключить профиль'))
    await user.click(screen.getByText('Войти через ChatGPT'))
    await screen.findByText('Проверяем профиль…')
    expect(screen.getByText('Вход остановлен')).toBeDefined()
    expect(screen.queryByText('Войти через ChatGPT')).toBeNull()
    await act(async () => finish())
    await screen.findByText('Вход остановлен')
    expect(calls).toEqual(['a', 'b', 'a'])
  })

  it('keeps the existing chat and opens the new profile with the correct terminal command', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    const state = seed()
    state.profiles[1]!.enabled = false
    mock(state, (cmd, args) => {
      if (cmd === 'apply_change') return { ...state, profiles: [...state.profiles, initial().profiles[2]] }
      if (cmd === 'inspect_profile') return args.profile === 'one' ? loggedOut : signedIn
    })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Добавить профиль'))
    await user.type(screen.getByPlaceholderText('Рабочий'), '1')
    await user.click(screen.getByText('Продолжить'))
    await screen.findByText('Войти через ChatGPT')
    await user.click(screen.getByText('Войти через терминал'))
    expect(screen.getByText(loggedOut.login)).toBeDefined()
    await user.click(screen.getByText('Все профили'))
    await user.click(screen.getByText('Как подключить'))
    expect(screen.getByText('ChatGPT · 1')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('login_profile', expect.anything())
  })

  it('does not replace an authenticated profile with an exhausted quota', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    mock(initial(), cmd => cmd === 'inspect_profile' ? { ...signedIn, ready: false, reason: 'Лимит исчерпан' } : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await screen.findByText('Вход выполнен, чат недоступен')
    expect(screen.queryByText('Войти через ChatGPT')).toBeNull()
    expect(screen.queryByText('Открыть чат')).toBeNull()
  })

  it('cancels a phone verification wait for just this profile and allows a new attempt', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    let cancel: () => void = () => {}
    mock(initial(), cmd => {
      if (cmd === 'inspect_profile') return loggedOut
      if (cmd === 'login_profile') return new Promise((_, reject) => { cancel = () => reject('Вход остановлен') })
      if (cmd === 'cancel_turn') cancel()
    })
    render(<App />)
    await user.click(await screen.findByText('Войти через ChatGPT'))
    await user.click(screen.getByRole('button', { name: 'Codex Web' }))
    await screen.findByText('Codex в облаке')
    await user.click(screen.getByRole('button', { name: 'Codex CLI' }))
    expect(screen.getByText('Остановить вход')).toBeDefined()
    await user.click(screen.getByText('OpenAI просит номер телефона'))
    expect(screen.getByText(/Это отдельная проверка/)).toBeDefined()
    expect(document.querySelector('input[type=password],input[type=tel]')).toBeNull()
    await user.click(screen.getByText('Все профили'))
    await user.click(screen.getByText('Чат'))
    await user.click(screen.getByLabelText('Настройки'))
    await user.click(screen.getByText('Готово'))
    await user.click(screen.getByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Продолжить вход'))
    await user.click(screen.getByText('Остановить вход'))
    expect(invoke).toHaveBeenCalledWith('cancel_turn', { operation: 'login:one' })
    await screen.findByText('Вход остановлен')
    expect(screen.getByText('Войти через ChatGPT')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('keeps the guide visible when the account changes before selecting the chat', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    let authorized = false
    mock(initial(), cmd => {
      if (cmd === 'inspect_profile') return authorized ? signedIn : loggedOut
      if (cmd === 'login_profile') authorized = true
      if (cmd === 'choose_profile') throw 'Получатель изменился'
    })
    render(<App />)
    await user.click(await screen.findByText('Войти через ChatGPT'))
    await user.click(await screen.findByText('Открыть чат'))
    await screen.findByText('Получатель изменился')
    expect(screen.getByText('Можно начать чат')).toBeDefined()
    expect(screen.queryByLabelText('Сообщение')).toBeNull()
  })

  it('keeps names and addresses masked in the guide, including the selector', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    localStorage.setItem('daily-settings', JSON.stringify({ masked: true }))
    const state = initial()
    state.profiles[2]!.name = 'private@example.org'
    mock(state, cmd => cmd === 'inspect_profile' ? signedIn : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await screen.findByText('Можно начать чат')
    expect(document.body.textContent).not.toContain('example.org')
  })

  it('prevents login outside a restricted project even for an enabled profile', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    const state = initial()
    state.projects[0]!.restricted = true
    mock(state, cmd => cmd === 'inspect_profile' ? loggedOut : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Войти через ChatGPT'))
    expect(screen.getByText('Профиль недоступен в этом проекте')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('login_profile', expect.anything())
  })

  it('preserves the history of the same identity across restarts without showing stale data for another login', async () => {
    localStorage.setItem('setup-mode','cli')
    const user = userEvent.setup()
    let status = { ...signedIn, windows: [{ label: '5 ч', left: 12, reset: null }] }
    mock(initial(), cmd => cmd === 'inspect_profile' ? status : undefined)
    const first = render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Журнал лимитов'))
    await screen.findByText(/5 ч · осталось 12%/, { selector: 'li' })
    expect(screen.getByLabelText('Скрыть уведомление')).toBeDefined()
    await user.click(screen.getByText('Как подключить'))
    expect(screen.queryByLabelText('Скрыть уведомление')).toBeNull()
    await user.click(screen.getByText('Все профили'))
    expect(screen.getByLabelText('Скрыть уведомление')).toBeDefined()
    first.unmount()
    status = { ...status, checkedAt: 2, windows: [{ label: '5 ч', left: 80, reset: null }] }
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Журнал лимитов'))
    await screen.findByText(/5 ч · осталось 12%/, { selector: 'li' })
    status = { ...status, identity: 'different', checkedAt: 3, user: 'two@example.org' }
    await user.click(screen.getByLabelText('Обновить список'))
    await screen.findByText(/two@example.org/)
    expect(screen.queryByText(/5 ч · осталось 12%/)).toBeNull()
  })
})

it('supports Command shortcuts and restores keyboard focus after closing a popup', async () => {
  const user = userEvent.setup()
  render(<App />)
  await screen.findByText('Чем могу помочь?')
  const settings = screen.getByLabelText('Настройки')
  settings.focus()
  await user.keyboard('{Enter}')
  screen.getByRole('button', { name: 'Общие' }).focus()
  await user.keyboard('{End}')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Резервные копии' }))
  await user.keyboard('{Home}{ArrowDown}{Enter}')
  expect(screen.getByRole('heading', { name: 'Оформление' })).toBeDefined()
  await user.click(screen.getByText('Готово'))
  expect(document.activeElement).toBe(settings)
  await user.keyboard('{Meta>}2{/Meta}')
  await screen.findByText('Пул аккаунтов')
  await user.keyboard('{Meta>}1{/Meta}')
  await screen.findByText('Чем могу помочь?')
  await user.keyboard('{Meta>}k{/Meta}')
  expect(document.activeElement).toBe(screen.getByLabelText('Поиск чатов'))
  await user.keyboard('{Escape}')
  expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
})

it('invalidates cached quotas on a short resume and coalesces pageshow and focus', async () => {
  const state = seed()
  state.profiles[1]!.enabled = false
  let probes = 0
  let done!: () => void
  const pause = new Promise<void>(resolve => { done = resolve })
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
    if (cmd === 'workspace') return state
    if (cmd !== 'inspect_profile') return false
    if (++probes > 1) await pause
    return { user: 'A', identity: 'A', plan: 'Pro', ready: true, models: [], checkedAt: Math.floor(Date.now() / 1000),
      windows: [{ label: '5 ч', reset: null, left: probes === 1 ? 34 : 50 }] }
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('34%')
  await act(async () => {
    document.dispatchEvent(new Event('resume'))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    window.dispatchEvent(new Event('focus'))
  })
  expect(screen.queryByText('34%')).toBeNull()
  expect(screen.getByText(/Лимиты устарели/)).toBeDefined()
  await act(async () => done())
  await screen.findByText('50%')
  expect(probes).toBe(2)
})
