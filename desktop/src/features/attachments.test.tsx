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
import { Steps } from './Activity'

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
