import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { zipSync, strToU8 } from 'fflate'
import { hasDraft, prepareFiles, type Upload } from '../state/attachments'
import { draftKey } from '../state/routing'
import { recordAction } from '../state/streams'
import { tr } from '../i18n'
import { Steps } from './Activity'

afterEach(cleanup)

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
