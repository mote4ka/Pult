import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { chartPoints, QuotaCharts } from './QuotaCharts'
import type { QuotaSample } from './quotaJournal'

afterEach(cleanup)

const sample = (checkedAt: number, left: number, reset: number | null = null): QuotaSample =>
  ({ checkedAt, left, reset, label: '5 ч' })

it('uses real time on the horizontal axis and separates resets, upward corrections and offline gaps', () => {
  const points = chartPoints([sample(100, 91), sample(160, 70, 180), sample(200, 66), sample(220, 91), sample(6100, 60)])
  expect(points.map(p => p.start)).toEqual([true, false, true, true, true])
  expect(points[1]).toMatchObject({ x: 1, used: 30 })
  expect(chartPoints([sample(130, 23)])[0]).toMatchObject({ x: 50, used: 77 })
})

it('isolates profiles and windows, limits the period and lets the keyboard inspect individual checks', () => {
  const now = 200000
  const series = [
    { id: 'a', name: 'A', samples: [
      sample(now - 90000, 95), sample(now - 100, 80), sample(now, 77),
      { ...sample(now, 56), label: 'Неделя' },
    ] },
    { id: 'b', name: 'B', samples: [sample(now - 90000, 18)] },
  ]
  render(<QuotaCharts series={series} now={now} />)
  const plot = screen.getByRole('slider', { name: '5 ч · Расход лимитов' })
  expect(screen.getAllByRole('slider')).toHaveLength(2)
  expect(plot.getAttribute('aria-valuetext')).toContain('Использовано 23%')
  fireEvent.keyDown(plot, { key: 'Home' })
  expect(plot.getAttribute('aria-valuetext')).toContain('Использовано 20%')
  fireEvent.change(screen.getByLabelText('Профиль на графике'), { target: { value: 'b' } })
  expect(screen.queryByRole('slider')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '7 д' }))
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain('Использовано 82%')
})
it('draws one dashed line at the latest reported reset per window, even between checks', () => {
  const readings = [
    sample(100, 90, 150), sample(130, 85, 180), sample(160, 80),
    sample(200, 95, 220), sample(300, 75, 500),
    { ...sample(100, 20, 250), label: 'Неделя' },
    { ...sample(300, 90, 600), label: 'Неделя' },
  ]
  render(<QuotaCharts series={[{ id: 'a', name: 'A', samples: readings }]} now={300} />)
  const axes = screen.getAllByRole('slider')
  const markers = (i: number) => Array.from(axes[i]!.querySelectorAll('line[stroke-dasharray]'))
  expect(markers(0).map(l => l.getAttribute('x1'))).toEqual(['40', '60'])
  expect(markers(1).map(l => l.getAttribute('x1'))).toEqual(['75'])
  expect(markers(1)[0]!.querySelector('title')?.textContent).toContain('Сброс лимита')
  expect(axes[0]!.getAttribute('aria-valuetext')).toContain('Сброс лимита')
})

it('does not infer a reset time from a correction, missing data or a future deadline', () => {
  const points = chartPoints([sample(100, 50), sample(200, 70), sample(4500, 60, 4600)])
  expect(points.every(p => p.start && p.boundary === null)).toBe(true)
})
