import type { Upload } from './attachments'

export type Dependency = [chat: string, operation: string]
export type QueuedMessage = { id: string, text: string, files: Upload[], restoredWithoutHelper?: boolean, helper?: import('./helpers').Helper, subagents?: boolean, after?: Dependency[] }
export type Recipient = { chat: string, project: string, profile: string, identity: string }
type Pause = 'helper' | 'dependency' | 'manual' | 'interrupted' | 'unavailable' | 'recipient' | 'restored'
export type ChatQueue = Recipient & {
  items: QueuedMessage[]
  waitingFor: string | null
  paused?: Pause
  sending?: string
}

export function sameRecipient(a: Recipient, b: Recipient) {
  return a.chat === b.chat && a.project === b.project && a.profile === b.profile && a.identity === b.identity
}

// Queue metadata never carries an approval, session cursor or reusable permission.
// Only complete text-only messages are eligible for local draft storage.
export class MessageQueues {
  readonly chats = new Map<string, ChatQueue>()
  private readonly key: string
  private enabled = false
  loadingFailed = false
  error = false

  constructor(scope: string | undefined, enabled: boolean | undefined, private changed: () => void) {
    this.key = 'pult.queue.v1:' + scope
    if (enabled === undefined) this.loadingFailed = this.error = true
    else this.load(enabled)
  }

