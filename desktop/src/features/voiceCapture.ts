// The recorder is never connected to the speakers. Only the local Rust command
// receives PCM, with the same 60 s / 16 kHz bound on each side.
export const rate = 16000
export const seconds = 60

export function insertSpeech(value: string, start: number, end: number, words: string, max: number) {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const spoken = words.trim()
  if (!spoken) throw 'silent'
  const left = before && !/[\s([{«“]$/u.test(before) && !/^[.,!?;:]/.test(spoken) ? ' ' : ''
  const right = after && !/^[\s.,!?;:)\]}»”]/u.test(after) ? ' ' : ''
  const text = before + left + spoken + right + after
  if (max >= 0 && text.length > max) throw 'limit'
  return { text, cursor: before.length + left.length + spoken.length }
}

export function encodeSamples(samples: Float32Array) {
  const size = Math.min(samples.length, rate * seconds)
  const pcm = new Uint8Array(size * 2)
  const view = new DataView(pcm.buffer)
  for (let i = 0; i < size; i++) {
    const sample = Math.min(1, Math.max(-1, samples[i]!))
    view.setInt16(i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
  }
  let binary = ''
  for (let i = 0; i < pcm.length; i += 8192) binary += String.fromCharCode(...pcm.subarray(i, i + 8192))
  return btoa(binary)
}

async function decode(recording: Blob) {
  if (!recording.size) throw 'silent'
  const decoder = new OfflineAudioContext(1, rate, rate)
  const buffer = await decoder.decodeAudioData(await recording.arrayBuffer())
  const mono = new OfflineAudioContext(1, Math.min(buffer.length, rate * seconds), rate)
  const node = mono.createBufferSource()
  node.buffer = buffer
  node.connect(mono.destination)
  node.start()
  return (await mono.startRendering()).getChannelData(0)
}

type Started = (stop: () => void, live: boolean) => void
type Frame = (audio: Float32Array) => void

async function liveCapture(stream: MediaStream, signal: AbortSignal, started: Started, frame: Frame) {
  let context: AudioContext | undefined
  let input: AudioWorkletNode | undefined
  let startup: number | undefined
  const close = () => { void context?.close().catch(() => {}) }
  signal.addEventListener('abort', close, { once: true })
  try {
    context = new AudioContext({ sampleRate: rate })
    if (!context.audioWorklet || context.sampleRate !== rate) return
    const timeout = new Promise<never>((_, reject) => {
      startup = window.setTimeout(() => reject('device'), 4000)
    })
    await Promise.race([context.audioWorklet.addModule('/voice-pcm.js'), timeout])
    signal.throwIfAborted()
    input = new AudioWorkletNode(context, 'pult-microphone', { channelCount: 1, channelCountMode: 'explicit' })
    context.createMediaStreamSource(stream).connect(input)
    input.connect(context.destination)
    await Promise.race([context.resume(), timeout])
  } catch {
    // Older WebViews may not support AudioWorklet or a 16 kHz AudioContext.
    input = undefined
  } finally {
    clearTimeout(startup)
    signal.removeEventListener('abort', close)
    if (!input) close()
  }
  if (!input || !context) return
  const node = input
  const samples = new Float32Array(rate * seconds)
  let length = 0
  let timer: number | undefined
  let flushing = false
  let rejectSession: (reason: string) => void
  const cancel = () => rejectSession('cancelled')
  const lost = () => rejectSession('device')
  const track = stream.getAudioTracks()[0]!
  try {
    signal.throwIfAborted()
    return await new Promise<Float32Array>((resolve, reject) => {
      rejectSession = reject
      const end = () => resolve(samples.subarray(0, length))
      const stop = () => {
        if (flushing) return
        flushing = true
        clearTimeout(timer)
        timer = window.setTimeout(end, 250)
        node.port.postMessage('flush')
      }
      signal.addEventListener('abort', cancel, { once: true })
      track.addEventListener('ended', lost)
      node.onprocessorerror = lost
      node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
        if (signal.aborted) return
        if (!data) { end(); return }
        if (!length) {
          clearTimeout(timer)
          timer = window.setTimeout(stop, seconds * 1000)
          started(stop, true)
        }
        const block = data.subarray(0, samples.length - length)
        samples.set(block, length)
        length += block.length
        if (!flushing && !signal.aborted) frame(samples.subarray(0, length))
        if (length === samples.length) end()
      }
      // Only show “Listening” after the first real audio block is available.
      timer = window.setTimeout(lost, 4000)
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    track.removeEventListener('ended', lost)
    node.port.close()
    node.disconnect()
    await context.close().catch(() => {})
  }
}

export async function record(signal: AbortSignal, started: Started, frame: Frame): Promise<Float32Array> {
  if (!navigator.mediaDevices?.getUserMedia) throw 'unsupported'
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    channelCount: 1, noiseSuppression: true, echoCancellation: true, autoGainControl: true,
  } })
  const release = () => stream.getTracks().forEach(track => track.stop())
  signal.addEventListener('abort', release, { once: true })
  let timer: number | undefined
  try {
    signal.throwIfAborted()
    if (typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined') {
      const result = await liveCapture(stream, signal, started, frame)
      signal.throwIfAborted()
      if (result) return result
    }
    if (typeof MediaRecorder === 'undefined' || typeof OfflineAudioContext === 'undefined') throw 'unsupported'
    const recorder = new MediaRecorder(stream)
    const parts: Blob[] = []
    const result = await new Promise<Blob>((resolve, reject) => {
      const stop = () => { if (recorder.state === 'recording') recorder.stop() }
      signal.addEventListener('abort', () => { stop(); reject('cancelled') }, { once: true })
      recorder.ondataavailable = e => parts.push(e.data)
      recorder.onerror = () => reject('device')
      recorder.onstop = () => resolve(new Blob(parts, { type: recorder.mimeType }))
      recorder.start()
      timer = window.setTimeout(stop, seconds * 1000)
      started(stop, false)
    })
    signal.throwIfAborted()
    return decode(result)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', release)
    release()
  }
}
