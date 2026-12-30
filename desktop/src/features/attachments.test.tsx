import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { Files } from './Attachments'
import { zipSync, strToU8 } from 'fflate'
import { hasDraft, prepareFiles, type Upload } from '../state/attachments'
import { draftKey } from '../state/routing'
import { recordAction } from '../state/streams'
import { tr } from '../i18n'
import { SentImages } from './AgentImages'
import { Message } from './Message'
import { Activity, Steps } from './Activity'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.mocked(invoke).mockReset()
})

function mockViewer() {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1200)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(800)
}

it('loads a large preview on demand, fits it and lets the user zoom and close', async () => {
  mockViewer()
  const thumbnail = 'data:image/jpeg;base64,AAAA'
  const large = 'data:image/jpeg;base64,BBBB'
  vi.mocked(invoke).mockResolvedValue(large)
  render(<Files turn={23} items={[{ name: 'shot.png', thumbnail, key: 'preview-key' }]} />)
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTitle('shot.png'))
  expect(invoke).toHaveBeenCalledWith('preview_image', { turn: 23, key: 'preview-key' })
  expect(screen.queryByLabelText(tr('Previous image'))).toBeNull()
  const photo = screen.getByAltText('shot.png')
  await waitFor(() => expect(photo.getAttribute('src')).toBe(large))
  Object.defineProperties(photo, { naturalWidth: { value: 1600 }, naturalHeight: { value: 800 } })
  fireEvent.load(photo)
  expect(photo.style.width).toBe('1200px')
  expect(photo.style.height).toBe('600px')
  fireEvent.click(screen.getByLabelText(tr('Zoom in')))
  expect(photo.style.width).toBe('1500px')
  fireEvent.click(screen.getByLabelText(tr('Actual size')))
  expect(photo.style.width).toBe('1600px')
  fireEvent.click(screen.getByLabelText(tr('Fit to window')))
  expect(photo.style.width).toBe('1200px')
  fireEvent.click(screen.getByLabelText(tr('Close')))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('enlarges legacy thumbnails and uses the sent image directly while a job is active', async () => {
  mockViewer()
  const item = { name: 'old.jpg', thumbnail: 'data:image/jpeg;base64,AAAA' }
  const view = render(<Files items={[item]} turn={2} />)
  fireEvent.click(screen.getByTitle(item.name))
  const photo = screen.getByAltText(item.name)
  Object.defineProperties(photo, { naturalWidth: { value: 224 }, naturalHeight: { value: 112 } })
  fireEvent.load(photo)
  expect(photo.style.width).toBe('1200px')
  await act(async () => { screen.getByRole('dialog').dispatchEvent(new Event('cancel')) })
  const data = 'data:image/png;base64,AAAA'
  view.rerender(<Files items={[{ ...item, data }]} />)
  fireEvent.click(screen.getByTitle(item.name))
  expect(screen.getByAltText(item.name).getAttribute('src')).toBe(data)
  expect(invoke).not.toHaveBeenCalled()
})

it('groups nine views, respects intervening follow-ups and opens the stored image by key', async () => {
  mockViewer()
  const src = 'data:image/jpeg;base64,AAAA'
  vi.mocked(invoke).mockResolvedValue(src)
  const steps = Array.from({length:9}, (_, i) =>
    ({id:String(i), image:'snap-' + i, status:'done', kind:'view', detail:'img' + i + '.png'} as const))
  const {container, rerender} = render(<Steps live steps={steps} />)
  expect(screen.getByText(tr('Viewed images · {0}',9))).toBeDefined()
  expect((await screen.findAllByRole('img'))).toHaveLength(9)
  expect(invoke).toHaveBeenCalledTimes(9)
  fireEvent.click(screen.getByTitle('img2.png'))
  expect(invoke).toHaveBeenCalledWith('agent_image', {id:'snap-2',large:true})
  expect(screen.getByRole('dialog')).toBeDefined()
  fireEvent.click(screen.getByLabelText(tr('Close')))
  rerender(<Steps live steps={steps} offset={2} additions={[{after:6, text:'Pause'}]} />)
  expect(Array.from(container.querySelectorAll('.step-list > *'), el => el.textContent))
    .toEqual([tr('Viewed images · {0}',4),'Pause',tr('Viewed images · {0}',5)])
  rerender(<Steps steps={[steps[0]!, {...steps[1]!, status:'failed'}, steps[2]!, 'note', steps[3]!,
    {id:'old',status:'done',kind:'view',detail:'old.png'}]} />)
  expect(container.querySelectorAll('.agent-views')).toHaveLength(3)
  expect(container.querySelectorAll('.tool-failed')).toHaveLength(1)
  expect(screen.getByText('old.png')).toBeDefined()
})

const shot = (image: string, kind: 'view' | 'image' = 'view') =>
  ({ id: image, kind, status: 'done' as const, image, detail: image + '.png' })

it('navigates deliveries in order, wraps both ways and keeps the dialog focused when zoom resets', async () => {
  mockViewer()
  vi.mocked(invoke).mockImplementation(async (_, args) => {
    const { id, large } = args as { id: string, large: boolean }
    return (large ? 'large-' : 'thumb-') + id
  })
  render(<SentImages deliveries={[['a', 'same.jpg'], ['b', 'same.jpg'], ['c', 'third.jpg']]} />)
  const buttons = await screen.findAllByRole('img')
  expect(invoke).toHaveBeenCalledTimes(3)
  fireEvent.click(buttons[1]!)
  const dialog = screen.getByRole('dialog')
  const photo = () => dialog.querySelector('img')!
  await waitFor(() => expect(photo().getAttribute('src')).toBe('large-b'))
  expect(screen.getByText('2 / 3')).toBeDefined()
  fireEvent.click(screen.getByLabelText(tr('Zoom in')))
  const fit = screen.getByLabelText(tr('Fit to window'))
  expect(fit.getAttribute('aria-pressed')).toBe('false')
  const next = screen.getByLabelText(tr('Next image'))
  next.focus()
  fireEvent.click(next)
  expect(screen.getByRole('dialog')).toBe(dialog)
  expect(document.activeElement).toBe(next)
  expect(fit.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('3 / 3')).toBeDefined()
  expect(dialog.getAttribute('aria-label')).toBe('third.jpg')
  expect(fireEvent.keyDown(next, { key: 'ArrowRight', altKey: true })).toBe(true)
  expect(screen.getByText('3 / 3')).toBeDefined()
  expect(fireEvent.keyDown(next, { key: 'ArrowRight' })).toBe(false)
  expect(screen.getByText('1 / 3')).toBeDefined()
  await waitFor(() => expect(photo().getAttribute('src')).toBe('large-a'))
  fireEvent.keyDown(next, { key: 'ArrowLeft' })
  expect(screen.getByText('3 / 3')).toBeDefined()
  fireEvent.click(screen.getByLabelText(tr('Previous image')))
  await waitFor(() => expect(photo().getAttribute('src')).toBe('large-b'))
  fireEvent.click(screen.getByLabelText(tr('Close')))
  const calls = vi.mocked(invoke).mock.calls.length
  fireEvent.keyDown(document, { key: 'ArrowRight' })
  expect(invoke).toHaveBeenCalledTimes(calls)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('steps through viewed images across follow-ups, without mixing errors, deliveries or other turns', async () => {
  mockViewer()
  vi.mocked(invoke).mockResolvedValue('preview')
  const turn = { id: 1, cursor: null, profile: 'p', model: 'm', effort: null, state: 'done' as const,
    created: 1, context: '', error: '', text: 'Task\n\nMore', answer: '',
    timeline: { stepOffset: 0, followUps: [{ after: 1, files: 0, length: 4 }] },
    steps: [shot('one'), 'note', { ...shot('broken'), status: 'failed' as const }, shot('sent', 'image'), shot('two')] }
  const {container} = render(<><Message name="Agent" turn={turn} /><SentImages deliveries={[['outside', 'outside.png']]} /></>)
  expect(container.querySelectorAll('.work-steps')).toHaveLength(2)
  await waitFor(() => expect(container.querySelectorAll('.agent-thumbnail img')).toHaveLength(4))
  fireEvent.click(screen.getByTitle('one.png'))
  expect(screen.getByText('1 / 2')).toBeDefined()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' })
  expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('two.png')
  expect(invoke).toHaveBeenLastCalledWith('agent_image', {id: 'two', large: true})
  fireEvent.click(screen.getByLabelText(tr('Close')))
  fireEvent.click(screen.getByRole('button', { name: 'sent.png' }))
  expect(screen.queryByLabelText(tr('Next image'))).toBeNull()
  expect(fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' })).toBe(true)
  await act(async () => screen.getByRole('dialog').dispatchEvent(new Event('cancel')))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the selected live delivery when the steps roll and new images arrive', async () => {
  mockViewer()
  vi.mocked(invoke).mockResolvedValue('preview')
  const a = shot('a', 'image'), b = shot('b', 'image'), c = shot('c', 'image')
  const job = { operation:'op', profile:'p', identity:'i', rows:[], started:Date.now(), text:'', answer:'',
    earlierImages:[a], steps:[shot('view'), b] }
  const {rerender} = render(<Activity job={job} />)
  await screen.findByAltText('b.png')
  fireEvent.click(screen.getByTitle('b.png'))
  const dialog = screen.getByRole('dialog')
  expect(screen.getByText('2 / 2')).toBeDefined()
  rerender(<Activity job={{...job, earlierImages:[a,b], steps:[c]}} />)
  expect(screen.getByRole('dialog')).toBe(dialog)
  expect(screen.getByText('2 / 3')).toBeDefined()
  fireEvent.keyDown(dialog, { key:'ArrowRight' })
  expect(dialog.getAttribute('aria-label')).toBe('c.png')
  await waitFor(() => expect(dialog.querySelector('img')?.getAttribute('src')).toBe('preview'))
})

it('ignores a stale large image and keeps the next thumbnail if its preview fails', async () => {
  mockViewer()
  let resolveFirst!: (url: string) => void
  vi.mocked(invoke).mockImplementation(async (_, args) => {
    const { id, large } = args as { id: string, large: boolean }
    if (!large) return 'thumb-' + id
    if (id === 'first') return new Promise<string>(resolve => { resolveFirst = resolve })
    throw Error('missing large image')
  })
  render(<Steps live steps={[shot('first'), shot('second')]} />)
  await screen.findByAltText('second.png')
  fireEvent.click(screen.getByTitle('first.png'))
  const dialog = screen.getByRole('dialog')
  fireEvent.keyDown(dialog, { key:'ArrowRight' })
  await act(async () => resolveFirst('out-of-order'))
  expect(dialog.querySelector('img')?.getAttribute('src')).toBe('thumb-second')
  fireEvent.error(dialog.querySelector('img')!)
  expect(screen.getByText(tr('Image preview unavailable.'))).toBeDefined()
  fireEvent.keyDown(dialog, { key:'ArrowLeft' })
  expect(dialog.querySelector('img')?.getAttribute('src')).toBe('thumb-first')
})

it('fetches a missing thumbnail only for a selected offscreen image and recovers from decode errors', async () => {
  mockViewer()
  const visible: Array<() => void> = []
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback:(items:{isIntersecting:boolean}[])=>void) {
      visible.push(() => callback([{isIntersecting:true}]))
    }
    observe() {}
    disconnect() {}
  })
  try {
    vi.mocked(invoke).mockImplementation(async (_, args) => {
      const { id, large } = args as { id:string, large:boolean }
      if (large && id === 'missing') throw Error('unavailable')
      return (large ? 'large-' : 'thumb-') + id
    })
    render(<Steps live steps={[shot('first'), shot('missing'), shot('bad')]} />)
    await act(async () => visible[0]!())
    expect(invoke).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTitle('first.png'))
    const dialog = screen.getByRole('dialog')
    const src = () => dialog.querySelector('img')?.getAttribute('src')
    fireEvent.keyDown(dialog, { key:'ArrowRight' })
    await waitFor(() => expect(src()).toBe('thumb-missing'))
    expect(invoke).toHaveBeenCalledTimes(4)
    fireEvent.keyDown(dialog, { key:'ArrowRight' })
    await waitFor(() => expect(src()).toBe('large-bad'))
    fireEvent.error(dialog.querySelector('img')!)
    await waitFor(() => expect(src()).toBe('thumb-bad'))
    fireEvent.error(dialog.querySelector('img')!)
    expect(screen.getByText(tr('Image preview unavailable.'))).toBeDefined()
    fireEvent.click(screen.getByLabelText(tr('Next image')))
    await waitFor(() => expect(src()).toBe('large-first'))
  } finally { vi.unstubAllGlobals() }
})

