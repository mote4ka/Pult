import { expect, it } from 'vitest'
import { estimateSharedTokens, localExchanges, MAX_SHARED_CHARS, planContext, sharedSources, type Exchange } from './contextBudget'

const render = (row: Exchange) => `You: ${row.text}\nReply: ${row.answer}`
const pair = (id: number, answer: string) => ({ id, text: `Q${id}`, answer })

it('preserves selected exchanges in order, even when compression is turned off above budget', () => {
  const rows = [pair(1, 'a'), pair(3, 'b')]
  const full = rows.map(render).join('\n\n')
  const plan = planContext(rows, render, full.length, true)
  expect(plan.text).toBe(full)
  expect(plan.sources).toEqual([{ id: 1, shortened: false }, { id: 3, shortened: false }])
  expect(planContext(rows, render, 1, false)).toEqual(plan)
  expect(planContext(rows, render, -1, true)).toEqual({ text: '', sources: [], shortened: 0, omitted: 2 })
})

it('keeps recent messages intact and marks only real excerpts', () => {
  const rows = [pair(1, 'start' + 'x'.repeat(MAX_SHARED_CHARS) + 'end'), pair(2, 'newest')]
  const result = planContext(rows, render, MAX_SHARED_CHARS, true)
  expect(result.text).toContain('start')
  expect(result.text.endsWith('end\n\n' + render(rows[1]!))).toBe(true)
  expect(result.sources).toEqual([{ id: 1, shortened: true }, { id: 2, shortened: false }])
  expect(result.shortened).toBe(1)
  expect(result.omitted).toBe(0)
})

it('honours the UTF-16 budget including separators, omits the oldest first and preserves emoji', () => {
  for (const limit of [0, 7, 81, 320, 657, 1200, 2300, MAX_SHARED_CHARS]) {
    for (const length of [0, 1, 2, 4, 8, 96]) {
      const rows = Array.from({ length }, (_, i) => pair(i + 1, '中🙂'.repeat(600)))
      const plan = planContext(rows, render, limit, true)
      expect(plan.text.length).toBeLessThanOrEqual(limit)
      expect(plan.text).not.toMatch(/[\uD800-\uDFFF]/u)
      expect(plan.sources.map(s => s.id)).toEqual(rows.slice(plan.omitted).map(r => r.id))
      expect(plan.shortened).toBe(plan.sources.filter(s => s.shortened).length)
    }
  }
})

it('counts quoted text and prompt overhead without confusing a preview with usage', () => {
  expect(estimateSharedTokens('  ')).toBe(0)
  expect(estimateSharedTokens('a'.repeat(400)) - estimateSharedTokens('a'.repeat(4))).toBe(99)
  expect(estimateSharedTokens('消息'.repeat(6))).toBeGreaterThan(estimateSharedTokens('hi'.repeat(6)))
  expect(estimateSharedTokens('"\\\n'.repeat(6))).toBeGreaterThan(estimateSharedTokens('any'.repeat(6)))
})

it('retains the strongest evidence of sharing each exchange', () => {
  const sent = sharedSources([{ id: 3, shortened: false }, { id: 3, shortened: true }, { id: 4, shortened: true }])
  expect([...sent]).toEqual([[3, false], [4, true]])
  expect(sharedSources().size).toBe(0)
})

it('groups only loaded text and excludes image-only items', () => {
  const messages = [
    { user: false, text: 'partial' }, { user: true, text: '', images: 2 },
    { user: true, text: 'Q2' }, { user: false, text: 'a' }, { user: false, text: 'b' },
  ]
  expect(localExchanges(messages)).toEqual([{ id: 1, text: '', answer: 'partial' }, pair(2, 'a\n\nb')])
})
