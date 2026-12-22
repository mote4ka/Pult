import { afterEach, expect, it, vi } from 'vitest'
import type { Status } from './Usage'
import { QuotaJournal } from './quotaJournal'

const sample = (checkedAt: number, left: number, reset: number | null = 200): Status => ({
  identity: 'fingerprint', checkedAt, ready: left > 0, models: [],
  user: 'privateEmail', plan: 'privatePlan', space: 'privateSpace', version: 'v1',
  reason: 'privateError', login: 'privateCommand', windows: [{ label: '5 ч', left, reset }],
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it('remembers each threshold once per window across reloads, even if a deadline moves', () => {
  const first = new QuotaJournal()
  expect(first.observe('a', sample(100, 21))).toEqual([])
  expect(first.observe('a', sample(101, 20))).toEqual([{ kind: 'warning', text: '5 ч · осталось 20%' }])
  const second = new QuotaJournal()
  expect(second.observe('a', sample(102, 12, 210))).toEqual([])
  expect(second.observe('a', sample(103, 5, 210))).toHaveLength(1)
  expect(second.observe('a', sample(104, 3, 210))).toEqual([])
  expect(second.observe('a', sample(215, 15, 400))).toHaveLength(1)
  expect(second.history('a', 'fingerprint')).toHaveLength(3)
  expect(localStorage.getItem('pult.quota.v1')).not.toContain('private')
})

it('combines crossed thresholds, preserves flags on clearing history and detects early recovery', () => {
  const first = new QuotaJournal()
  expect(first.observe('a', sample(100, 4))).toHaveLength(1)
  first.clearHistory()
  const second = new QuotaJournal()
  expect(second.observe('a', sample(101, 0))).toEqual([{ kind: 'exhausted', text: '5 ч · лимит исчерпан' }])
  expect(second.history('a', 'fingerprint')).toHaveLength(1)
  second.clearHistory()
  const third = new QuotaJournal()
  expect(third.observe('a', sample(102, 95))).toEqual([{ kind: 'recovery', text: 'Лимит восстановлен · 5 ч (досрочно)' }])
  expect(third.observe('a', sample(103, 18))).toHaveLength(1)
  expect(third.history('a', 'fingerprint')).toHaveLength(2)
})

it('respects preferences, does not double-alert without reset and re-arms above 20%', () => {
  const options = { warning: false, critical: true, recovery: true }
  const journal = new QuotaJournal()
  expect(journal.observe('a', sample(100, 14, null), options)).toEqual([])
  expect(journal.observe('a', sample(101, 4, null))).toHaveLength(1)
  expect(journal.observe('a', sample(102, 4, null))).toEqual([])
  journal.observe('a', sample(103, 80, null))
  expect(journal.observe('a', sample(104, 4, null))).toHaveLength(1)
})

it('separates profiles, drops deleted profiles and clears history after account changes', () => {
  const journal = new QuotaJournal()
  journal.observe('a', sample(100, 0))
  expect(journal.observe('b', sample(101, 90))).toEqual([])
  journal.retain(['a'])
  expect(journal.observe('a', { ...sample(102, 85), identity: 'another' })).toEqual([])
  expect(journal.history('a', 'fingerprint')).toEqual([])
  journal.observe('a', sample(103, 0))
  journal.retain([])
  expect(new QuotaJournal().observe('a', sample(105, 80))).toEqual([])
})

it('ignores stale snapshots and retains the other window on partial and offline responses', () => {
  const journal = new QuotaJournal()
  journal.observe('a', sample(100, 0))
  journal.observe('a', { ...sample(102, 90), identity: '', windows: [] })
  journal.observe('a', { ...sample(103, 80), windows: [{ label: 'Неделя', left: 80, reset: 400 }] })
  journal.observe('a', sample(99, 50))
  journal.observe('a', sample(201, 60, 200))
  expect(journal.observe('a', sample(210, 80, 500))).toEqual([{ kind: 'recovery', text: 'Лимит восстановлен · 5 ч' }])
})

it('falls back to memory with malformed or unavailable storage', () => {
  localStorage.setItem('pult.quota.v1', '{')
  const journal = new QuotaJournal()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('full') })
  expect(journal.observe('a', sample(100, 10))).toHaveLength(1)
  expect(journal.persistent).toBe(false)
  expect(journal.observe('a', sample(101, 10))).toEqual([])
})

