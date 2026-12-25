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
        const key = name.slice(this.prefix.length)
        if (!parseKey(key)) continue
        const text = localStorage.getItem(name)
        if (text && text.length <= limit && !this.entries.has(key)) {
          this.entries.set(key, { text, files: [], restored: true })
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
    if (draft.saved?.length) return 'memory'
    if (draft.preparing || draft.files.length) return 'files'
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
        if (localStorage.getItem(this.prefix + key) === draft.text) continue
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
    for (const key of [...this.failed]) this.persist(key, this.entries.get(key)?.text ?? '')
    this.changed()
  }

  private persist(key: string, text: string) {
    const name = this.prefix + key
    try {
      if (text) {
        if (!parseKey(key) || text.length > limit) { this.failed.add(key); return }
        localStorage.setItem(name, text)
      } else localStorage.removeItem(name)
      this.failed.delete(key)
    } catch { this.failed.add(key) }
  }

  put(key: string, draft?: Draft) {
    const previous = this.entries.get(key)
    const error = this.error
    if (draft && (draft.text || draft.files.length || draft.preparing || draft.issue || draft.saved?.length || draft.fresh)) this.entries.set(key, draft)
    else this.entries.delete(key)
    if (this.enabled && (previous?.text !== draft?.text || this.failed.has(key))) this.persist(key, draft?.text ?? '')
    if (error !== this.error || !!previous !== this.entries.has(key) ||
      !!previous?.text !== !!draft?.text || previous?.files.length !== draft?.files.length || previous?.preparing !== draft?.preparing) this.changed()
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
