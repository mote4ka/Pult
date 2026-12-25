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
  onDelta: (delta: string) => void = () => {}, memory?: Selection, group?: { id: string, limit: number }) {
  const operation = 'local:' + crypto.randomUUID()
  const stream = new Channel<string>()
  let active = true
  stream.onmessage = delta => { if (active && !signal.aborted) onDelta(delta) }
  const stop = () => { void invoke('cancel_turn', { operation }).catch(() => {}) }
  signal.throwIfAborted()
  signal.addEventListener('abort', stop)
  try {
    const answer = await invoke<string>('ollama_chat', { operation, stream, model, messages, economy, memory, group })
    signal.throwIfAborted()
    return answer
  } finally {
    active = false
    signal.removeEventListener('abort', stop)
  }
}

type Document = { version: number, body: string }

// Each instance is keyed by project. Serialize writes and reject stale windows in SQLite.
export function useDocument<T>(project: string, section: 'chat' | 'agents', decode: (body: string) => T) {
  const [data, set] = useState<T>()
  const [error, fail] = useState('')
  const version = useRef(0)
  const writes = useRef(Promise.resolve())
  const draft = useRef<{ timer: number, value: T } | null>(null)
  useEffect(() => {
    let current = true
    void invoke<Document>('local_document', { project, section, change: null }).then(doc => {
      if (!current) return
      version.current = doc.version
      set(decode(doc.body))
    }).catch(e => { if (current) fail(describe(e)) })
    return () => {
      current = false
      if (draft.current) {
        clearTimeout(draft.current.timer)
        void persist(draft.current.value).catch(() => {})
        draft.current = null
      }
    }
  }, [project, section, decode])

  function persist(next: T) {
    const result = writes.current.then(async () => {
      const doc = await invoke<Document>('local_document', { project, section, change: [version.current, JSON.stringify(next)] })
      version.current = doc.version
      fail('')
    })
    writes.current = result.catch(e => fail(describe(e)))
    return result
  }

  function save(next: T) {
    set(next)
    if (draft.current) clearTimeout(draft.current.timer)
    draft.current = null
    return persist(next)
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
  return { data, save, stage, error }
}