it('migrates active thresholds from 0.7.0 and keeps twenty events per profile', () => {
  const key = JSON.stringify(['quota-notice', 'a', 'fingerprint', '5 ч'])
  localStorage.setItem(key, JSON.stringify({ reset: 200, level: 1, depleted: false }))
  const journal = new QuotaJournal()
  expect(journal.observe('a', sample(100, 12))).toEqual([])
  expect(journal.observe('a', sample(100, 4))[0]?.kind).toBe('critical')
  expect(journal.observe('a', sample(100, 4))).toEqual([])
  for (let n = 0; n < 24; n++) journal.observe('a', sample(200 + n, 4, 201 + n))
  const history = new QuotaJournal().history('a', 'fingerprint')
  expect(history).toHaveLength(20)
  expect(history[0]?.checkedAt).toBe(223)
  expect(history.at(-1)?.checkedAt).toBe(204)
})

it('announces a recovered daily window without enabling a blocked weekly account', () => {
  const journal = new QuotaJournal()
  const status = sample(100, 0)
  status.windows[0]!.label = '24 ч'
  status.windows.push({ label: 'Неделя', left: 0, reset: 300 })
  expect(journal.observe('a', status)).toHaveLength(2)
  status.windows[0]!.left = 65
  expect(journal.observe('a', { ...status, checkedAt: 101 })).toEqual([
    { kind: 'recovery', text: 'Лимит восстановлен · 24 ч (досрочно)' },
  ])
  expect(status.ready).toBe(false)
  expect(journal.observe('a', { ...status, checkedAt: 102 })).toEqual([])
})

it('ignores ambiguous or untrusted labels and disabled recoveries', () => {
  const journal = new QuotaJournal()
  const status = sample(100, 0)
  expect(journal.observe('a', { ...status, windows: [...status.windows, ...status.windows] })).toEqual([])
  expect(journal.observe('a', { ...status, windows: [{ label: 'privateEmail', left: 0, reset: null }] })).toEqual([])
  journal.observe('a', status)
  expect(journal.observe('a', sample(101, 75), { warning: true, critical: true, recovery: false })).toEqual([])
  expect(journal.observe('a', sample(102, 75))).toEqual([])
  expect(localStorage.getItem('pult.quota.v1')).not.toContain('private')
})

it('alerts once at zero, even after 5%, and honors muted depletion across restarts', () => {
  const journal = new QuotaJournal()
  expect(journal.observe('a', sample(100, 4))[0]?.kind).toBe('critical')
  expect(journal.observe('a', sample(101, .25))).toEqual([])
  expect(journal.observe('a', sample(102, 0)).map(e => e.kind)).toEqual(['exhausted'])
  expect(new QuotaJournal().observe('a', sample(103, 0))).toEqual([])
  journal.observe('a', sample(104, 60))
  const muted = { warning: false, critical: false, exhausted: false, recovery: false }
  expect(journal.observe('a', sample(105, 0), muted)).toEqual([])
  expect(new QuotaJournal().observe('a', sample(106, 0))).toEqual([])
  expect(journal.observe('b', sample(107, 0)).map(e => e.kind)).toEqual(['exhausted'])
})

it('stores only observed points, replaces same-second samples and clears charts with events', () => {
  const first = new QuotaJournal()
  first.observe('a', sample(100, 85))
  first.observe('a', sample(100, 83))
  first.observe('a', { ...sample(101, 90), windows: [{ label: 'Неделя', left: 90, reset: 300 }] })
  first.observe('a', { ...sample(102, 18), stale: true })
  first.observe('a', sample(103, 1, 103))
  first.observe('a', sample(99, 2))
  const restored = new QuotaJournal()
  expect(restored.samples('a', 'fingerprint')).toEqual([
    { checkedAt: 100, label: '5 ч', left: 83, reset: 200 },
    { checkedAt: 101, label: 'Неделя', left: 90, reset: 300 },
  ])
  expect(restored.samples('a', 'other')).toEqual([])
  expect(localStorage.getItem('pult.quota.v1')).not.toContain('private')
  restored.clearHistory()
  expect(new QuotaJournal().samples('a', 'fingerprint')).toEqual([])
})

it('expires samples after seven days and forgets the old identity even if the new login has no windows', () => {
  const journal = new QuotaJournal()
  journal.observe('a', sample(100, 2))
  journal.observe('a', sample(605000, 99, null))
  expect(journal.samples('a', 'fingerprint')).toHaveLength(1)
  journal.observe('a', { ...sample(605001, 50), identity: 'other', windows: [] })
  expect(new QuotaJournal().samples('a', 'fingerprint')).toEqual([])
})
