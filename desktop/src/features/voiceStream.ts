import { invoke } from '@tauri-apps/api/core'
import { encodeSamples, rate } from './voiceCapture'

const interval = rate * 1.6
const pause = rate * 0.64
const windowSize = rate * 8

function speech(samples: Float32Array) {
  const frame = rate / 50
  for (let i = 0; i < samples.length; i += frame) {
    const end = Math.min(samples.length, i + frame)
    let energy = 0
    for (let j = i; j < end; j++) energy += samples[j]! ** 2
    if (energy > (end - i) * 0.002 ** 2) return true
  }
  return false
}

function transcribe(samples: Float32Array, language: string, preview: boolean) {
  return invoke<string>('transcribe_voice', { audio: encodeSamples(samples), language, preview })
}

const join = (first: string, next: string) => [first, next.trim()].filter(Boolean).join(' ')

// AudioWorklet supplies a growing view of the same recording. Keep one decode
// in flight and sample the newest view when the decoder is free again.
export function dictation(signal: AbortSignal, language: () => string, show: (text: string) => void) {
  let current = language()
  let committed = ''
  let offset = 0
  let seen = 0
  let voiced = 0
  let sent = 0
  let pending: Promise<void> | undefined
  let stopping = false
  let pausedAt = 0

  function checkLanguage() {
    if (language() === current) return
    current = language()
    committed = ''
    offset = sent = pausedAt = 0
    show('')
  }

  function frame(audio: Float32Array) {
    if (stopping || signal.aborted) return
    checkLanguage()
    if (speech(audio.subarray(seen))) voiced = audio.length
    seen = audio.length
    if (pending || voiced <= offset) return
    // Finalize completed phrases during pauses. A rolling preview by itself
    // never advances the insertion point or loses words from a long sentence.
    const complete = seen - voiced >= pause && voiced - offset >= rate * 2 && pausedAt !== voiced
    if (!complete && (voiced <= sent || seen - Math.max(offset, sent) < interval)) return
    const end = complete ? voiced + rate / 4 : seen
    const start = complete ? offset : Math.max(offset, end - windowSize)
    sent = seen
    if (complete) pausedAt = voiced
    const lang = current
    pending = transcribe(audio.subarray(start, end), lang, !complete).then(words => {
      if (signal.aborted || lang !== language() || !words.trim()) return
      if (complete) {
        committed = join(committed, words)
        offset = end
      }
      show(complete ? committed : join(committed, (start > offset ? '… ' : '') + words))
    }).catch(() => {
      // The final pass retries from the last successful phrase, with the full audio available.
    }).finally(() => { pending = undefined })
  }

  async function finish(audio: Float32Array) {
    stopping = true
    await pending
    signal.throwIfAborted()
    checkLanguage()
    let tail = audio.subarray(offset)
    if (committed && tail.length < rate / 3) {
      // Preserve a very short last word after a pause.
      const padded = new Float32Array(rate)
      padded.set(tail)
      tail = padded
    }
    try {
      return join(committed, await transcribe(tail, current, false))
    } catch (error) {
      if (error === 'silent' && committed) return committed
      throw error
    }
  }

  return { frame, finish }
}
