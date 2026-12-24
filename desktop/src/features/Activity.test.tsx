import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { Running } from '../state/streams'
import { thinkingMessages } from '../messages'
import { Activity } from './Activity'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function task(): Running {
  return { operation: 'one', started: Date.now(), text: '', answer: '', steps: [], rows: [], profile: '', identity: '' }
}

it('cycles through every phrase once per operation and preserves the timer across remounts', () => {
  vi.useFakeTimers()
  const job = task()
  const { unmount } = render(<Activity job={job} />)
  const label = () => screen.getByRole('status', { name: 'Обдумываю' }).textContent
  const phrases = Object.values(thinkingMessages)
  const order = [label()]
  for (let i = 1; i < phrases.length; i++) {
    act(() => vi.advanceTimersByTime(5000))
    order.push(label())
  }
  expect(new Set(order).size).toBe(phrases.length)
  expect(order.slice().sort()).toEqual(phrases.map(([ru]) => ru + '…').sort())
  unmount()
  expect(vi.getTimerCount()).toBe(0)
  const { rerender } = render(<Activity job={job} />)
  expect(label()).toBe(order.at(-1))
  act(() => vi.advanceTimersByTime(5000))
  expect(label()).toBe(order[0])
  rerender(<Activity job={{ ...job, operation: 'two' }} />)
  const second = label()
  act(() => vi.advanceTimersByTime(5000))
  expect([second, label()]).not.toEqual(order.slice(0, 2))
})

it('preserves real job states and only shows reported token counts', () => {
  vi.useFakeTimers()
  const job = task()
  const { rerender, container } = render(<Activity job={{ ...job, queued: true }} />)
  act(() => vi.advanceTimersByTime(11000))
  expect(screen.getByText('В очереди…')).toBeDefined()
  expect(container.querySelector('.work-stats')?.textContent).toBe('(00:11)')
  const permission = { id: 'id', right: 'read', detail: '', host: false, once: [] } as const
  rerender(<Activity job={{ ...job, permission, tokens: 187 }} />)
  expect(screen.getByText('Ожидает разрешения…')).toBeDefined()
  expect(container.querySelector('.work-stats')?.textContent).toBe('(00:11 · 187 ток.)')
  rerender(<Activity job={{ ...job, answer: 'ok' }} />)
  expect(screen.getByText('Пишу ответ…')).toBeDefined()
})
it('reports actual connection progress, warns after silence and respects permission waits', () => {
  vi.useFakeTimers()
  const job = { ...task(), stage:'quota', proxyPing:0 }
  const { rerender } = render(<Activity job={job} />)
  expect(screen.getByText('Проверяю лимиты подписки…')).toBeDefined()
  expect(screen.getByText('Прокси TCP · 0 мс')).toBeDefined()
  act(() => vi.advanceTimersByTime(30000))
  expect(screen.getByText(/Нет событий Codex уже 00:30/)).toBeDefined()
  rerender(<Activity job={{ ...job, accepted:true, lastActivity:Date.now(), proxyPing:null }} />)
  expect(screen.queryByText(/Нет событий Codex/)).toBeNull()
  expect(screen.getByText('Порт прокси не ответил')).toBeDefined()
  rerender(<Activity job={{ ...job, permission:{id:'test', right:'read', detail:'', host:false, once:[]} }} />)
  expect(screen.queryByText(/Нет событий Codex/)).toBeNull()
})
