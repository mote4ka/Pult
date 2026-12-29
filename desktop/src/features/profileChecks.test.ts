import { expect, it, vi } from 'vitest'
import { ProfileChecks } from './profileChecks'
import type { Status } from './Usage'

const result = (identity: string): Status => ({
  identity, ready: true, checkedAt: 10, windows: [], login: null,
  plan: '', user: '', version: '', reason: '', space: '', models: [],
})

function fixture() {
  const calls: string[] = []
  const pending = new Map<string, (status: Status) => void>()
  const publish = vi.fn()
  const checks = new ProfileChecks(id => new Promise(resolve => {
    calls.push(id)
    pending.set(id, resolve)
  }), publish)
  async function complete(id: string) {
    pending.get(id)!(result(id))
    await Promise.resolve()
    await Promise.resolve()
  }
  return { calls, publish, checks, complete }
}

it('limits polling to two profiles and only refreshes the requested one', async () => {
  const { calls, checks, complete } = fixture()
  checks.sync(['a', 'b', 'c'])
  expect(calls).toEqual(['a', 'b'])
  await complete('a')
  expect(calls).toEqual(['a', 'b', 'c'])
  await complete('b')
  await complete('c')
  checks.refresh('b')
  expect(calls).toEqual(['a', 'b', 'c', 'b'])
})

it('ignores late probes after selection and while a profile is signing in', async () => {
  const { calls, publish, checks, complete } = fixture()
  checks.sync(['a', 'b'])
  checks.sync(['a'])
  checks.update('a', result('selected'))
  checks.refresh('b')
  await complete('a')
  await complete('b')
  expect(publish.mock.calls).toEqual([['a', result('selected')]])
  checks.sync(['a', 'b'])
  expect(calls).toEqual(['a', 'b', 'b'])
  await complete('b')
  expect(publish).toHaveBeenLastCalledWith('b', result('b'))
})

it('coalesces repeated requests and never restores a disabled profile', async () => {
  const { calls, publish, checks, complete } = fixture()
  checks.sync(['a'])
  checks.refresh('a')
  checks.refresh('a')
  expect(calls).toEqual(['a'])
  await complete('a')
  expect(calls).toEqual(['a', 'a'])
  checks.sync([])
  await complete('a')
  expect(publish).not.toHaveBeenCalled()
})

it('does not supersede a slow inspection while polling a running task', async () => {
  const { calls, publish, checks, complete } = fixture()
  checks.sync(['a'])
  checks.poll('a')
  checks.poll('disabled')
  await complete('a')
  expect(calls).toEqual(['a'])
  expect(publish).toHaveBeenCalledOnce()
  checks.poll('a')
  expect(calls).toEqual(['a', 'a'])
})

it('invalidates pending queue reads during a new check and after login removal', async () => {
  const { checks, complete } = fixture()
  checks.sync(['a'])
  await complete('a')
  const current = checks.queueGuard('a', result('a'))
  expect(current()).toBe(true)
  checks.refresh('a')
  expect(current()).toBe(false)
  await complete('a')
  expect(current()).toBe(false)
  const next = checks.queueGuard('a', result('a'))
  checks.sync([])
  expect(next()).toBe(false)
})

it('rechecks an expired quota once even if two chats finish reading simultaneously', async () => {
  const { checks, complete, calls } = fixture()
  checks.sync(['a'])
  await complete('a')
  const account = { ...result('a'), windows:[{ label:'5h', left:5, reset:1 }] }
  const first = checks.queueGuard('a', account)
  const other = checks.queueGuard('a', account)
  expect(first()).toBe(false)
  expect(other()).toBe(false)
  expect(calls).toEqual(['a','a'])
  await complete('a')
})
