import { useEffect } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { describe, history, workspace } from '../ipc/workspace'
import type { Upload, FilePreview } from './attachments'
import type { Conversation, Turn, Step, ToolAction } from '../ipc/workspace'
import { publish } from './workspace'

interface Request {
  attachments?: Upload[]
  chat: string, project: string, revision: number, profile: string, identity: string, version: string
  generation: { model: string, effort: string | null }
  text: string, context: string, fresh: boolean, approval: string | null
}

type Progress = { kind: 'text' | 'step' | 'commentary' | 'preview', value: string } | { kind: 'action', value: ToolAction } | { kind: 'accepted' } | { kind: 'answer' } | { kind: 'tokens', value: number }
type Addition = { text: string, attachments?: FilePreview[] }
export type Running = {
  started: number, preview?: string, accepted?: boolean, attachments?: FilePreview[], steps: Step[], tokens?: number,
  operation: string, text: string, answer: string, rows: Turn[], profile: string, identity: string,
  additions?: Addition[], steering?: Promise<void>, ending?: boolean, steerError?: string
}
type Status = 'running' | 'unread' | 'failed'
interface Streams {
  jobs: Record<string, Running | undefined>
  status: Record<string, Status | undefined>
  errors: Record<string, string>
  view?: { id: string, rows: Turn[] } | undefined
}
export const useStreams = create<Streams>(() => ({ jobs: {}, status: {}, errors: {} }))
const empty: Turn[] = []

// Only the visible conversation and in-flight requests retain a copy of the history.
export function useConversation(chat: Conversation, files?: string | null) {
  const id = chat.id
  const job = useStreams(s => s.jobs[id])
  const error = useStreams(s => s.errors[id])
  const rows = useStreams(s => s.view?.id === id ? s.view.rows : empty)
  useEffect(() => {
    useStreams.setState(s => ({
      view: { id, rows: s.jobs[id]?.rows ?? [] },
      status: { ...s.status, [id]: s.jobs[id] ? 'running' : undefined },
    }))
    return () => useStreams.setState({ view: undefined })
  }, [id, files])
  useEffect(() => {
    if (job || rows.length === chat.turns) return
    let cancelled = false
    void history(id).then(result => {
      if (!cancelled) useStreams.setState({ view: { id, rows: result } })
    }).catch(e => {
      if (!cancelled) useStreams.setState(s => ({ errors: { ...s.errors, [id]: describe(e) } }))
    })
    return () => { cancelled = true }
  }, [id, chat.turns, !!job, rows.length])
  return { job, rows: job?.rows ?? rows, error }
}

// Coalesce CLI bursts. Keep the delay bounded even when a whole answer arrives at once.
function reveal(id: string, operation: string) {
  let text = ''
  let shown = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let done: (() => void) | undefined
  function tick() {
    timer = undefined
    const state = useStreams.getState()
    const job = state.jobs[id]
    if (job?.operation !== operation) { done?.(); return }
    const effect = document.documentElement.dataset.effect
    const instant = effect === 'none' || document.hidden || state.view?.id !== id
    const remaining = text.length - shown
    shown += instant ? remaining : Math.min(remaining, Math.max(3, Math.ceil(remaining / (done ? 3 : 5))))
    if (shown < text.length && /[\uD800-\uDBFF]/.test(text[shown - 1]!)) shown++
    useStreams.setState({ jobs: { ...state.jobs, [id]: { ...job, answer: text.slice(0, shown), preview: '' } } })
    if (shown < text.length) timer = setTimeout(tick, text.length > 4096 ? 65 : 28)
    else done?.()
  }
  return {
    reset() {
      clearTimeout(timer)
      timer = undefined
      text = ''
      shown = 0
      tick()
    },
    add(chunk: string) {
      text += chunk
      if (!timer) timer = setTimeout(tick, text.length > 4096 ? 65 : 16)
    },
    finish: (final?: string) => new Promise<void>(resolve => {
      // Some providers deliver just a completed message, without any deltas.
      if (final && !text) {
        text = final
        timer = setTimeout(tick, 0)
      }
      if (!timer) resolve()
      else {
        const deadline = setTimeout(() => {
          clearTimeout(timer)
          shown = text.length
          tick()
        }, 220)
        done = () => { clearTimeout(deadline); resolve() }
      }
    }),
  }
}

export function recordAction(steps: Step[], action: ToolAction) {
  const index = steps.findIndex(step => typeof step !== 'string' && step.id === action.id)
  if (index < 0) return [...steps, action].slice(-100)
  const updated = steps.slice()
  updated[index] = action
  return updated
}

