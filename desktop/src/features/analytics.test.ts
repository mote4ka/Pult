import { beforeEach, expect, it } from 'vitest'
import { estimates, forecast, imminent } from './forecast'
import { QuotaJournal } from './quotaJournal'
import { aggregate, measuredTokens, midnights, monthUsage, partialTokens, period } from './report'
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

it('counts parallel worker tokens per profile without adding user requests or wall time', () => {
  const parent = {day:10, profile:'lead', project:'p', chat:'t', model:'m', tokens:35, requests:1, elapsed:80, timed:1, measured:1}
  const workers = {...parent, profile:'worker',tokens:40, workerTokens:40, workerCalls:2, workerMeasured:1, requests:0, elapsed:0, timed:0, measured:0}
  const {total,sorted} = aggregate([parent,workers],'profile','p')
  expect(total).toMatchObject({requests:1,elapsed:80,tokens:75,workerTokens:40})
  expect(sorted[0]?.[0]).toBe('worker')
  expect(measuredTokens(total)).toBe(2)
  expect(partialTokens(total)).toBe(true)
  expect(monthUsage([parent,workers],10,11,'worker').total.tokens).toBe(40)
})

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

it('groups across accounts by historical model while keeping helper calls distinct from turns', () => {
  const turn = { day:42, project:'p', profile:'first', chat:'a', model:'astra',
    requests:1, measured:1, timed:1, tokens:120, elapsed:670 }
  const rows = [turn, {...turn,profile:'second',tokens:50}, {...turn,model:'sol',tokens:30},
    {...turn,model:'sol',requests:0,timed:0,measured:0,tokens:25,helperCalls:2,helperMeasured:1,elapsed:0},
    {...turn,model:'',tokens:0}, {...turn,project:'q',model:'other',tokens:5}]
  const report = aggregate(rows,'model','p')
  expect(report.sorted.map(([name,t])=>[name,t.tokens])).toEqual([['astra',170],['sol',55],['',0]])
  expect(report.total).toMatchObject({requests:4, helperCalls:2, helperMeasured:1, tokens:225, elapsed:2680})
  expect(aggregate(rows,'profile','p').total).toEqual(report.total)
  expect(monthUsage(rows,42,43,'').total).toEqual(aggregate(rows,'model','').total)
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

it('groups measured tokens by local date and profile and keeps incomplete days distinct', () => {
  const leap = +new Date(2024, 1, 29)
  const march = +new Date(2024, 2, 1)
  const days = midnights(+new Date(2024, 1, 1), march)
  expect(days).toHaveLength(30)
  expect(days.at(-2)).toBe(leap)
  expect(midnights(+new Date(2024, 11, 1), +new Date(2025, 0, 1))).toHaveLength(32)
  const a = { project:'p', profile:'a', chat:'a', day:leap, requests:1, measured:1, tokens:90, timed:0, elapsed:0 }
  const rows = [a, { ...a, chat:'b', tokens:10 }, { ...a, profile:'b', measured:0, tokens:0 },
    { ...a, day:march, tokens:3000 }]
  const both = monthUsage(rows, days[0]!, march, '')
  expect(both.peak).toBe(100)
  expect(both.dates.get(leap)).toMatchObject({ requests:3, measured:2, tokens:100 })
  expect(monthUsage(rows, days[0]!, march, 'b').total).toMatchObject({ requests:1, measured:0 })
})

it('separates assistant use for the same model and counts cached and reasoning tokens once', () => {
  const turn = { project:'p', profile:'first', chat:'a', model:'astra',
    requests:1, measured:1, timed:1, tokens:120, elapsed:670, helperTokens:20, helperCalls:2, helperMeasured:1,
    detailed:1, breakdown:{calls:2,input:80,cached:40,output:20,reasoning:10} }
  const legacy = { project:'p', profile:'first', chat:'a', model:'astra',
    requests:1, measured:1, timed:1, tokens:30, elapsed:570 }
  const report = aggregate([turn,turn,legacy],'model','p')
  expect(report.total).toMatchObject({requests:3, helperCalls:4, helperMeasured:2, helperTokens:40, tokens:270,
    detailed:2, breakdown:{calls:4,input:160,cached:80,output:40,reasoning:20}})
  expect(report.sorted).toEqual([['astra',report.total]])
  expect(turn.breakdown.input).toBe(80)
})
