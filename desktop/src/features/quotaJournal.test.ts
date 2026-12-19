import { afterEach, expect, it, vi } from 'vitest'
import type { Status } from './Usage'
import { QuotaJournal } from './quotaJournal'

const sample = (checkedAt: number, left: number, reset: number | null = 200): Status => ({
  identity: 'fingerprint', checkedAt, ready: left > 0, seen: { privateProject: 10 },
  user: 'privateEmail', plan: 'privatePlan', space: 'privateSpace', version: 'v1',
  reason: 'privateError', login: 'privateCommand', windows: [{ label: '5 ч', left, reset }],
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it('remembers each threshold once per window across reloads, even if a deadline moves', () => {
  const first = new QuotaJournal()
  expect(first.observe('a', sample(100, 21)).warnings).toEqual([])
  expect(first.observe('a', sample(101, 20)).warnings).toEqual(['5 ч · осталось 20%'])
  const second = new QuotaJournal()
  expect(second.observe('a', sample(102, 12, 210)).warnings).toEqual([])
  expect(second.observe('a', sample(103, 5, 210)).warnings).toHaveLength(1)
  expect(second.observe('a', sample(104, 3, 210)).warnings).toEqual([])
  expect(second.observe('a', sample(215, 15, 400)).warnings).toHaveLength(1)
  expect(second.history('a', 'fingerprint')).toHaveLength(3)
  expect(localStorage.getItem('pult.quota.v1')).not.toContain('private')
})

it('combines crossed thresholds, preserves flags on clearing history and detects early recovery', () => {
  const first = new QuotaJournal()
  expect(first.observe('a', sample(100, 4)).warnings).toHaveLength(1)
  first.clearHistory()
  const second = new QuotaJournal()
  expect(second.observe('a', sample(101, 0)).warnings).toEqual([])
  expect(second.history('a', 'fingerprint')).toEqual([])
  const third = new QuotaJournal()
  expect(third.observe('a', sample(102, 95)).recovered).toEqual(['5 ч (досрочно)'])
  expect(third.observe('a', sample(103, 18)).warnings).toHaveLength(1)
  expect(third.history('a', 'fingerprint')).toHaveLength(2)
})

it('keeps preferences, does not double-alert without reset and re-arms above 20%', () => {
  const first = new QuotaJournal()
  first.toggle(20)
  const journal = new QuotaJournal()
  expect(journal.observe('a', sample(100, 14, null)).warnings).toEqual([])
  expect(journal.observe('a', sample(101, 4, null)).warnings).toHaveLength(1)
  expect(journal.observe('a', sample(102, 4, null)).warnings).toEqual([])
  journal.observe('a', sample(103, 80, null))
  expect(journal.observe('a', sample(104, 4, null)).warnings).toHaveLength(1)
})

it('separates profiles, drops disabled profiles and clears history after account changes', () => {
  const journal = new QuotaJournal()
  journal.observe('a', sample(100, 0))
  expect(journal.observe('b', sample(101, 90)).recovered).toEqual([])
  journal.retain(['a'])
  expect(journal.observe('a', { ...sample(102, 85), identity: 'another' }).recovered).toEqual([])
  expect(journal.history('a', 'fingerprint')).toEqual([])
  journal.observe('a', sample(103, 0))
  journal.retain([])
  expect(new QuotaJournal().observe('a', sample(105, 80)).recovered).toEqual([])
})

it('ignores stale snapshots and retains the other window on partial and offline responses', () => {
  const journal = new QuotaJournal()
  journal.observe('a', sample(100, 0))
  journal.observe('a', { ...sample(102, 90), identity: '', windows: [] })
  journal.observe('a', { ...sample(103, 80), windows: [{ label: 'Неделя', left: 80, reset: 400 }] })
  journal.observe('a', sample(99, 50))
  journal.observe('a', sample(201, 60, 200))
  expect(journal.observe('a', sample(210, 80, 500)).recovered).toEqual(['5 ч'])
})

it('falls back to memory with malformed or unavailable storage', () => {
  localStorage.setItem('pult.quota.v1', '{')
  const journal = new QuotaJournal()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('full') })
  expect(journal.observe('a', sample(100, 10)).warnings).toHaveLength(1)
  expect(journal.persistent).toBe(false)
  expect(journal.observe('a', sample(101, 10)).warnings).toEqual([])
})
