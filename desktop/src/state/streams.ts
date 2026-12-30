import { subagentLimit } from './subagentLimit'
import { publishQuota, type QuotaUpdate } from './liveQuota'
import type { Prompt } from './agentPermissions'
import { useEffect } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { describe, history, workspace } from '../ipc/workspace'
import type { Upload, FilePreview } from './attachments'
import type { Conversation, Turn, Step, ToolAction } from '../ipc/workspace'
import { publish } from './workspace'

interface Request {
  personal?: boolean
  helper?: import('./helpers').Helper
  subagents?: boolean
  attachments?: Upload[]
  chat: string, project: string, revision: number, profile: string, identity: string, version: string
  generation: { model: string, effort: string | null, serviceTier?: string }
  text: string, context: string, fresh: boolean, approval: string | null
}

export type Progress = { kind:'quota', value:QuotaUpdate } | { kind:'checkpointFailed', value:boolean } | { kind:'stage', value:string } | { kind:'proxyPing', value:number | null } | { kind:'heartbeat', value:number } | { kind: 'running' } | { kind: 'permission', value: Prompt | null } | { kind: 'text' | 'step' | 'commentary' | 'preview', value: string } | { kind: 'action', value: ToolAction } | { kind: 'accepted' } | { kind: 'answer' } | { kind: 'tokens', value: number }
type Addition = { after: number, text: string, attachments?: FilePreview[], pending?: boolean }
export type Running = {
  stage?: string
  lastActivity?: number
  checkpointFailed?:boolean
  proxyPing?: number | null
  subagents?: ToolAction[]
  earlierImages?: ToolAction[]
  background?: boolean
  queued?: boolean
  model?: string | null
  permission?: Prompt | null
  started: number, preview?: string, accepted?: boolean, attachments?: FilePreview[], steps: Step[], tokens?: number,
  operation: string, text: string, answer: string, rows: Turn[], profile: string, identity: string,
  stepOffset?: number, additions?: Addition[], steering?: Promise<void>, ending?: boolean, steerError?: string
}
type Status = 'running' | 'unread' | 'failed'
interface Streams {
  jobs: Record<string, Running | undefined>
  completed?: Record<string, { operation: string, success: boolean, turn?: number | null }>
  status: Record<string, Status | undefined>
  errors: Record<string, string>
  views: Record<string, { rows: Turn[], invalidate?: string } | undefined>
}
export const useStreams = create<Streams>(() => ({ jobs: {}, status: {}, errors: {}, views: {} }))
const empty: Turn[] = []

// The same chat can appear in at most one pane. Keep its history only while
// visible. Background jobs keep their own rows independently of the layout.
export function useVisibleChat(id: string, files?: string | null, policy?: number) {
  useEffect(() => {
    useStreams.setState(s => ({
      views: { ...s.views, [id]: { rows: s.jobs[id]?.rows ?? [] } },
      status: { ...s.status, [id]: s.jobs[id] ? 'running' : undefined },
    }))
    return () => useStreams.setState(s => {
      const views = { ...s.views }
      delete views[id]
      return { views }
    })
  }, [id, files, policy])
}

export function useConversation(chat: Conversation, files?: string | null, policy?: number) {
  const id = chat.id
  useVisibleChat(id, files, policy)
  const job = useStreams(s => s.jobs[id])
  const error = useStreams(s => s.errors[id])
  const rows = useStreams(s => s.views[id]?.rows ?? empty)
  const invalidate = useStreams(s => s.views[id]?.invalidate)
  useEffect(() => {
    if (job || (!invalidate && rows.length === chat.turns)) return
    let cancelled = false
    void history(id).then(result => {
      if (!cancelled) useStreams.setState(s => s.views[id] && !s.jobs[id] && s.views[id]?.invalidate === invalidate
        ? { views: { ...s.views, [id]: { rows: result } } } : s)
    }).catch(e => {
      if (!cancelled) useStreams.setState(s => ({ errors: { ...s.errors, [id]: describe(e) } }))
    })
    return () => { cancelled = true }
  }, [id, chat.turns, !!job, rows.length, files, policy, invalidate])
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
    const instant = effect === 'none' || document.hidden || !state.views[id]
    const remaining = text.length - shown
    shown += instant ? remaining : Math.min(remaining, Math.max(3, Math.ceil(remaining / (done ? 3 : 5))))
    if (shown < text.length && /[\uD800-\uDBFF]/.test(text[shown - 1]!)) shown++
    useStreams.setState({ jobs: { ...state.jobs, [id]: { ...job, answer: text.slice(0, shown), preview: '', lastActivity: Date.now() } } })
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
  if (index < 0) return [...steps, action]
  const updated = steps.slice()
  updated[index] = action
  return updated
}

