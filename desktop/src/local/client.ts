import type { ImportDecision } from './transfer'
import type { Selection } from './Memory'
import { Channel, invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { describe } from '../ipc/workspace'
import { same, type LocalModel } from './routing'

const ecoKey = 'pult.ollama.economy'
const listeners = new Set<() => void>()
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
function defaultEconomy() {
  try { return localStorage.getItem(ecoKey) !== 'off' } catch { return true }
}
let economy = defaultEconomy()
export function useEconomy() {
  return useSyncExternalStore(subscribe, () => economy)
}
export function toggleEconomy() {
  economy = !economy
  try { localStorage.setItem(ecoKey, economy ? 'on' : 'off') } catch { /* Session only. */ }
  listeners.forEach(fn => fn())
}

export type LocalTurn = { model: LocalModel, text: string, answer: string }
export type Message = { role: 'user' | 'assistant', content: string }

export function conversation(rows: LocalTurn[], model: LocalModel, text: string): Message[] {
  const messages: Message[] = [{ role: 'user', content: text }]
  let size = text.length
  for (const turn of rows.slice(-6).reverse()) {
    size += turn.text.length + turn.answer.length
    if (!same(model, turn.model) || size > 30000) break
    messages.unshift({ role: 'user', content: turn.text }, { role: 'assistant', content: turn.answer })
  }
  return messages
}

export async function generate(model: LocalModel, messages: Message[], signal: AbortSignal,
  onDelta: (delta: string) => void = () => {}, memory?: Selection, group?: { id: string, limit: number },
  options?: { personal?: boolean, draftPlan?: boolean, operation?: string, planRun?: [string, string] }) {
  const operation = options?.operation ?? 'local:' + crypto.randomUUID()
  const stream = new Channel<string>()
  let active = true
  stream.onmessage = delta => { if (active && !signal.aborted) onDelta(delta) }
  const stop = () => { void invoke('cancel_turn', { operation }).catch(() => {}) }
  signal.throwIfAborted()
  signal.addEventListener('abort', stop)
  try {
    const answer = await invoke<string>('ollama_chat', { operation, stream, model, messages, economy, memory, group, personal:options?.personal, draftPlan: options?.draftPlan, planRun: options?.planRun })
    signal.throwIfAborted()
    return answer
  } finally {
    active = false
    signal.removeEventListener('abort', stop)
  }
}

type Document = { version: number, body: string, active?: boolean }

// A remount can happen before the writer from the previous view has reached
// SQLite. Wait for that writer without sharing versions between mounted views.
const pendingWrites = new Map<string,Promise<void>>()

export function useDocument<T>(project: string, section: 'chat' | 'agents', decode: (body: string, active: boolean) => T) {
  const [data, set] = useState<T>()
  const [error, fail] = useState('')
  const [watching, watch] = useState(false)
  const [revision, reload] = useState(0)
  const version = useRef(0)
  const key = section + ':' + project
  const draft = useRef<{ timer: number, value: T } | null>(null)
  useEffect(() => {
    let current = true
    let timer: number | undefined
    let observing = watching
    let reading = false
    const read = async () => {
      if (reading || !current) return
      reading = true
      clearTimeout(timer)
      try {
        await pendingWrites.get(key)
        if (!current) return
        const doc = await invoke<Document>('local_document', { project, section, change: null })
        if (!current) return
        const active = section === 'agents' && doc.active === true
        const next = decode(doc.body, active)
        version.current = doc.version
        observing = active
        watch(active)
        set(next)
        fail('')
      } catch (e) {
        if (current) fail(describe(e))
      } finally {
        reading = false
        if (current && observing) timer = window.setTimeout(read, 2500)
      }
    }
    const wake = () => { if (observing && !document.hidden) void read() }
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    void read()
    return () => {
      current = false
      clearTimeout(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
      if (draft.current) {
        clearTimeout(draft.current.timer)
        void persist(draft.current.value).catch(() => {})
        draft.current = null
      }
    }
  }, [project, section, key, decode, revision])

  function persist(next: T, planRun?: string, incoming?:ImportDecision[]) {
    const result = (pendingWrites.get(key) ?? Promise.resolve()).then(async () => {
      const doc = await invoke<Document>('local_document', { project, section, change: [version.current, JSON.stringify(next)], planRun, ...(incoming?.length?{memoryImport:incoming}:{}) })
      version.current = doc.version
      fail('')
    })
    const settled = result.catch(e => fail(describe(e)))
    pendingWrites.set(key, settled)
    void settled.then(() => {
      if (pendingWrites.get(key) === settled) pendingWrites.delete(key)
    })
    return result
  }

  function save(next: T, planRun?: string) {
    set(next)
    if (draft.current) clearTimeout(draft.current.timer)
    draft.current = null
    return persist(next, planRun)
  }

  // For a project packet show the new plan only after SQLite has committed
  // both the checked document version and the reviewed memory entries.
  async function importProject(next:T,incoming:ImportDecision[]){
    if(section!=='agents' || watching || error)throw 'Обновите план перед импортом.'
    if(draft.current)await save(draft.current.value)
    await persist(next,undefined,incoming)
    set(next)
  }

  // Coalesce typing only. Queue checkpoints and explicit actions always save immediately.
  function stage(next: T) {
    set(next)
    if (draft.current) clearTimeout(draft.current.timer)
    draft.current = { value: next, timer: window.setTimeout(() => {
      draft.current = null
      void persist(next).catch(() => {})
    }, 350) }
  }
  async function runPlan(run: (token: string) => Promise<void>) {
    if (section !== 'agents' || watching || error) return
    let token: string | undefined
    try {
      // Flush the last field before reserving the project. Its pending write
      // still belongs to the editor, not the queue.
      if (draft.current) await save(draft.current.value)
      await pendingWrites.get(key)
      token = await invoke<string>('begin_plan', { project })
      if (!token) throw 'Не удалось начать выполнение плана.'
      await run(token)
    } catch (e) {
      fail(describe(e))
    } finally {
      if (token) await invoke('end_plan', { token }).catch(e => fail(describe(e)))
    }
  }
  function refresh() {
    if (!watching) set(undefined)
    fail('')
    reload(n => n + 1)
  }
  return { data, save, stage, error, watching, runPlan, refresh, importProject }
}
