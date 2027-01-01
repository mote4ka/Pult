import { beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { dictation } from './voiceStream'
import { rate } from './voiceCapture'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
beforeEach(() => vi.resetAllMocks())

function fixture() {
  const controller = new AbortController()
  let lang = 'ru'
  const show = vi.fn()
  const capture = dictation(controller.signal, () => lang, show)
  return { ...capture, show, controller, language: (next: string) => { lang = next } }
}

it('keeps quiet words following a pause and only decodes the uncommitted tail on stop', async () => {
  const { frame, finish, show } = fixture()
  vi.mocked(invoke).mockResolvedValueOnce('Один').mockResolvedValueOnce('Один два.').mockResolvedValueOnce('Да.')
  const audio = new Float32Array(rate * 9)
  audio.fill(0.1, 0, rate * 2)
  audio.fill(0.0025, audio.length - rate / 4)
  frame(audio.subarray(0, rate * 2))
  await vi.waitFor(() => expect(show).toHaveBeenCalledWith('Один'))
  frame(audio.subarray(0, rate * 3))
  await vi.waitFor(() => expect(show).toHaveBeenCalledWith('Один два.'))
  expect(await finish(audio)).toBe('Один два. Да.')
  const args = vi.mocked(invoke).mock.calls[2]![1] as {audio:string}
  expect(atob(args.audio)).toHaveLength((audio.length - rate * 2.25) * 2)
})

it('coalesces slow previews and never appends overlapping words', async () => {
  const { frame, finish } = fixture()
  const audio = new Float32Array(rate * 12).fill(0.12)
  let reply!: (s:string) => void
  vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { reply = resolve })).mockResolvedValueOnce('Фраза целиком.')
  for (let n = 2; n <= 12; n++) frame(audio.subarray(0, rate * n))
  expect(invoke).toHaveBeenCalledTimes(1)
  const result = finish(audio)
  reply('Фраза')
  expect(await result).toBe('Фраза целиком.')
  expect(invoke).toHaveBeenCalledTimes(2)
})

it('uses all samples in the new language if the user switches during recognition', async () => {
  const { frame, finish, language, show } = fixture()
  const audio = new Float32Array(rate * 2).fill(0.12)
  vi.mocked(invoke).mockResolvedValueOnce('Неверный язык').mockResolvedValueOnce('Hello')
  frame(audio)
  language('en')
  expect(await finish(audio)).toBe('Hello')
  expect(show).not.toHaveBeenCalledWith('Неверный язык')
  expect(invoke).toHaveBeenLastCalledWith('transcribe_voice',expect.objectContaining({ language:'en',preview:false }))
})

it('ignores a late result on cancellation and keeps the preexisting draft untouched',async () => {
  const { frame, finish, controller, show } = fixture()
  vi.mocked(invoke).mockResolvedValueOnce('late')
  const audio = new Float32Array(rate * 2).fill(0.1)
  frame(audio)
  controller.abort()
  await expect(finish(audio)).rejects.toThrow()
  expect(show).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledTimes(1)
})
