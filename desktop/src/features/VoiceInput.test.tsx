import { useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { encodeSamples, insertSpeech, record } from './voiceCapture'
import { useVoiceInput } from './VoiceInput'
import { tr } from '../i18n'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
vi.mock('./voiceCapture', async importOriginal => ({
  ...await importOriginal<typeof import('./voiceCapture')>(), record: vi.fn(),
}))

function Input({ scope = 'chat' }: { scope?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('До после')
  const voice = useVoiceInput(ref, scope, false, setText)
  return <>
    <textarea ref={ref} value={text} readOnly={voice.locked} onChange={event => setText(event.target.value)} />
    {voice.button}{voice.panel}
  </>
}
const start = () => fireEvent.click(screen.getByLabelText(tr('Voice input')))
const finish = () => fireEvent.click(screen.getByLabelText(tr('Finish dictation')))

beforeEach(() => {
  localStorage.clear()
  vi.resetAllMocks()
  vi.mocked(record).mockImplementation((signal, started) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject('cancelled'))
    started(() => resolve(new Float32Array([0.5])), true)
  }))
})
afterEach(cleanup)

it('keeps the cursor, spacing and message bound and encodes signed 16-bit samples', () => {
  expect(insertSpeech('До после', 2, 2, ' слова ', 42)).toEqual({ text: 'До слова после', cursor: 8 })
  expect(insertSpeech('Привет, мир!', 8, 11, 'Москва', 20).text).toBe('Привет, Москва!')
  expect(() => insertSpeech('', 0, 0, 'Лимит', 2)).toThrow()
  expect(Array.from(atob(encodeSamples(Float32Array.of(-1, 0, 0.5, 1))), ch => ch.charCodeAt(0)))
    .toEqual([0,128,0,0,0,64,255,127])
})

it('requires a separate model download and microphone click before Russian dictation', async () => {
  let downloaded = false
  vi.mocked(invoke).mockImplementation((async (cmd: string) => {
    if (cmd === 'voice_ready') return downloaded
    if (cmd === 'download_voice_model') { downloaded = true; return }
    if (cmd === 'transcribe_voice') return 'слова'
  }) as typeof invoke)
  render(<Input />)
  const field = screen.getByRole('textbox') as HTMLTextAreaElement
  field.setSelectionRange(2, 2)
  start()
  const download = await screen.findByText(tr('Download Whisper'))
  expect(invoke).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByLabelText(tr('Dictation language')), { target: { value: 'ru' } })
  fireEvent.click(download)
  await screen.findByText(tr('Whisper is ready. Click the microphone to dictate.'))
  expect(record).not.toHaveBeenCalled()
  start()
  await screen.findByLabelText(tr('Finish dictation'))
  expect(field.readOnly).toBe(true)
  finish()
  await waitFor(() => expect(field.value).toBe('До слова после'))
  expect(field.selectionStart).toBe(8)
  expect(field.readOnly).toBe(false)
  expect(invoke).toHaveBeenCalledWith('transcribe_voice', { audio: 'AEA=', language: 'ru', preview: false })
})

it('shows live speech without changing the draft and waits for the last preview before inserting once', async () => {
  let reply!: (value: string) => void
  vi.mocked(invoke).mockResolvedValueOnce(true)
    .mockResolvedValueOnce('Привет')
    .mockReturnValueOnce(new Promise(resolve => { reply = resolve }))
    .mockResolvedValueOnce('Привет, мир!')
  render(<Input />)
  const field = screen.getByRole('textbox') as HTMLTextAreaElement
  field.setSelectionRange(2, 2)
  start()
  await screen.findByLabelText(tr('Finish dictation'))
  const frame = vi.mocked(record).mock.calls[0]![2]
  const samples = new Float32Array(16_000 * 4).fill(0.1)
  await act(async () => frame(samples.subarray(0, 32_000)))
  expect(screen.getByLabelText(tr('Live transcript')).textContent).toBe('Привет')
  expect(field.value).toBe('До после')
  act(() => frame(samples))
  finish()
  await screen.findByText(tr('Recognizing speech locally…'))
  expect(invoke).toHaveBeenCalledTimes(3)
  await act(async () => reply('Привет ми'))
  await waitFor(() => expect(field.value).toBe('До Привет, мир! после'))
  expect(screen.queryByLabelText(tr('Live transcript'))).toBeNull()
})

it('discards late transcription on chat or account change', async () => {
  let resolve!: (value: string) => void
  vi.mocked(invoke).mockResolvedValueOnce(true).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const view = render(<Input />)
  start()
  await screen.findByLabelText(tr('Finish dictation'))
  finish()
  await screen.findByText(tr('Recognizing speech locally…'))
  view.rerender(<Input scope="other" />)
  await act(async () => resolve('личный текст'))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('До после')
})

it('releases the recorder on Escape and never transcribes cancelled audio', async () => {
  vi.mocked(invoke).mockResolvedValue(true)
  render(<Input />)
  start()
  await screen.findByLabelText(tr('Finish dictation'))
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
  expect(vi.mocked(record).mock.calls[0]![0].aborted).toBe(true)
  expect(invoke).toHaveBeenCalledTimes(1)
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(false)
})

it('handles denied microphone permission without changing the draft', async () => {
  vi.mocked(invoke).mockResolvedValue(true)
  vi.mocked(record).mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
  render(<Input />)
  start()
  await screen.findByText(tr('Allow microphone access in system settings and try again.'))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('До после')
})
