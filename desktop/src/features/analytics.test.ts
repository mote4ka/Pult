import { beforeEach, expect, it } from 'vitest'
import { estimates, forecast, imminent } from './forecast'
import { QuotaJournal } from './quotaJournal'
import { aggregate, period } from './report'
import { monthlyTotals, parseFee, readFees } from './subscriptions'
import type { Status } from './Usage'
import type { Profile } from '../ipc/workspace'

const point = (checkedAt: number, left: number, reset: number | null = 20000) =>
  ({ checkedAt, left, reset, label: '5 ч' })
const status = (checkedAt: number, left: number): Status => ({
  identity: 'one', checkedAt, windows: [point(checkedAt, left)],
  models: [], ready: true, reason: '', user: '', space: '', plan: '', version: '1', login: null,
})

beforeEach(() => localStorage.clear())

it('forecasts only after repeated declines and ignores duplicate readings', () => {
  const prior = [point(1000, 100), point(1900, 80)]
  const current = point(2800, 60)
  const estimate = forecast([...prior, current], current)!
  expect(estimate).toMatchObject({ rate: 80, depletedAt: 5500 })
  expect(imminent(estimate, 2800)).toBe(true)
  expect(imminent({ ...estimate, reset: 4800 }, 2800)).toBe(false)
  expect(imminent(estimate, 5600)).toBe(false)
  expect(forecast(prior, point(2800, 60, 30000))).toBeUndefined()
  expect(forecast(prior, point(2800, 60, null))).toBeUndefined()
  expect(forecast(prior, point(2800, 95))).toBeUndefined()
  expect(forecast(prior, point(2800, 80))).toBeUndefined()
  expect(forecast(prior, point(3800, 60))).toBeUndefined()
  expect(forecast([point(1, 100), point(2, 80)], point(3, 60))).toBeUndefined()
})

it('restores legacy history, alerts once per period and isolates account identities', () => {
  const options = { forecast: true, warning: true, critical: true, recovery: true }
  const old = new QuotaJournal()
  old.observe('id', status(1000, 100))
  old.observe('id', status(1900, 80))
  const serialized = JSON.parse(localStorage.getItem('pult.quota.v1')!)
  delete serialized.records[0][1].windows[0].forecastSent
  localStorage.setItem('pult.quota.v1', JSON.stringify(serialized))
  const journal = new QuotaJournal()
  expect(journal.observe('id', status(2800, 60), options)).toMatchObject([{ kind: 'forecast' }])
  expect(new QuotaJournal().observe('id', status(3700, 40), options)).toEqual([])
  const current = status(2800, 60)
  expect(estimates(journal, { id: current }, 2900).id).toHaveLength(1)
  expect(estimates(journal, { id: current }, 4000).id).toBeUndefined()
  expect(estimates(journal, { id: { ...current, identity: 'two' } }, 2900).id).toEqual([])
  journal.clearHistory()
  expect(estimates(journal, { id: current }, 2900).id).toEqual([])
})

it('reports full local calendar days and keeps missing measurements distinct from zero', () => {
  expect(period(new Date(2026, 0, 2, 3), 7)).toEqual({
    start: +new Date(2025, 11, 27), end: +new Date(2026, 0, 3),
  })
  const a = { project: 'p', chat: '1', profile: 'a', requests: 2, measured: 1, tokens: 10, timed: 1, elapsed: 2400 }
  const rows = [a, { ...a, chat: '2', tokens: 0 }, { ...a, project: 'q', chat: '3', profile: 'b' }]
  expect(aggregate(rows, 'project', '').sorted).toHaveLength(2)
  expect(aggregate(rows, 'profile', 'p').total).toEqual({ requests: 4, measured: 2, tokens: 10, timed: 2, elapsed: 4800 })
  expect(aggregate(rows, 'chat', 'q').sorted[0]?.[0]).toBe('3')
  expect(aggregate(rows, 'chat', 'missing').total.requests).toBe(0)
})

it('keeps prices in minor units, separated by currency, excluding expired subscriptions', () => {
  const monthly = parseFee('15,90', 'USD')!
  expect(monthly).toEqual({ currency: 'USD', cents: 1590 })
  for (const invalid of ['-5', '12.456', 'NaN', '1e3', '']) expect(parseFee(invalid, 'USD')).toBeUndefined()
  localStorage.setItem('fees', JSON.stringify([['a', monthly], ['b', monthly], ['c', parseFee('200', 'RUB')],
    ['d', monthly], ['e', { currency: 'bad', cents: -6 }]]))
  const fees = readFees('fees')
  const profiles: Profile[] = ['a', 'b', 'c', 'd', 'e'].map(id => ({
    id, name: id, enabled: false, provider: 'codex', eventKind: id === 'd' ? 'end' : 'renewal', eventDate: '2026-03-04',
  }))
  expect(fees.size).toBe(4)
  expect(monthlyTotals(profiles, fees, new Date(2026, 2, 5))).toEqual([['RUB', 20000], ['USD', 3180]])
  expect(readFees('other').size).toBe(0)
})
