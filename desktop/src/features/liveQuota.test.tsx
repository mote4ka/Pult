import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { publishQuota } from '../state/liveQuota'
import { useAgents } from '../state/agents'
import { Usage, useAccounts, type Status } from './Usage'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true, Channel: class {} }))

const profiles = ['a', 'b'].map(id => ({
  id, name:id, provider:'codex', enabled:true, eventKind:null, eventDate:null,
} as const))
function Panel() {
  const { accounts } = useAccounts(profiles, false)
  return <Usage status={accounts.a} />
}
afterEach(() => {
  cleanup()
  useAgents.setState({ tasks: [] })
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('shows live changes only for the current identity and polls the busy profile without waiting for completion', async () => {
  // Stay away from midnight, which intentionally refreshes every profile.
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 5, 1, 12))
  const at = Math.floor(Date.now() / 1000)
  const window = (left: number) => ({ label:'5 ч', left, reset:at + 3600 })
  const status: Status = {
    identity:'me', ready:true, checkedAt:at, login:null, models:[], plan:'', user:'', space:'', version:'', reason:'',
    windows:[window(75), {label:'Неделя', left:92, reset:at + 5000}],
  }
  vi.mocked(invoke).mockResolvedValue(status)
  await act(async () => { render(<Panel />) })
  expect(screen.getByText('75%')).toBeDefined()
  useAgents.setState({ tasks: ['one','two'].map(chat => ({
    chat, operation:chat, project:'p', profile:'a', started:at, running:true, cancelled:false, turn:1,
  })) })
  act(() => publishQuota('a', 'me', { at, windows:[window(65)] }))
  act(() => publishQuota('a', 'other', { at, windows:[window(5)] }))
  act(() => publishQuota('a', 'me', { at:at - 1, windows:[window(4)] }))
  expect(screen.getByText('65%')).toBeDefined()
  expect(screen.getByText('92%')).toBeDefined()
  vi.mocked(invoke).mockClear().mockResolvedValue({ ...status, checkedAt:at + 15, windows:[window(55)] })
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
  expect(vi.mocked(invoke).mock.calls).toEqual([['inspect_profile', { profile:'a' }]])
  expect(screen.getByText('55%')).toBeDefined()
  let finish!: (value: Status) => void
  vi.mocked(invoke).mockReturnValueOnce(new Promise<Status>(resolve => { finish = resolve }))
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
  act(() => publishQuota('a', 'me', { at:at + 30, windows:[window(42)] }))
  await act(async () => { finish({ ...status, checkedAt:at + 29 }) })
  expect(screen.getByText('42%')).toBeDefined()
  useAgents.setState({ tasks: [] })
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(invoke).toHaveBeenCalledTimes(2)
})