it('defers invisible previews and keeps a missing snapshot out of the viewer', async () => {
  let enter!: () => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback:(items:{isIntersecting:boolean}[])=>void) {
      enter = () => callback([{isIntersecting:true}])
    }
    observe() {}
    disconnect() {}
  })
  try {
    vi.mocked(invoke).mockRejectedValue(new Error('unavailable'))
    render(<SentImages deliveries={[['expired','old.png']]} />)
    expect(invoke).not.toHaveBeenCalled()
    await act(async () => enter())
    expect(invoke).toHaveBeenCalledTimes(1)
    expect((screen.getByTitle('old.png · ' + tr('Image preview unavailable.')) as HTMLButtonElement).disabled).toBe(true)
  } finally { vi.unstubAllGlobals() }
})

it('shows delivered images outside collapsed history without a model-controlled image URL', async () => {
  const item = {id:'delivery',kind:'image',status:'done',detail:'test.jpg',image:'key'} as const
  vi.mocked(invoke).mockResolvedValue('data:image/jpeg;base64,AAAA')
  const {container} = render(<><Steps steps={['newer work']}/><SentImages deliveries={[[item.image,item.detail]]} /></>)
  const img = await screen.findByRole('img')
  expect(img.closest('.work-steps')).toBeNull()
  expect(container.querySelectorAll('.agent-thumbnail')).toHaveLength(1)
  expect(invoke).toHaveBeenCalledWith('agent_image',{id:'key',large:false})
})

