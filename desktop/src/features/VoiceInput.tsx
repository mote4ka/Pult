import { Channel, invoke } from '@tauri-apps/api/core'
import { Check, LoaderCircle, Mic, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { locale, tr } from '../i18n'
import { insertSpeech, record, seconds } from './voiceCapture'
import { dictation } from './voiceStream'
import './voice.css'

type Phase = 'idle' | 'check' | 'offer' | 'download' | 'ready' | 'permission' | 'recording' | 'decoding' | 'failed'
const languages = { ru: 'Русский', en: 'English', zh: '中文', auto: 'Auto' }
const preference = 'pult.voice.language'
let owner: AbortController | undefined

function defaultLanguage() {
  const saved = localStorage.getItem(preference)
  if (saved && Object.hasOwn(languages, saved)) return saved
  return locale.startsWith('ru') || navigator.languages?.some(lang => lang.startsWith('ru')) ? 'ru' : 'auto'
}

function problem(error: unknown) {
  if (error === 'changed') return tr('The draft changed. Dictate again to keep your edits.')
  if (error === 'busy') return tr('Dictation is busy. Finish the other recording first.')
  if (error === 'storage') return tr('Could not save Whisper. Check disk space.')
  if (error === 'download') return tr('Whisper download or verification failed. Check your connection and retry.')
  if (error === 'silent') return tr('No speech detected. Try again.')
  if (error === 'limit') return tr('The dictated text would exceed the message limit.')
  if (error === 'unsupported') return tr('This webview cannot record audio.')
  if (error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name))
    return tr('Allow microphone access in system settings and try again.')
  if (error === 'device' || (error instanceof DOMException && ['NotFoundError', 'NotReadableError'].includes(error.name)))
    return tr('No microphone available. Check the device and try again.')
  return tr('Could not recognize speech. Try again.')
}

export function useVoiceInput(field: RefObject<HTMLTextAreaElement | null>, scope: string,
  disabled: boolean, update: (value: string) => void) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState('')
  const [language, choose] = useState(defaultLanguage)
  const [progress, setProgress] = useState(0)
  const [preview, show] = useState('')
  const [live, setLive] = useState(false)
  const transcript = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = transcript.current
    if (node) node.scrollTop = node.scrollHeight
  }, [preview])
  const pending = useRef<AbortController | null>(null)
  const finish = useRef<(() => void) | null>(null)
  const insert = useRef(update)
  const languageRef = useRef(language)
  const cursor = useRef<number | null>(null)
  const locked = ['check','permission','recording','decoding'].includes(phase)
  const recording = phase === 'recording'
  function release() {
    if (pending.current === owner) owner = undefined
    pending.current?.abort()
    pending.current = null
    finish.current = null
  }
  function cancel() {
    release()
    setPhase('idle')
  }
  useLayoutEffect(() => {
    setPhase('idle')
    cursor.current = null
    return release
  }, [scope, disabled])
  useLayoutEffect(() => {
    insert.current = update
    languageRef.current = language
    if (cursor.current !== null && !locked) {
      const focused = document.activeElement
      if (focused === document.body || (focused && field.current?.closest('.compose')?.contains(focused))) {
        field.current?.focus({ preventScroll: true })
      }
      field.current?.setSelectionRange(cursor.current, cursor.current)
      cursor.current = null
    }
  })
  useLayoutEffect(() => {
    if (!locked) return
    const hide = () => { if (document.hidden) cancel() }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('keydown', escape, true)
    }
  }, [locked])

  async function begin(download: boolean) {
    const input = field.current
    if (pending.current || disabled || !input || input.disabled) return
    if (owner) { setMessage(problem('busy')); setPhase('failed'); return }
    const { value, selectionStart, selectionEnd } = input
    const token = new AbortController()
    pending.current = owner = token
    const { signal } = token
    setProgress(0)
    show('')
    setLive(false)
    try {
      if (download) {
        setPhase('download')
        const channel = new Channel<number>()
        channel.onmessage = v => { if (!signal.aborted) setProgress(v) }
        await invoke('download_voice_model', { progress: channel })
        if (!signal.aborted) setPhase('ready')
        return
      }
      setPhase('check')
      const ready = await invoke<boolean>('voice_ready')
      if (signal.aborted) return
      if (!ready) { setPhase('offer'); return }
      setPhase('permission')
      const speech = dictation(signal, () => languageRef.current, show)
      const audio = await record(signal, (stop, streaming) => {
        finish.current = stop
        setLive(streaming)
        setPhase('recording')
      }, speech.frame)
      signal.throwIfAborted()
      setPhase('decoding')
      const words = await speech.finish(audio)
      if (signal.aborted || input !== field.current || !input.isConnected || input.disabled) return
      if (value !== input.value) throw 'changed'
      const result = insertSpeech(value, selectionStart, selectionEnd, words, input.maxLength)
      cursor.current = result.cursor
      insert.current(result.text)
      setPhase('idle')
    } catch (error) {
      if (!signal.aborted) {
        setMessage(problem(error))
        setPhase(error === 'model' ? 'offer' : 'failed')
      }
    } finally {
      if (pending.current === token) release()
    }
  }
  const action = recording ? tr('Finish dictation') : tr('Voice input')
  const button = <button className="icon voice-button" type="button" aria-label={action}
    title={action} aria-pressed={recording} disabled={disabled || phase === 'download' || (locked && !recording)}
    onClick={() => recording ? finish.current?.() : void begin(false)}>
    {recording ? <Check /> : locked || phase === 'download' ? <LoaderCircle className="voice-spin" /> : <Mic />}
  </button>
  const panel = phase !== 'idle' && <div className="voice-panel" data-phase={phase}>
    {preview && (recording || phase === 'decoding') && <div className="voice-preview" role="status"
      ref={transcript} aria-label={tr('Live transcript')} dir="auto">{preview}</div>}
    <span role={phase === 'failed' ? 'alert' : 'status'}>
      {phase === 'offer' ? tr('Download Whisper from Hugging Face once (181 MiB). Audio stays on this device.')
        : phase === 'download' ? tr('Downloading Whisper · {0}%', progress)
        : phase === 'ready' ? tr('Whisper is ready. Click the microphone to dictate.')
        : recording && live ? tr('Live dictation · up to {0} s', seconds)
        : recording ? tr('Listening · up to {0} s', seconds)
        : phase === 'decoding' ? tr('Recognizing speech locally…')
        : phase === 'permission' ? tr('Waiting for microphone access…')
        : phase === 'failed' ? message : tr('Checking…')}
    </span>
    {['offer', 'ready', 'recording'].includes(phase) && <select value={language} aria-label={tr('Dictation language')}
      onChange={event => { show(''); choose(event.target.value); localStorage.setItem(preference, event.target.value) }}>
      {Object.entries(languages).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>}
    {phase === 'offer' && <button className="plain" type="button" onClick={() => void begin(true)}>{tr('Download Whisper')}</button>}
    {recording && <button className="plain" type="button" onClick={() => finish.current?.()}>{tr('Finish dictation')}</button>}
    {phase !== 'download' && <button className="icon" type="button" onClick={cancel} title={tr('Cancel')} aria-label={tr('Dismiss dictation')}><X /></button>}
  </div>
  return { locked, panel, button }
}
