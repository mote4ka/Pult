import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import { ContextMenus } from './ContextMenu'
import { Answer, Message } from './Message'
import { TurnDetails } from './TokenDetails'
import type { Turn } from '../ipc/workspace'
import { duration } from './Activity'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })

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

it('preserves local launcher and video targets in stored replies and only invokes the host on click', async () => {
  const turn: Turn = { id: 100, cursor: null, profile: 'account', model: 'model', effort: null, text: 'test',
    context: '', error: '', created: 100, state: 'done',
    answer: '[Запустить Animation Studio](<D:/Game/Start Animation Studio.cmd>) · ' +
      '[Видео до и после коррекции](file:///D:/Game/%D0%94%D0%BE%20и%20после.mp4) · ' +
      '[Видео перезарядки](./Videos/reload.mkv)' }
  const { getByRole, container } = render(<Message turn={turn} project="game" name="Agent" />)
  const buttons = Array.from(container.querySelectorAll('button.local-link'), b => b.getAttribute('title'))
  expect(buttons).toEqual(['D:/Game/Start Animation Studio.cmd', 'D:/Game/До и после.mp4', 'Videos/reload.mkv'])
  expect(container.querySelector('a,video,img')).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
  const reload = getByRole('button', { name: 'Видео перезарядки' })
  fireEvent.click(reload)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('open_local_link', { project: 'game', path: 'Videos/reload.mkv', reveal: false })
  await waitFor(() => expect(reload.hasAttribute('disabled')).toBe(false))
})

it('shares the link policy with streamed math and decodes once', async () => {
  const { container } = render(<Answer animate project="game" text={String.raw`$x$ [1](C:\Tools\run.bat) [2](/D:/Video%2520file.mov) [3](file://localhost/C:/пример.mp4) [4](https://example.com/v)`} />)
  await waitFor(() => expect(container.querySelector('.katex')).toBeTruthy())
  expect(Array.from(container.querySelectorAll('button.local-link'), b => b.getAttribute('title')))
    .toEqual(['C:/Tools/run.bat', 'D:/Video%20file.mov', 'C:/пример.mp4'])
  expect(container.querySelector('a')?.href).toBe('https://example.com/v')
  expect(invoke).not.toHaveBeenCalled()
})

it('leaves unsafe schemes, remote shares, path escapes, images and bare labels inert', () => {
  const paths = ['javascript:evil', 'data:text/plain,bad', 'file://host/a.mp4', '//host/path', '%5c%5chost/path',
    '%6Aavascript%3Aevil', '../file', '%2e%2e/foo', 'name%00.mp4', 'file:///C:/bad%3Astream', 'powershell:evil',
    '#section', 'v.mp4?cmd=run', '%E2%80%AEevil.cmd', 'a%FF.mp4']
  const { container } = render(<Answer project="p" text={'Запустить · Видео ![alt](file:///C:/image.jpg) ' +
    paths.map(p => '[label](' + p + ')').join(' ')} />)
  expect(container.querySelector('a,button,img,video')).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
})

it('can reveal a launcher without running it and reports unavailable paths inline', async () => {
  const { getByRole, findByText } = render(<ContextMenus><Answer project="p" text="[Run](build.cmd)" /></ContextMenus>)
  const button = getByRole('button', { name: 'Run' })
  fireEvent.contextMenu(button)
  expect(await findByText(tr('Copy file path'))).toBeTruthy()
  fireEvent.click(await findByText(tr('Open containing folder')))
  expect(invoke).toHaveBeenCalledWith('open_local_link', { project: 'p', path: 'build.cmd', reveal: true })
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  vi.mocked(invoke).mockRejectedValueOnce('Could not open this local file.')
  fireEvent.click(button)
  expect(await findByText(tr('Could not open this local file.'))).toBeTruthy()
})
it('keeps the active link disabled as the answer streams and resets it for a new target', async () => {
  let finish!: () => void
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const { getByRole, rerender } = render(<Answer project="p" text="[Run](file://D:/Start.bat)" />)
  const button = getByRole('button')
  fireEvent.click(button)
  expect(invoke).toHaveBeenCalledWith('open_local_link', { project: 'p', path: 'D:/Start.bat', reveal: false })
  rerender(<Answer project="p" text="[Run](file://D:/Start.bat) More…" />)
  expect(getByRole('button')).toBe(button)
  expect(button.hasAttribute('disabled')).toBe(true)
  finish()
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  rerender(<Answer project="p" text="[Run](elsewhere.exe)" />)
  expect(getByRole('button')).not.toBe(button)
})
