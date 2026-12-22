import { expect, it } from 'vitest'
import type { Status } from './Usage'
import { age as ageLabel } from '../state/daily'
import { currentStatus, provisionalReset, recovery } from './quota'

const snapshot = (checkedAt: number, left: number, reset: number | null): Status => ({
  identity: 'one', checkedAt, ready: left > 0, models: [], user: '', plan: '', version: '',
  reason: '', login: null, space: '',
  windows: ['5 ч', 'Неделя'].map(label => ({ label, left, reset })),
})

it('groups two confirmed recoveries and ignores repeated readings', () => {
  const fresh = snapshot(201, 100, 800)
  expect(recovery(snapshot(100, 0, 200), fresh)).toEqual(['5 ч', 'Неделя'])
  expect(recovery(fresh, snapshot(202, 100, 800))).toEqual([])
})

it('distinguishes a moving full-window estimate from a reset already in progress', () => {
  const full = { label: '5 ч', left: 100, reset: 18100, durationMins: 300 }
  expect(provisionalReset(full, 100)).toBe(true)
  expect(provisionalReset({ ...full, reset: 18160 }, 160)).toBe(true)
  expect(provisionalReset(full, 160)).toBe(false)
  expect(provisionalReset({ ...full, reset: 12330 }, 100)).toBe(false)
  expect(provisionalReset({ ...full, left: 99 }, 100)).toBe(false)
  expect(provisionalReset({ ...full, durationMins: null }, 100)).toBe(false)
  expect(provisionalReset({ ...full, reset: null }, 100)).toBe(false)
  expect(provisionalReset({ ...full, durationMins: 10080, reset: 604900 }, 100)).toBe(true)
})

it('reports only the recovered window even when another blocks sending', () => {
  const next = snapshot(150, 0, 200)
  next.windows[0]!.left = 82
  expect(recovery(snapshot(100, 0, 200), next)).toEqual(['5 ч (досрочно)'])
  expect(next.ready).toBe(false)
})

it('ignores unknown, stale, out-of-order and unrelated readings', () => {
  const old = snapshot(100, 0, 200)
  const next = snapshot(210, 80, 400)
  for (const value of [undefined, {...old, identity: 'two'}, {...old, windows: []},
    {...old, checkedAt: 211}]) {
    expect(recovery(value, next)).toEqual([])
  }
  expect(recovery(old, snapshot(201, 100, 200))).toEqual([])
})

it('requires a new check after the deadline, including after sleep', () => {
  const status = snapshot(100, 55, 200)
  expect(currentStatus(status, 199).ready).toBe(true)
  expect(currentStatus(status, 200).ready).toBe(false)
  expect(currentStatus(status, 400).reason).toContain('Лимиты устарели')
  expect(currentStatus(snapshot(100, 0, 200), 400).ready).toBe(false)
})

it('labels age in seconds-based CLI timestamps', () => {
  expect(ageLabel(100, 150)).toBe('только что')
  expect(ageLabel(100, 220)).toBe('2 мин назад')
  expect(ageLabel(100, 3700)).toBe('1 ч назад')
})

it('keeps a fresh window visible while another awaits its reset check', () => {
  const status = snapshot(100, 55, 200)
  status.windows[1]!.reset = 300
  const result = currentStatus(status, 201)
  expect(result.ready).toBe(false)
  expect(result.windows.map(w => w.label)).toEqual(['Неделя'])
  expect(currentStatus({ ...status, stale: true }, 201).windows).toEqual([])
})