const existing: Upload = { kind: 'document', name: 'first.txt', text: 'one' }

it('keeps unsent files scoped by chat, profile and identity', () => {
  const draft = { text: '', files: [existing] }
  const drafts = new Map([[draftKey('chat', 'a', 'user'), draft]])
  expect(hasDraft(draft)).toBe(true)
  expect(drafts.get(draftKey('chat', 'b', 'user'))).toBeUndefined()
  expect(drafts.get(draftKey('chat', 'a', 'new'))).toBeUndefined()
  expect(drafts.get(draftKey('other', 'a', 'user'))).toBeUndefined()
})

it('rejects a whole batch on invalid input and enforces combined limits', async () => {
  const files = [existing]
  const text = new File(['你好'], 'demo.md')
  await expect(prepareFiles(files, [text, new File(['a\0b'], 'secret.bin')])).rejects.toThrow('secret.bin')
  await expect(prepareFiles(files, Array(6).fill(text))).rejects.toThrow(tr('Add up to 6 files per message.'))
  await expect(prepareFiles(files, [new File(['a'.repeat(99998)], 'big.txt')])).rejects.toThrow('big.txt')
  expect(files).toEqual([existing])
  expect(await prepareFiles(files, [text])).toEqual([existing, { kind: 'document', name: 'demo.md', text: '你好' }])
})