function previews(files?: Upload[]): FilePreview[] | undefined {
  return files?.map(file => file.kind === 'image'
    ? { name: file.name, thumbnail: file.thumbnail, data: file.data } : { name: file.name })
}

// Count discarded rows too, so trimming the live log never moves a follow-up
// past a newer tool call. Completing an earlier call does not add a row.
function stepUpdate(job: Running, value: Step) {
  const steps = typeof value === 'string'
    ? [...job.steps, value.slice(0, 4000)] : recordAction(job.steps, value)
  const first = steps[0]
  // Keep the IDs for both galleries when their original rows roll out.
  const picture = first && typeof first !== 'string' && first.status === 'done'
    && (first.kind === 'image' || first.kind === 'view') && first.image
  return {
    ...(steps.length > 100 && picture
      ? { earlierImages:[...(job.earlierImages ?? []), first] } : {}),
    steps: steps.slice(-100),
    stepOffset: (job.stepOffset ?? 0) + Math.max(0, steps.length - 100),
    ...(typeof value === 'string' ? { preview: '' } : {}),
  }
}

export function canSteer(job: Running, profile: string | undefined, identity: string | undefined) {
  return job.accepted && !job.permission && !job.ending && !job.steering && job.profile === profile && job.identity === identity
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
  // Anchor at submission, even if Codex starts the next step before acknowledging.
  const previous = current.additions ?? []
  const visible = (current.stepOffset ?? 0) + current.steps.length + (current.preview ? 1 : 0)
  const after = Math.max(visible, previous.at(-1)?.after ?? 0)
  const message = { after, text, attachments: previews(files) }
  function received(steerError = '') {
    confirmed()
    patch({ additions: [...previous, message], steerError })
  }
  const steering = invoke('steer_turn', { message: {
    chat: id, operation: job.operation, profile: job.profile, identity: job.identity, text,
    ...(!id.startsWith('local:') ? { afterStep: after } : {}),
    ...(files.length ? { attachments: files } : {}),
  } }).then(() => received(), e => {
    if (e === 'Codex received the follow-up, but Pult could not save it.') received(describe(e))
    else patch({ additions: current.additions, steerError: describe(e) })
  }).finally(() => patch({ steering: undefined }))
  patch({ steering, steerError: '', additions: [...previous, { ...message, pending: true }] })
}

function progress(id: string, operation: string, event: Exclude<Progress, { kind:'answer' }>) {
  if (event.kind === 'text') return
  if (event.kind === 'quota') {
    const job = useStreams.getState().jobs[id]
    if (job?.operation === operation) publishQuota(job.profile, job.identity, event.value)
    return
  }
  useStreams.setState(state => {
    const job = state.jobs[id]
    if (job?.operation !== operation) return state
    const update = event.kind === 'stage' ? { stage:event.value }
      : event.kind === 'checkpointFailed' ? { checkpointFailed:event.value }
      : event.kind === 'proxyPing' ? { proxyPing:event.value }
      : event.kind === 'heartbeat' ? { lastActivity:event.value }
      : event.kind === 'running' ? { queued: false }
      : event.kind === 'accepted' ? { accepted: true, queued: false }
      : event.kind === 'permission' ? { permission: event.value }
      : event.kind === 'tokens' ? { tokens: event.value }
      : event.kind === 'preview' ? { preview: ((job.preview ?? '') + event.value).slice(0, 4000) }
      : stepUpdate(job, event.value)
    const child = event.kind === 'action' && event.value.kind === 'subagent' ? event.value : undefined
    const subagents = child
      ? [...(job.subagents ?? []).filter(a => a.id !== child.id), child].sort((a,b) =>
        a.id.localeCompare(b.id,'en',{numeric:true})).slice(0,32)
      : job.subagents
    return { jobs: { ...state.jobs, [id]: { ...job, lastActivity:Date.now(), ...update, subagents } } }
  })
}

