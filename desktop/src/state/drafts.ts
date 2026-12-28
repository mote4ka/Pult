import { MessageQueues } from './messageQueue'
import type { Draft } from './attachments'

// Project keys contain chat, profile and verified login. A native thread has
// only one possible profile, and uses a separate two-part key.
export const localDraftKey = (thread: string, identity?: string) =>
  JSON.stringify([thread, identity])

export function parseKey(key: string): string[] | undefined {
  try {
    const ids: unknown = JSON.parse(key)
    if (Array.isArray(ids) && (ids.length === 3 || (ids.length === 2 && ids[0]?.startsWith('local:'))) &&
      ids.every(v => typeof v === 'string' && v.length > 0) && JSON.stringify(ids) === key) return ids
  } catch { /* Ignore damaged keys. */ }
}

const limit = 32_000

// Keep the plain text format for the active editor. Only displaced texts need
// a second key. Never serialize files, one-time grants or preparation tokens.
function savedTexts(draft?: Draft) {
  const texts = draft?.saved?.map(d => d.text).filter(Boolean)
  return texts?.length ? JSON.stringify(texts) : null
}

// One synchronous write per edited text. There is no delayed save that can
// resurrect a sent draft or cross a sign-in change. Files stay in memory.
export class DraftBook {
  readonly queues: MessageQueues
  readonly entries = new Map<string, Draft>()
  private readonly prefix: string
  private readonly preference: string
  private readonly location: string
  private readonly failed = new Set<string>()
  private readonly changed: () => void
  enabled = false

  constructor(scope: string | undefined, changed: () => void) {
    this.changed = changed
    this.prefix = 'pult.draft.v1:' + scope + ':'
    this.preference = 'pult.saveDrafts:' + scope
    this.location = 'pult.lastThread:' + scope
    if (scope) this.load()
    this.queues = new MessageQueues(scope, this.failed.has('load') ? undefined : this.enabled, changed)
  }

  private load() {
    try {
      this.enabled = localStorage.getItem(this.preference) !== 'off'
      if (!this.enabled) return
      for (const name of this.keys()) {
        const key = name.slice(this.prefix.length).replace(/^saved:/, '')
        if (!parseKey(key) || this.entries.has(key)) continue
        const text = localStorage.getItem(this.prefix + key) ?? ''
        const stack = localStorage.getItem(this.prefix + 'saved:' + key)
        const draft: Draft = { text: text.length <= limit ? text : '', files: [], restored: true }
        if (stack) {
          try {
            const saved: unknown = JSON.parse(stack)
            if (Array.isArray(saved) && saved.every(s => typeof s === 'string' && s && s.length <= limit)) {
              if (!draft.text) draft.text = saved.shift() ?? ''
              if (saved.length) draft.saved = saved.map(text => ({ text, files: [] }))
            }
          } catch { /* A damaged alternate must not hide the main draft. */ }
        }
        if (draft.text) {
          this.entries.set(key, draft)
          // Promote a saved alternative after a send left the editor empty.
          if (!text) this.persist(key, draft.text)
        }
      }
    } catch { this.failed.add('load') }
  }

  rememberThread(id?: string, identity?: string) {
    try {
      if (this.enabled && id && identity) localStorage.setItem(this.location, JSON.stringify([id, identity]))
      else localStorage.removeItem(this.location)
    } catch { /* Navigation is optional when storage is unavailable. */ }
  }

  lastThread(identity: string) {
    if (!this.enabled || !identity) return
    try {
      const pair: unknown = JSON.parse(localStorage.getItem(this.location) ?? 'null')
      if (Array.isArray(pair) && pair.length === 2 && pair[1] === identity &&
        typeof pair[0] === 'string' && pair[0].length <= 64) return pair[0] as string
    } catch { /* Fall back to the last project. */ }
  }

