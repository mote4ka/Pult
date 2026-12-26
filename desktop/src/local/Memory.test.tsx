import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import type { Snapshot } from '../ipc/workspace'
import type { Status } from '../features/Usage'
import { useWorkspace } from '../state/workspace'
import { transmit } from '../state/streams'
import { MemoryPanel, MemoryPicker, MemoryProvider } from './Memory'
import { Agents } from './AgentQueue'
import { CodexReview } from './CodexReview'
import { task } from './queue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true, Channel: class {} }))
vi.mock('../state/streams', async importOriginal => ({
  ...await importOriginal<typeof import('../state/streams')>(), transmit: vi.fn(),
}))
const model = { name: 'local', digest: 'sha' }
const entries = ['Allow this', 'Keep private'].map((decision, index) => ({
  id: String(index), version: 'v1', source: 'docs', author: 'Alex', created: 1, updated: 2, visibility: 'project', decision,
}))
const data = {
  revision: 1, chats: [], projects: [{ id: 'p', name: 'Pult', restricted: false, blocked: [], folder: null }],
  profiles: ['A', 'B'].map(id => ({ id, name: id, enabled: true })),
} as unknown as Snapshot
const initial = useWorkspace.getState()

afterEach(() => {
  cleanup()
  useWorkspace.setState(initial)
  vi.resetAllMocks()
})

it('sends only the explicitly selected decision to a single step and never checkpoints the selection', async () => {
  const body = JSON.stringify({ tasks: [task('Agent', 'Task', 'Result', model), task('Next', 'Private', 'Done', model)] })
  const checkpoints: string[] = []
  vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'project_memory') return entries
    if (cmd === 'begin_plan') return 'plan-token'
    if (cmd === 'end_plan') return
    if (cmd === 'local_document') {
      if (args.change) checkpoints.push(args.change[1])
      return { version: 1, body }
    }
    if (cmd === 'ollama_chat') return 'Reply'
  }) as typeof invoke)
  render(<MemoryProvider project="p"><Agents project="p" models={[model]} review={() => null} /></MemoryProvider>)
  fireEvent.click((await screen.findAllByText(/Выбрать решения/))[0]!)
  fireEvent.click(screen.getAllByLabelText(/Allow this/)[0]!)
  expect(invoke).not.toHaveBeenCalledWith('ollama_chat', expect.anything())
  const preview = document.querySelector('.memory-preview')!.textContent
  expect(preview).toContain('[docs · Alex]\nAllow this')
  expect(preview).not.toContain('Keep private')
  fireEvent.click(screen.getByText('Подтвердить и запустить только этот шаг'))
  await screen.findByText('Reply')
  const calls = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'ollama_chat')
  expect(calls).toHaveLength(1)
  expect(calls[0]![1]).toMatchObject({
    model, messages: [{ role: 'user', content: preview }],
    memory: { project: 'p', model: 'local', records: [{ id: '0', version: 'v1' }] },
  })
  expect(JSON.stringify(checkpoints)).not.toContain('Allow this')
})

it('invalidates a preview after deletion and keeps projects separate on remount', async () => {
  vi.mocked(invoke).mockImplementation((async (_cmd: string, args: any) =>
    args.project === 'p' ? (args.change ? entries.slice(1) : entries) : []) as typeof invoke)
  const page = (id: string) => <MemoryProvider key={id} project={id}>
    <MemoryPanel busy={false} />
    <MemoryPicker local base="Task" recipient="Local" model="m" disabled={false}>
      {() => <button>Run</button>}
    </MemoryPicker>
  </MemoryProvider>
  const view = render(page('p'))
  fireEvent.click(await screen.findByText(/Выбрать решения/))
  fireEvent.click(screen.getByLabelText(/Allow this/))
  expect(screen.getByText('Run')).toBeDefined()
  fireEvent.click(screen.getAllByText('Удалить')[0]!)
  fireEvent.click(screen.getByText('Подтвердить удаление'))
  await screen.findByRole('alert')
  expect(screen.queryByText('Run')).toBeNull()
  expect(invoke).toHaveBeenCalledWith('project_memory', { project: 'p', change: { type: 'delete', original: { id: '0', version: 'v1' } } })
  view.rerender(page('other'))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('project_memory', { project: 'other', change: null }))
  expect(screen.queryByText(/Keep private/)).toBeNull()
})

it('starts a separate Codex review with an empty selection and resets it on account changes', async () => {
  const account = (identity: string) => ({
    ready: true, login: null, reason: '', user: identity, version: '1', plan: 'plus', space: '', identity,
    models: [{ id: 'gpt', default: true, label: 'GPT', preferred: null, efforts: [] }],
    windows: [{ label: 'Week', left: 90, reset: null, durationMins: null }], checkedAt: 1,
  } as Status)
  useWorkspace.setState({ data, busy: false, save: async () => {
    useWorkspace.setState({ chatId: 'new', data: { ...data, chats: [
      { id: 'new', project: 'p', archived: false, turns: 0 } as Snapshot['chats'][number],
    ] } })
    return true
  } })
  vi.mocked(invoke).mockImplementation((async (cmd: string) => cmd === 'project_memory' ? entries : 'receipt') as typeof invoke)
  render(<MemoryProvider project="p"><CodexReview project={data.projects[0]!} profiles={data.profiles}
    accounts={{ A: account('A'), B: account('B') }} initial="Task" choose={async () => true} openChat={vi.fn()} refresh={vi.fn()} />
  </MemoryProvider>)
  fireEvent.click(screen.getByText('Проверить результаты через Codex CLI'))
  const select = screen.getByLabelText(/Профиль для проверки/)
  fireEvent.change(select, { target: { value: 'A' } })
  fireEvent.click(screen.getByText('Создать пустой чат для проверки'))
  fireEvent.click(await screen.findByText(/Выбрать решения/))
  fireEvent.click(screen.getByLabelText(/Allow this/))
  fireEvent.change(select, { target: { value: 'B' } })
  expect(document.querySelector('.memory-preview')).toBeNull()
  expect(transmit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(/Выбрать решения/))
  fireEvent.click(screen.getByLabelText(/Allow this/))
  fireEvent.click(screen.getByText('Подтвердить и отправить в Codex'))
  await waitFor(() => expect(transmit).toHaveBeenCalledOnce())
  const request = vi.mocked(transmit).mock.calls[0]![0]
  expect(request).toMatchObject({ profile: 'B', identity: 'B', context: 'Task\n\n[docs · Alex]\nAllow this', approval: 'receipt' })
  expect(invoke).toHaveBeenCalledWith('approve_context', { review: expect.objectContaining({
    memory: { project: 'p', model: 'gpt', records: [{ id: '0', version: 'v1' }] },
  }) })
})
