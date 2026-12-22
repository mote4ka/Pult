import { expect, it } from 'vitest'
import type { Conversation, Profile, Project } from '../ipc/workspace'
import { nextAccount } from './accountChoice'
import type { Status } from './Usage'

const pool: Profile[] = ['a', 'b', 'c'].map(id => ({
  id, name: id, enabled: true, provider: 'codex', eventKind: null, eventDate: null,
}))
const project: Project = {
  id: 'one', name: 'One', allowed: [], restricted: false, blocked: [], note: '', pinned: 'a', folder: null, policy: 0, turns: 1,
}
const chat: Conversation = {
  id: 'chat', project: 'one', model: 'm', effort: 'high', title: '', turns: 1,
  task: { goal: '', next: '', decisions: '' }, pinned: false, archived: false,
}
const current = { id: 'a', identity: 'login-a' }
const model = { id: 'm', label: 'Model', default: true, efforts: ['low', 'high'], preferred: 'low', images: true }
function status(id: string, short: number, weekly: number): Status {
  return {
    identity: 'login-' + id, user: id, space: '', plan: 'Pro', login: null, reason: '', version: '1',
    models: [model], checkedAt: 2000, ready: true, windows: [
      { label: '5 ч', left: short, reset: 3000 }, { label: 'Неделя', left: weekly, reset: null },
    ],
  }
}

it('chooses the strongest minimum, breaks ties in pool order and never changes the pinned profile', () => {
  const accounts = { a: status('a', 100, 100), b: status('b', 93, 3), c: status('c', 35, 40) }
  expect(nextAccount(project, chat, pool, accounts, current, 2001)).toMatchObject({
    profile: { id: 'c' }, left: 35, label: '5 ч', effort: 'high',
  })
  accounts.b = status('b', 100, 35)
  expect(nextAccount(project, chat, pool, accounts, current, 2001)?.profile.id).toBe('b')
  expect(project.pinned).toBe('a')
})

it('rejects unknown, expired and depleted quotas, duplicate logins and incompatible models or efforts', () => {
  const b = status('b', 80, 90)
  for (const patch of [
    { identity: current.identity }, { identity: '' }, { stale: true }, { ready: false }, { checkedAt: 1 },
    { windows: [] }, { windows: status('b', 100, 0).windows }, { models: [] },
    { models: [{ ...model, id: 'other' }] }, { models: [{ ...model, efforts: ['low'] }] },
    { windows: [{ label: '5 ч', left: 91, reset: 2001 }] },
  ]) {
    expect(nextAccount(project, chat, pool, { b: { ...b, ...patch } }, current, 2001)).toBeUndefined()
  }
  expect(nextAccount(project, chat, pool, { b: { ...b, models: [{ ...model, images: false }] } },
    current, 2001, true)).toBeUndefined()
  expect(nextAccount(project, { ...chat, model: null, effort: null }, pool, { b }, current, 2001)?.effort).toBe('low')
})

it('respects disabled profiles, project access and context restrictions', () => {
  const accounts = { b: status('b', 80, 90) }
  expect(nextAccount({ ...project, restricted: true, allowed: ['a'] }, chat, pool, accounts, current, 2001)).toBeUndefined()
  expect(nextAccount({ ...project, blocked: ['b'] }, chat, pool, accounts, current, 2001)).toBeUndefined()
  expect(nextAccount(project, chat, pool.map(p => ({ ...p, enabled: p.id !== 'b' })), accounts, current, 2001)).toBeUndefined()
})

it('ranks projected reserves within the current reset and favors known context on a tie', () => {
  const accounts = { b: status('b', 60, 80), c: status('c', 50, 90) }
  const b = { label: '5 ч', rate: 72, depletedAt: 5000, reset: 3000 }
  const choose = (rate: number) => nextAccount(project, chat, pool, accounts, current, 2001, false, { b: [{ ...b, rate }] })
  expect(choose(72)?.profile.id).toBe('c')
  expect(choose(30)?.profile.id).toBe('b')
  accounts.b = status('b', 50, 70)
  const recipient = { id: 'c', identity: 'login-c' }
  expect(nextAccount(project, { ...chat, recipient }, pool, accounts, current, 2001)?.profile.id).toBe('c')
  expect(nextAccount(project, { ...chat, recipient: { ...recipient, identity: 'other' } },
    pool, accounts, current, 2001)?.profile.id).toBe('b')
})