function previews(files?: Upload[]): FilePreview[] | undefined {
  return files?.map(file => file.kind === 'image'
    ? { name: file.name, thumbnail: file.thumbnail, data: file.data } : { name: file.name })
}

export function canSteer(job: Running, profile: string | undefined, identity: string | undefined) {
  return job.accepted && !job.ending && !job.steering && job.profile === profile && job.identity === identity
}

// Never convert a late follow-up into a fresh turn. The draft stays intact
// until the CLI acknowledges the specific active turn.
export function steer(id: string, job: Running, text: string, files: Upload[], confirmed: () => void) {
  const current = useStreams.getState().jobs[id]
  if (!current || current.operation !== job.operation || !canSteer(current, job.profile, job.identity)) return
  function patch(update: Partial<Running>) {
    useStreams.setState(s => {
      const active = s.jobs[id]
      if (active?.operation !== job.operation) return s
      return { jobs: { ...s.jobs, [id]: { ...active, ...update } } }
    })
  }
  const steering = invoke('steer_turn', { message: {
    chat: id, operation: job.operation, profile: job.profile, identity: job.identity, text,
    ...(files.length ? { attachments: files } : {}),
  } }).then(() => {
    confirmed()
    patch({ additions: [...(current.additions ?? []), { text, attachments: previews(files) }] })
  }, e => {
    if (e === 'Codex received the follow-up, but Pult could not save it.') confirmed()
    patch({ steerError: describe(e) })
  }).finally(() => patch({ steering: undefined }))
  patch({ steering, steerError: '' })
}

export async function transmit(request: Request, rows: Turn[], refresh: () => void, restore: () => void, localHead?: string) {
  const { chat: id, text, profile } = request
  if (useStreams.getState().jobs[id]) return
  const operation = crypto.randomUUID()
  const attachments = previews(request.attachments)
  useStreams.setState(s => ({
    jobs: { ...s.jobs, [id]: { operation, rows, text, attachments, profile, identity: request.identity, started: Date.now(), steps: [], answer: '' } },
    status: { ...s.status, [id]: 'running' },
    errors: { ...s.errors, [id]: '' },
  }))
  const buffer = reveal(id, operation)
  let final: string | undefined
  let failure = ''
  let result = rows
  try {
    const stream = new Channel<Progress | string>()
    stream.onmessage = event => {
      if (typeof event === 'string') { buffer.add(event); return }
      if (event.kind === 'text') { buffer.add(event.value); return }
      if (event.kind === 'answer') { buffer.reset(); return }
      useStreams.setState(state => {
        const job = state.jobs[id]
        if (job?.operation !== operation) return state
        const update = event.kind === 'accepted' ? { accepted: true }
          : event.kind === 'action' ? { steps: recordAction(job.steps, event.value) }
          : event.kind === 'tokens' ? { tokens: event.value }
          : event.kind === 'preview' ? { preview: ((job.preview ?? '') + event.value).slice(0, 4000) }
          : { preview: '', steps: [...job.steps, event.value.slice(0, 4000)].slice(-100) }
        return { jobs: { ...state.jobs, [id]: { ...job, ...update } } }
      })
    }
    const args = { stream, request: { ...request, operation } }
    if (localHead !== undefined) final = await invoke<string>('send_codex_thread', { ...args, head: localHead })
    else await invoke('send_message', args)
  } catch (e) {
    failure = describe(e)
  }
  // IPC completion and the last steering acknowledgement can arrive in either order.
  useStreams.setState(s => {
    const job = s.jobs[id]
    if (job?.operation !== operation) return s
    return { jobs: { ...s.jobs, [id]: { ...job, ending: true } } }
  })
  await useStreams.getState().jobs[id]?.steering
  if (localHead !== undefined) {
    if (failure && !useStreams.getState().jobs[id]?.accepted) restore()
  } else {
    try {
      const snapshot = await workspace()
      publish(snapshot)
      if (snapshot.chats.find(c => c.id === id)?.turns !== rows.length) {
        result = await history(id)
      } else if (failure) restore()
    } catch (e) {
      failure ||= describe(e)
    }
  }
  await buffer.finish(result.length > rows.length ? result.at(-1)?.answer : final)
  useStreams.setState(s => {
    const visible = s.view?.id === id
    return {
      jobs: { ...s.jobs, [id]: undefined },
      view: visible ? { id, rows: result } : s.view,
      errors: { ...s.errors, [id]: (result.length > rows.length ? '' : failure) || s.jobs[id]?.steerError || '' },
      status: { ...s.status, [id]: visible ? undefined : failure ? 'failed' : 'unread' },
    }
  })
  refresh()
}