it('reads only the main DOCX text and rejects XML declarations that introduce entities', async () => {
  const file = (xml: string) => new File([new Uint8Array(zipSync({
    'word/document.xml': strToU8(xml), 'word/comments.xml': strToU8('<p><t>hidden</t></p>'),
  }))], 'book.docx')
  const body = '<w:document xmlns:w="urn:test"><w:p><w:t>При</w:t><w:t>вет</w:t></w:p><w:p><w:t>世</w:t></w:p></w:document>'
  await expect(prepareFiles([], [file(body)])).resolves.toEqual([{ kind: 'document', name: 'book.docx', text: 'Привет\n世' }])
  await expect(prepareFiles([], [file('<!DOCTYPE doc>' + body)])).rejects.toThrow('book.docx')
})

it('keeps follow-ups ordered as the activity window advances', () => {
  const { container } = render(<Steps live offset={15} steps={['Action', 'Comment']} preview="Streaming"
    additions={[{ after: 12, text: 'Early' }, { after: 16, text: 'One' }, { after: 16, text: 'Two' }]} />)
  expect(Array.from(container.querySelectorAll('.step-list > *'), node => node.textContent))
    .toEqual(['Early', 'Action', 'One', 'Two', 'Comment', 'Streaming'])
})

it('updates activity in place, keeps old notes and distinguishes failures and interruptions', () => {
  const start = { id: 'tool', kind: 'read', status: 'running', detail: 'notes.txt' } as const
  const steps = recordAction(['Checking'], start)
  const { container, rerender } = render(<Steps steps={steps} live />)
  expect(screen.getByText(tr('In progress'))).toBeDefined()
  const done = recordAction(steps, { ...start, status: 'failed', durationMs: 42, exitCode: 1 })
  expect(done).toHaveLength(2)
  rerender(<Steps steps={done} live />)
  expect(container.querySelector('.tool-failed')?.textContent).toContain(tr('Exit code {0}', 1))
  expect(screen.getByText('Checking')).toBeDefined()
  rerender(<Steps steps={steps} />)
  expect(container.querySelector('details.work-steps')?.hasAttribute('open')).toBe(false)
  expect(screen.getByText(tr('Interrupted'))).toBeDefined()
})
