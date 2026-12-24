import type { Status } from './Usage'

// Keep at most two CLI processes in flight. A manual refresh supersedes a
// pending read, but waits for that process to exit before starting another.
export class ProfileChecks {
  private active = new Set<string>()
  private queued = new Set<string>()
  private tickets = new Map<string, symbol>()

  constructor(
    private inspect: (id: string) => Promise<Status>,
    private publish: (id: string, value: Status) => void,
    private pending?: (ids: Set<string>) => void,
  ) {}

  sync(ids: string[]) {
    for (const id of this.tickets.keys()) {
      if (!ids.includes(id)) {
        this.tickets.delete(id)
        this.queued.delete(id)
      }
    }
    for (const id of ids) {
      if (!this.tickets.has(id)) {
        this.tickets.set(id, Symbol())
        this.queued.add(id)
      }
    }
    this.pump()
  }

  update(id: string, value: Status) {
    if (!this.tickets.has(id)) return
    this.tickets.set(id, Symbol())
    this.queued.delete(id)
    this.publish(id, value)
    this.pump()
  }

  poll(id: string) {
    if (!this.queued.has(id) && !this.active.has(id)) this.refresh(id)
  }

  refresh(id?: string) {
    for (const key of id ? [id] : this.tickets.keys()) {
      if (!this.tickets.has(key)) continue
      this.tickets.set(key, Symbol())
      this.queued.add(key)
    }
    this.pump()
  }

  private pump() {
    for (const id of this.queued) {
      if (this.active.size >= 2) break
      if (this.active.has(id)) continue
      this.queued.delete(id)
      this.active.add(id)
      const ticket = this.tickets.get(id)
      void this.inspect(id).then(value => {
        if (ticket === this.tickets.get(id)) this.publish(id, value)
      }).finally(() => {
        this.active.delete(id)
        this.pump()
      })
    }
    // A queued refresh also invalidates the previous quota for automatic sends.
    this.pending?.(new Set([...this.active, ...this.queued]))
  }
}
