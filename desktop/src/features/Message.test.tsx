import { afterEach, expect, it } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { Answer } from './Message'
import { TurnDetails } from './TokenDetails'
import type { Turn } from '../ipc/workspace'
import { duration } from './Activity'

afterEach(cleanup)

it('renders inline and display math alongside GFM, protecting inline and fenced code', async () => {
  const text = [
    'Угол \\(\\alpha\\) и $x^2$. Код `\\(skip\\)`.',
    '', '$$a^2 + b^2 = c^2$$', '', '\\[\\frac{x}{y}\\]', '',
    '| Заголовок | Результат |', '| --- | ---: |', '| Тест | **42** |',
    '', '- [x] Готово', '', '```ts', '\\[skip\\]', '```',
  ].join('\n')
  const { container } = render(<Answer text={text} animate />)
  await waitFor(() => expect(container.querySelectorAll('.katex')).toHaveLength(4), { timeout: 3500 })
  expect(container.querySelectorAll('.katex-display')).toHaveLength(2)
  expect(container.querySelector('code')?.textContent).toBe('\\(skip\\)')
  expect(container.querySelector('pre')?.textContent?.trim()).toBe('\\[skip\\]')
  expect(container.querySelector('.table-scroll tbody strong')?.textContent).toBe('42')
  expect(container.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(true)
})

it('does not fetch remote images or follow links embedded in untrusted math', async () => {
  const { container } = render(<Answer text={'$x$ $\\href{https://example.org}{bad}$ ![text](https://example.org/x) <script>bad()</script>'} />)
  await waitFor(() => expect(container.querySelector('.katex')).toBeTruthy())
  expect(container.querySelector('a, img, script')).toBeNull()
})

it('formats long tasks without rolling over after one hour', () => {
  expect(duration(200)).toBe('00:00')
  expect(duration(3602001)).toBe('01:00:02')
})

it('shows per-turn breakdown and omits unavailable details on historical replies', () => {
  const turn: Turn = { id:1, cursor:null, profile:'p', model:'same', effort:null, text:'x',
    context:'', error:'', answer:'', created:1000, state:'done', tokens:120 }
  const {container,rerender} = render(<TurnDetails turn={turn} />)
  expect(container.querySelector('summary')).toBeNull()
  rerender(<TurnDetails turn={{...turn,timeline:{followUps:[],stepOffset:0,
    helperUsage:{model:'same',calls:2,measured:1,tokens:25},
    breakdown:{calls:3,input:90,cached:60,output:30,reasoning:5}}}} />)
  expect(Array.from(container.querySelectorAll('b'), b=>b.textContent)).toEqual(['120','25*','30','60','30'])
  expect(Array.from(container.querySelectorAll('i'), i=>i.style.width)).toEqual(['25%','50%','25%'])
})