// A reconnected stream never goes through the new-message path. History is
// the source for the original question, the worker for live events.
const following = new Set<string>()
export async function followAgent(task: { operation: string, chat: string, profile: string, turn: number | null, started: number }) {
  const { operation, chat:id, profile } = task
  if (!task.turn || following.has(operation) || useStreams.getState().jobs[id]) return
  following.add(operation)
  let bound = false
  let finished = false
  try {
    const rows = await history(id)
    const last = rows.at(-1)
    if (!last || last.id !== task.turn || last.state !== 'stopped' || useStreams.getState().jobs[id]) return
    const stream = new Channel<Progress | {kind:'identity', value:string}>()
    stream.onmessage = event => {
      if (event.kind === 'identity') {
        if (bound || useStreams.getState().jobs[id]) return
        bound = true
        const job: Running = { operation, profile, identity:event.value, text:last.text, model:last.model,
          attachments:last.attachments, background:true, rows: rows.slice(0,-1), answer:'', steps:[], started:task.started }
        useStreams.setState(s => ({ jobs:{ ...s.jobs,[id]:job } }))
        return
      }
      if (!bound) return
      if (event.kind === 'text' || event.kind === 'answer') {
        useStreams.setState(s => {
          const job = s.jobs[id]
          if (job?.operation !== operation) return s
          const answer = event.kind === 'text' ? job.answer + event.value : ''
          return { jobs:{ ...s.jobs, [id]:{ ...job, answer, preview:'' } } }
        })
      } else progress(id,operation,event)
    }
    await invoke('attach_agent', { operation, stream })
    finished = true
  } catch {
    // A worker can finish while the pipe opens. The next poll reconciles it.
  } finally {
    if (bound) {
      await useStreams.getState().jobs[id]?.steering
      try { publish(await workspace()) } catch { finished = false }
      useStreams.setState(s => s.jobs[id]?.operation !== operation ? s : {
        jobs: { ...s.jobs, [id]:undefined },
        completed: { ...s.completed, [id]:{ operation, success:finished, turn:task.turn } },
        status: { ...s.status, [id]: s.views[id] ? undefined : 'unread' },
        views: s.views[id] ? { ...s.views, [id]: { rows: [], invalidate: operation } } : s.views,
      })
    }
    following.delete(operation)
  }
}

export async function transmit(request: Request, rows: Turn[], refresh: () => void, restore: () => void, localHead?: string, delivered?: () => void, background = false, operation: string = crypto.randomUUID(), night = false, pool?: import('../features/AccountPool').PoolTarget[],
  orchestrate?: ReturnType<typeof import('./team').orchestratedSend>) {
  const { chat: id, text, profile } = request
  if (useStreams.getState().jobs[id]) return
  background = background && localHead === undefined
  const attachments = previews(request.attachments)
  useStreams.setState(s => ({
    jobs: { ...s.jobs, [id]: { operation, rows, text, attachments, profile, model: request.generation.model,
      background, queued: background, identity: request.identity, started: Date.now(), steps: [], answer: '' } },
    status: { ...s.status, [id]: 'running' },
    errors: { ...s.errors, [id]: '' },
  }))
  const buffer = reveal(id, operation)
  function acknowledge() {
    delivered?.()
    delivered = undefined
  }
  let final: string | undefined
  let failure = ''
  let result = rows
  try {
    const stream = new Channel<Progress | string>()
    stream.onmessage = event => {
      if (typeof event === 'string') { buffer.add(event); return }
      if (event.kind === 'text') { buffer.add(event.value); return }
      if (event.kind === 'answer') { buffer.reset(); return }
      if (event.kind === 'accepted') acknowledge()
      progress(id, operation, event)
    }
    const args = { stream, request: { ...request, ...(request.subagents && { maxSubagents: subagentLimit() }), operation } }
    if (localHead !== undefined) final = await invoke<string>('send_codex_thread', { ...args, head: localHead })
    else if (orchestrate) await orchestrate(args)
    else if (background) await invoke('start_agent', { ...args, ...(night && { night:true, ...(pool?.length && {pool}) }), notify: localStorage.getItem('pult.agent.notices') === 'true' })
    else await invoke('send_message', args)
    acknowledge()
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
        acknowledge()
        result = await history(id)
      } else if (failure) restore()
    } catch (e) {
      if (failure && delivered) restore()
      failure ||= describe(e)
    }
  }
  await buffer.finish(result.length > rows.length ? result.at(-1)?.answer : final)
  useStreams.setState(s => {
    const visible = !!s.views[id]
    return {
      jobs: { ...s.jobs, [id]: undefined },
      completed: { ...s.completed, [id]: { operation, turn: result.at(-1)?.id, success: !failure && result.length > rows.length && result.at(-1)?.state === 'done' } },
      views: visible ? { ...s.views, [id]: { rows: result } } : s.views,
      errors: { ...s.errors, [id]: (result.length > rows.length ? '' : failure) || s.jobs[id]?.steerError || '' },
      status: { ...s.status, [id]: visible ? undefined : failure ? 'failed' : 'unread' },
    }
  })
  refresh()
}