  private keys() {
    const names: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(this.prefix)) names.push(key)
    }
    return names
  }

  get error() { return this.failed.size > 0 || this.queues.error }
  get loadingFailed() { return this.failed.has('load') || this.queues.loadingFailed }

  get drafts() {
    return Array.from(this.entries).filter(([, d]) => d.text || d.preparing || d.files.length || d.saved?.length)
  }

  get hasContent() { return this.drafts.length > 0 }

  status(key: string, draft: Draft): 'error' | 'files' | 'saved' | 'memory' {
    if (this.loadingFailed || this.failed.has(key) || this.failed.has('storage')) return 'error'
    if (draft.preparing || draft.files.length || draft.saved?.some(d => d.files.length)) return 'files'
    return this.enabled ? 'saved' : 'memory'
  }

  get unsaved() {
    return this.error || this.queues.unsaved || this.drafts.some(([key, draft]) => this.status(key, draft) !== 'saved')
  }

  // Read back at the point of installation. A second window or a cleared
  // WebView store can invalidate a previously successful write.
  canRestart() {
    if (this.unsaved || !this.queues.canRestart()) return false
    for (const [key, draft] of this.drafts) {
      try {
        if ((localStorage.getItem(this.prefix + key) ?? '') === draft.text &&
            localStorage.getItem(this.prefix + 'saved:' + key) === savedTexts(draft)) continue
      } catch { /* Treat inaccessible storage as unsaved. */ }
      this.failed.add(key)
    }
    if (this.error) this.changed()
    return !this.error
  }

  retry() {
    if (this.failed.has('load')) {
      this.failed.delete('load')
      this.load()
      if (!this.failed.has('load')) this.queues.retry(this.enabled)
      if (this.enabled && !this.loadingFailed) {
        for (const [key, draft] of this.entries) this.persist(key, draft.text)
      }
      this.changed()
      return
    }
    this.queues.retry(this.enabled)
    if (this.failed.has('storage')) {
      this.configure(this.enabled)
      return
    }
    for (const key of [...this.failed]) {
      this.persist(key, this.entries.get(key)?.text ?? '')
      if (this.failed.has(key)) break
    }
    this.changed()
  }

  private persist(key: string, text: string, updateStack = true) {
    const name = this.prefix + key
    try {
      if (!parseKey(key) || text.length > limit) { this.failed.add(key); return }
      const saved = updateStack && savedTexts(this.entries.get(key))
      const alternates = this.prefix + 'saved:' + key
      const prior = saved ? localStorage.getItem(alternates) : null
      if (saved) localStorage.setItem(alternates, saved)
      try {
        if (text) localStorage.setItem(name, text)
        else localStorage.removeItem(name)
      } catch (error) {
        if (saved && prior) localStorage.setItem(alternates, prior)
        else if (saved) localStorage.removeItem(alternates)
        throw error
      }
      if (updateStack && !saved) localStorage.removeItem(alternates)
      this.failed.delete(key)
    } catch { this.failed.add(key) }
  }

  put(key: string, draft?: Draft) {
    const previous = this.entries.get(key)
    const error = this.error
    if (draft && (draft.text || draft.files.length || draft.preparing || draft.issue || draft.saved?.length || draft.fresh)) this.entries.set(key, draft)
    else this.entries.delete(key)
    const changedStack = previous?.saved !== draft?.saved
    if (this.enabled && (changedStack || previous?.text !== draft?.text || this.failed.has(key))) this.persist(key, draft?.text ?? '', changedStack || this.failed.has(key))
    if (changedStack || error !== this.error || !!previous !== this.entries.has(key) ||
      !!previous?.text !== !!draft?.text || previous?.files.length !== draft?.files.length || previous?.preparing !== draft?.preparing) this.changed()
  }

  // Only an explicit recipient change moves the active composer. Keep alternate
  // drafts, session resets, queues and context approvals scoped to their login.
  move(from: string, to: string) {
    const source = this.entries.get(from)
    const target = this.entries.get(to)
    if (from === to || !source || !(source.text || source.files.length || source.preparing) || target?.preparing) return
    const saved = [...(target?.saved ?? [])]
    if (target && (target.text || target.files.length)) {
      saved.unshift({ text: target.text, files: target.files, fresh: target.fresh })
    }
    const { text, files, restored, preparing } = source
    this.put(to, { text, files, restored, preparing, saved })
    if (this.failed.has(to)) {
      // Keep the old disk copy until the recipient has a durable copy.
      const [previous, ...rest] = source.saved ?? []
      if (previous) this.entries.set(from, { ...previous, saved: rest })
      else this.entries.delete(from)
      this.failed.add(from)
      this.changed()
    } else this.discardActive(from)
  }

  discardActive(key: string) {
    const [previous, ...rest] = this.entries.get(key)?.saved ?? []
    this.put(key, previous ? { ...previous, saved: rest } : undefined)
  }

  // A file read may finish after several switches or after discarding its draft.
  finishFiles(token: string, result: Pick<Draft, 'files'> | Pick<Draft, 'issue'>) {
    for (const [key, draft] of this.entries) {
      if (draft.preparing !== token) continue
      this.put(key, { ...draft, preparing: undefined, ...result })
      return
    }
  }

  // Empty the editor immediately, retaining its on-disk copy during CLI startup.
  // A later acknowledgement must never erase the next message typed meanwhile.
  take(key: string) {
    const saved = this.entries.get(key)?.saved
    if (saved?.length) this.entries.set(key, { text: '', files: [], saved })
    else this.entries.delete(key)
    this.changed()
    return () => {
      if (!this.enabled || this.entries.get(key)?.text) return
      const error = this.error
      this.persist(key, '')
      if (error !== this.error) this.changed()
    }
  }

  retain(chats: Set<string>) {
    this.queues.retain(chats)
    for (const key of this.entries.keys()) {
      const ids = parseKey(key)
      if (ids?.length === 3 && !chats.has(ids[0]!)) this.put(key)
    }
  }

  private erase() {
    for (const name of this.keys()) localStorage.removeItem(name)
  }

  configure(enabled: boolean) {
    try {
      localStorage.setItem(this.preference, enabled ? 'on' : 'off')
      this.enabled = enabled
      this.queues.persist(enabled)
      for (const key of this.failed) {
        if (key !== 'storage' && key !== 'load' && !this.entries.has(key)) this.persist(key, '')
      }
      this.failed.delete('storage')
      if (enabled) {
        for (const [key, draft] of this.entries) this.persist(key, draft.text)
      } else {
        this.rememberThread()
        this.erase()
        this.failed.clear()
      }
    } catch { this.failed.add('storage') }
    this.changed()
  }

  clear() {
    try {
      this.erase()
      this.failed.clear()
      this.entries.clear()
      this.queues.clear()
    } catch { this.failed.add('storage') }
    this.changed()
  }
}
