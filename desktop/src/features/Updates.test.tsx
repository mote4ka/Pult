import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { useAgents } from '../state/agents'
import { useStreams } from '../state/streams'
import { Startup, newer } from './ReleaseNotes'
import { PendingUpdate, UpdatePanel, useUpdates } from './Updates'
import { useWorkspace } from '../state/workspace'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true, Channel: class {} }))
afterEach(() => {
  cleanup()
  useWorkspace.setState({ busy: false })
  useAgents.setState({ tasks: [] })
  useStreams.setState({ jobs: {} })
  vi.resetAllMocks()
  vi.useRealTimers()
})

it('only checks in the background, respects opt-out and checks again after six hours', async () => {
  vi.useFakeTimers()
  vi.mocked(invoke).mockResolvedValue({ version: '0.12.0-beta.53', blocked: null })
  const { result, rerender } = renderHook(auto => useUpdates(auto), { initialProps: false })
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(invoke).not.toHaveBeenCalled()
  rerender(true)
  await act(() => vi.advanceTimersByTimeAsync(8000))
  expect(result.current.available).toBe('0.12.0-beta.53')
  await act(() => vi.advanceTimersByTimeAsync(6 * 3600_000 + 60_000))
  rerender(false)
  await act(() => vi.advanceTimersByTimeAsync(7 * 3600_000))
  expect(vi.mocked(invoke).mock.calls).toEqual([['check_update'], ['check_update']])
})

function Panel({ drafts = false, signingIn = false }) {
  return <UpdatePanel updates={useUpdates(false)} drafts={drafts} signingIn={signingIn} />
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

it('requires a click, blocks drafts and busy work, and binds approval to the displayed version', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ version: '0.12.0-beta.52', blocked: null }).mockRejectedValueOnce('Доступная версия изменилась.')
  const { rerender } = render(<Panel drafts />)
  fireEvent.click(button('Проверить'))
  await screen.findByText('Доступна версия 0.12.0 · Бета 52')
  expect(button('Установить').disabled).toBe(true)
  rerender(<Panel signingIn />)
  expect(button('Установить').disabled).toBe(true)
  act(() => { useWorkspace.setState({ busy: true }) })
  rerender(<Panel />)
  expect(button('Установить').disabled).toBe(true)
  expect(invoke).toHaveBeenCalledTimes(1)
  act(() => { useWorkspace.setState({ busy: false }) })
  fireEvent.click(button('Установить'))
  await screen.findByText('Доступная версия изменилась.')
  expect(invoke).toHaveBeenLastCalledWith('install_update', {
    expectedVersion: '0.12.0-beta.52', progress: expect.anything(),
  })
  expect(button('Проверить').disabled).toBe(false)
})

it('shows how to move a translocated Mac app before downloading the update', async () => {
  const version = '0.14.0-beta.55'
  const blocked = 'Pult запущен из папки только для чтения. Закройте Pult (⌘Q), перетащите Pult.app в «Программы» через Finder и откройте его оттуда.'
  vi.mocked(invoke).mockResolvedValueOnce({ version, blocked }).mockResolvedValueOnce({ version, blocked: null })
  render(<Panel />)
  fireEvent.click(button('Проверить'))
  await screen.findByText('Доступна версия 0.14.0 · Бета 55')
  expect(screen.getByText(blocked)).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Установить' })).toBeNull()
  expect(vi.mocked(invoke).mock.calls).toEqual([['check_update']])
  fireEvent.click(button('Проверить'))
  await screen.findByRole('button', { name: 'Установить' })
  expect(screen.queryByText(blocked)).toBeNull()
})

it('reports a failed check, retries and never offers to downgrade', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('Нет сети').mockResolvedValueOnce(null)
  render(<Panel />)
  fireEvent.click(button('Проверить'))
  await screen.findByText('Нет сети')
  fireEvent.click(button('Проверить'))
  await screen.findByText('У вас последняя версия')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText('Установить')).toBeNull()
})

it('requires a selected native file, idle chats and saved drafts before local installation', async () => {
  const local = { version: '0.24.0', sha256: 'a'.repeat(64), name: 'Pult_0.24.0_x64-setup.exe', installer: true }
  const { result } = renderHook(() => useUpdates(false))
  vi.mocked(invoke).mockResolvedValueOnce(local).mockResolvedValueOnce(undefined)
  await act(() => result.current.localAction())
  const panel = (drafts: boolean, saved: boolean) => <UpdatePanel updates={result.current} drafts={drafts}
    signingIn={false} canRestart={() => saved} />
  const { rerender } = render(panel(true, false))
  const apply = () => button('Обновить и перезапустить')
  expect(apply().disabled).toBe(true)
  act(() => useStreams.setState({ jobs: { demo: {} as never } }))
  rerender(panel(false, true))
  expect(apply().disabled).toBe(true)
  act(() => {
    useStreams.setState({ jobs: {} })
    useAgents.setState({ tasks: [{
      operation: 'other', project: 'p', chat: 'demo', profile: 'codex',
      running: false, started: 0, cancelled: false, turn: null,
    }] })
  })
  expect(apply().disabled).toBe(true)
  act(() => useAgents.setState({ tasks: [] }))
  rerender(panel(false, false))
  fireEvent.click(apply())
  expect(invoke).toHaveBeenCalledTimes(1)
  rerender(panel(false, true))
  await act(async () => { fireEvent.click(apply()) })
  expect(invoke).toHaveBeenLastCalledWith('install_local_update', { sha256: local.sha256 })
})

it('shows changes once after an upgrade and skips first installation or downgrade', () => {
  vi.mocked(invoke).mockResolvedValue(undefined)
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.setItem('pult.release.seen', '0.22.0')
  const view = render(<Startup fresh={false} />)
  expect(screen.getByRole('dialog')).toBeDefined()
  fireEvent.click(button('Готово'))
  view.unmount()
  render(<Startup fresh={false} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(newer('0.25.0-beta.12','0.25.0-beta.9')).toBe(true)
  expect(newer('0.25.0-beta.12','0.25.0')).toBe(false)
  localStorage.removeItem('pult.release.seen')
  render(<Startup fresh />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('defers the exact chosen build until jobs and draft checks allow a restart', async () => {
  vi.useFakeTimers()
  const { result } = renderHook(() => useUpdates(false))
  const build = { name:'Pult.exe', version:'1.0.0', sha256:'test', installer:false }
  act(() => { result.current.setLocal(build); result.current.schedule(build.sha256) })
  useStreams.setState({ jobs:{ one:{} as never } })
  let safe = false
  const gate = () => <PendingUpdate updates={result.current} ready={() => safe} />
  const view = render(gate())
  await act(() => vi.advanceTimersByTimeAsync(1000))
  act(() => useStreams.setState({ jobs:{} }))
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(invoke).not.toHaveBeenCalled()
  safe = true
  view.rerender(gate())
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(invoke).toHaveBeenCalledWith('install_local_update', { sha256:'test' })
})