  private load(enabled: boolean) {
    this.enabled = enabled
    this.loadingFailed = this.error = false
    if (!enabled) return
    try {
      const rows = JSON.parse(localStorage.getItem(this.key) ?? '[]')
      if (!Array.isArray(rows)) throw Error()
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue
        const { chat, project, profile, identity } = row
        if (![chat, project, profile, identity].every(v => typeof v === 'string' && v)
            || !Array.isArray(row.items)) continue
        const items: QueuedMessage[] = []
        for (const saved of row.items) {
          const text = typeof saved === 'string' ? saved : saved?.text
          const after = saved?.after
          if (typeof text !== 'string' || !text.trim() || text.length > 32000) continue
          if (after !== undefined && (!Array.isArray(after) || after.length > 16 ||
              !after.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(s => typeof s === 'string' && s)))) continue
          items.push({ id: crypto.randomUUID(), text, files: [], ...(saved?.hadHelper === true ? {restoredWithoutHelper:true} : {}), ...(saved?.subagents === true ? {subagents:true} : {}), ...(after?.length ? { after } : {}) })
        }
        // Never arm a queue based on data from disk, even after a clean exit.
        if (items.length) this.chats.set(chat, { chat, project, profile, identity, items, waitingFor: null, paused: 'restored' })
      }
    } catch { this.loadingFailed = this.error = true }
  }

  retry(enabled: boolean) {
    // An unread queue must be loaded before we can safely write anything.
    if (this.loadingFailed) {
      this.load(enabled)
      this.changed()
    } else if (this.error) this.persist(enabled)
  }

  clear() {
    this.chats.clear()
    this.loadingFailed = false
    this.persist()
  }

  get count() {
    let count = 0
    for (const q of this.chats.values()) count += q.items.length
    return count
  }

  get unsaved() {
    return this.error || [...this.chats.values()].some(q => !this.enabled || q.sending || q.items.some(i => i.files.length))
  }

  private serialized() {
    const rows = []
    for (const { chat, project, profile, identity, items } of this.chats.values()) {
      const texts = items.filter(i => !i.files.length).map(i => i.after?.length || i.subagents || i.helper || i.restoredWithoutHelper
        ? { text: i.text, after: i.after, subagents:i.subagents, hadHelper:i.helper || i.restoredWithoutHelper ? true : undefined }
        : i.text)
      if (texts.length) rows.push({ chat, project, profile, identity, items: texts })
    }
    return rows.length ? JSON.stringify(rows) : null
  }

  canRestart() {
    if (this.unsaved) return false
    if (!this.chats.size) return true
    try {
      if (localStorage.getItem(this.key) === this.serialized()) return true
    } catch { /* Treat unavailable storage as an unsaved queue. */ }
    this.error = true
    this.changed()
    return false
  }

  persist(enabled = this.enabled) {
    if (this.loadingFailed) return
    this.enabled = enabled
    try {
      const value = enabled && this.serialized()
      if (value) localStorage.setItem(this.key, value)
      else localStorage.removeItem(this.key)
      this.error = false
    } catch { this.error = true }
    this.changed()
  }

  retain(ids: Set<string>) {
    const before = this.chats.size
    for (const id of this.chats.keys()) if (!ids.has(id)) this.chats.delete(id)
    if (this.chats.size !== before) this.persist()
  }

  private put(q: ChatQueue) {
    if (q.items.length) this.chats.set(q.chat, q)
    else this.chats.delete(q.chat)
    this.persist()
  }

  add(route: Recipient, operation: string | null, text: string, files: Upload[], after: Dependency[] = [], subagents = false, helper?: import('./helpers').Helper) {
    const q = this.chats.get(route.chat)
    if (this.loadingFailed || (!text.trim() && !files.length) || text.length > 32000 || !route.identity || (!operation && !after.length)
        || after.length > 16 || after.some(([chat, op]) => chat === route.chat || !op)
        || (q && !sameRecipient(q, route))) return false
    const item = { id: crypto.randomUUID(), text, files, ...(helper ? {helper} : {}), ...(subagents ? {subagents} : {}), ...(after.length ? { after } : {}) }
    this.put(q ? { ...q, items: [...q.items, item] } : { ...route, waitingFor: operation, items: [item] })
    return true
  }

  pause(chat: string, paused: Pause = 'manual') {
    const q = this.chats.get(chat)
    if (q && !q.paused) this.put({ ...q, paused })
  }

  resume(q: ChatQueue, operation?: string) {
    if (this.chats.get(q.chat) === q && q.paused && !q.sending)
      this.put({ ...q, waitingFor: operation ?? null, paused: undefined })
  }

  edit(chat: string, id: string, text: string) {
    const q = this.chats.get(chat)
    const item = q?.items.find(i => i.id === id)
    if (q && item && id !== q.sending && (text.trim() || item.files.length) && text.length <= 32000)
      this.put({ ...q, items: q.items.map(i => i.id === id ? { ...i, text } : i) })
  }

  move(chat: string, id: string, target: string) {
    const q = this.chats.get(chat)
    if (!q || id === target || id === q.sending || target === q.sending) return
    const items = q.items.slice()
    const from = items.findIndex(i => i.id === id)
    const to = items.findIndex(i => i.id === target)
    if (from < 0 || to < 0) return
    items.splice(to, 0, items.splice(from, 1)[0]!)
    this.put({ ...q, items })
  }

  removeHelper(chat: string, id: string) {
    const q = this.chats.get(chat)
    if (!q || q.sending === id) return
    this.put({ ...q, paused: 'manual', items: q.items.map(i => i.id === id ? { ...i, helper:undefined } : i) })
  }

  unlink(chat: string, id: string) {
    const q = this.chats.get(chat)
    if (!q || q.sending === id) return
    this.put({ ...q, paused: 'manual', items: q.items.map(i => i.id === id ? { ...i, after: [] } : i) })
  }

  remove(chat: string, id: string) {
    const q = this.chats.get(chat)
    if (q && q.sending !== id) this.put({ ...q, items: q.items.filter(i => i.id !== id) })
  }

  // Claim synchronously before invoking the transport. A second render, a
  // stale history lookup or another pane cannot dispatch the same head.
  claim(q: ChatQueue, operation: string) {
    const item = q.items[0]
    if (!item || q.sending || q.paused || this.chats.get(q.chat) !== q) return false
    this.put({ ...q, sending: item.id, waitingFor: operation })
    return true
  }

  settle(chat: string, operation: string, delivered: boolean) {
    const q = this.chats.get(chat)
    if (!q?.sending || q.waitingFor !== operation) return
    this.put({ ...q, sending: undefined, paused: delivered ? q.paused : 'interrupted',
      items: delivered ? q.items.filter(i => i.id !== q.sending) : q.items })
  }
}
