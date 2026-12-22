import { afterEach, expect, it } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { Answer } from './Message'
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
