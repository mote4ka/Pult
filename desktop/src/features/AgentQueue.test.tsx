import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import type { Snapshot, Turn } from '../ipc/workspace'
import { refreshAgents, useAgents, type AgentTask } from '../state/agents'
import { followAgent, transmit, useConversation, useStreams } from '../state/streams'
import { useWorkspace } from '../state/workspace'
import { AgentQueue } from './AgentQueue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true, Channel: class {} }))
const data = {
  revision: 1, chats: [{ id: 'one', project: 'p', title: 'Review', archived: false, turns: 1 }],
  projects: [{ id: 'p', name: 'Pult' }], profiles: [{ id: 'a', name: 'Demo' }],
} as Snapshot
const task: AgentTask = {
  chat: 'one', project: 'p', operation: 'op', profile: 'a',
  started: 0, running: true, cancelled: false, turn: 1,
}

afterEach(() => {
  cleanup()
  useAgents.setState({ tasks: [], error: '' })
  useStreams.setState({ jobs: {}, views: {}, status: {}, errors: {} })
  useWorkspace.setState({ data: undefined })
  vi.resetAllMocks()
})

it('allows navigation and stopping queued work after a restart with background mode off', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const show = vi.fn()
  const queued = { ...task, chat: 'two', operation: 'next', running: false, turn: null }
  useAgents.setState({ tasks: [task, queued] })
  vi.mocked(invoke).mockResolvedValue(undefined)
  render(<AgentQueue data={data} enabled={false} show={show} settings={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Фоновые агенты' }))
  expect(screen.getByText('В работе 1 из 2 · В очереди 1')).toBeDefined()
  fireEvent.click(screen.getAllByRole('button', { name: 'Остановить' })[1]!)
  await screen.findByText(/Остановка…/)
  expect(invoke).toHaveBeenCalledWith('cancel_agent', { operation: 'next' })
  fireEvent.click(screen.getByText('Pult / Review'))
  expect(show).toHaveBeenCalledWith('p', 'one')
})

it('reloads a detached reply even when the number of turns stays the same', async () => {
  useWorkspace.setState({ data })
  useAgents.setState({ tasks: [task] })
  const before = { id: 1, state: 'stopped', answer: '' } as Turn
  const after = { ...before, state: 'done', answer: 'finished' }
  vi.mocked(invoke).mockResolvedValueOnce([before]).mockResolvedValueOnce([])
    .mockResolvedValueOnce(data).mockResolvedValueOnce([after])
  const { result } = renderHook(() => useConversation(data.chats[0]!))
  await waitFor(() => expect(result.current.rows).toEqual([before]))
  await act(refreshAgents)
  await waitFor(() => expect(result.current.rows).toEqual([after]))
  expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual(['history', 'agent_tasks', 'workspace', 'history'])
})

it('submits only opted-in project requests to a worker and never resends on discovery', async () => {
  useWorkspace.setState({ data })
  const request = {
    project: 'p', chat: 'one', profile: 'a', identity: 'demo', text: 'hello', context: '',
    fresh: false, approval: null, generation: { model: 'test', effort: null }, revision: 1, version: 'test',
  }
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === 'workspace') return data
    if (name === 'history') return []
    if (name === 'agent_tasks') return [task]
    return ''
  })
  await transmit(request, [], vi.fn(), vi.fn())
  await transmit(request, [], vi.fn(), vi.fn(), 'local', undefined, true)
  await transmit(request, [], vi.fn(), vi.fn(), undefined, undefined, true)
  await refreshAgents()
  await refreshAgents()
  const names = vi.mocked(invoke).mock.calls.map(([name]) => name)
  expect(names.filter(n => n.startsWith('send') || n === 'start_agent')).toEqual([
    'send_message', 'send_codex_thread', 'start_agent',
  ])
})

it('reconnects to the existing operation with live controls and usage', async () => {
  useWorkspace.setState({ data })
  let end!: () => void
  const finished = new Promise<void>(resolve => { end = resolve })
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === 'history') return [{ id: 1, profile:'a', text:'original', state:'stopped' }]
    if (name === 'workspace') return data
    if (name === 'attach_agent') {
      const { stream } = args as { stream: { onmessage(e:unknown):void } }
      stream.onmessage({kind:'identity',value:'demo'})
      stream.onmessage({kind:'accepted'})
      stream.onmessage({kind:'tokens',value:42})
      stream.onmessage({kind:'text',value:'partial'})
      stream.onmessage({kind:'permission',value:{id:'ask'}})
      await finished
    }
    return undefined
  })
  const live = followAgent(task)
  await waitFor(() => expect(useStreams.getState().jobs.one?.answer).toBe('partial'))
  await followAgent(task)
  expect(useStreams.getState().jobs.one).toMatchObject({
    identity:'demo', operation:'op', text:'original', accepted:true, tokens:42, permission:{id:'ask'},
  })
  end()
  await live
  expect(useStreams.getState().jobs.one).toBeUndefined()
  expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual(['history','attach_agent','workspace'])
})

it('picks up a Telegram reply that finished between polls without resubmitting it', async () => {
  useWorkspace.setState({ data })
  const next = { ...data, revision: 3, chats: [{ ...data.chats[0]!, turns: 2 }] }
  vi.mocked(invoke).mockResolvedValueOnce({ tasks: [], revision: 3 }).mockResolvedValueOnce(next)
  await refreshAgents()
  expect(useWorkspace.getState().data).toEqual(next)
  expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual(['agent_tasks', 'workspace'])
})
