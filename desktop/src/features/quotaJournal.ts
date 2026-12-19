import { recovery } from './quota'
import type { Status } from './Usage'

const storageKey = 'pult.quota.v1'
export const levels = [20, 5] as const
type Level = typeof levels[number]
type Reading = Status['windows'][number] & { warned: Level[] }
type Entry = { checkedAt: number, message: string }
type RecordForProfile = {
  identity: string, checkedAt: number, windows: Reading[], history: Entry[]
}

const validTime = (n: number) => Number.isSafeInteger(n) && n > 0
const known = (label: string) => label === '5 ч' || label === 'Неделя'
const validLeft = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100
function validRecord(r: RecordForProfile) {
  return typeof r.identity === 'string' && r.identity && validTime(r.checkedAt)
    && Array.isArray(r.windows) && r.windows.every((w: Reading) => known(w.label)
      && validLeft(w.left) && (w.reset === null || validTime(w.reset))
      && Array.isArray(w.warned) && w.warned.every(n => levels.includes(n)))
    && Array.isArray(r.history) && r.history.length <= 20
    && r.history.every((e: Entry) => validTime(e.checkedAt) && typeof e.message === 'string')
}

// The native client supplies a digest of the login and workspace. Never persist
// the full Status (email, login command, chat cursors) or derive ready from disk.
export class QuotaJournal {
  private records = new Map<string, RecordForProfile>()
  enabled = new Set<Level>(levels)
  persistent = true

  constructor() {
    try {
      const raw = localStorage.getItem(storageKey)
      if (!raw) return
      const { enabled, records } = JSON.parse(raw)
      const restored = new Map<string, RecordForProfile>(records)
      if ([...restored.values()].every(validRecord) && Array.isArray(enabled)) {
        this.records = restored
        this.enabled = new Set(levels.filter(n => enabled.includes(n)))
      }
    } catch { this.persistent = false }
  }

  private save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        enabled: [...this.enabled], records: [...this.records],
      }))
      this.persistent = true
    } catch { this.persistent = false }
  }

  toggle(level: Level) {
    if (this.enabled.has(level)) this.enabled.delete(level)
    else this.enabled.add(level)
    this.save()
  }

  retain(ids: string[]) {
    let changed = false
    for (const id of this.records.keys()) {
      if (!ids.includes(id)) {
        this.records.delete(id)
        changed = true
      }
    }
    if (changed) this.save()
  }

  history(id: string, identity: string) {
    const record = this.records.get(id)
    return record?.identity === identity ? record.history : []
  }

  clearHistory() {
    for (const record of this.records.values()) record.history = []
    this.save()
  }

  observe(id: string, status: Status): Status {
    const { identity, checkedAt } = status
    if (!identity || !validTime(checkedAt)) return status
    const saved = this.records.get(id)
    const previous = saved?.identity === identity ? saved : undefined
    if (previous && checkedAt <= previous.checkedAt) return status
    const readings = status.windows.filter(w => known(w.label) && validLeft(w.left)
      && (w.reset === null || (validTime(w.reset) && w.reset > checkedAt))
      && status.windows.filter(other => other.label === w.label).length === 1)
    if (!readings.length) {
      if (saved && !previous) { this.records.delete(id); this.save() }
      return status
    }
    const recovered = recovery(previous, { ...status, windows: readings })
    const warnings: string[] = []
    const windows = readings.map(({ label, left, reset }) => {
      const old = previous?.windows.find(w => w.label === label)
      // A moved deadline alone can be a correction. With no deadline, re-arm
      // only once the remaining quota has actually risen above the low zone.
      const expired = old?.reset != null && old.reset <= checkedAt
      const renewed = old && old.left === 0 && left > 0
      const newPeriod = !old || expired || renewed || (old.reset === null && left > 20)
      const warned: Level[] = newPeriod ? [] : [...old.warned]
      const crossed = levels.filter(n => left <= n && this.enabled.has(n) && !warned.includes(n))
      if (crossed.length) {
        warned.push(...crossed)
        const percent = left > 0 && left < 1 ? '<1' : Math.floor(left)
        warnings.push(label + ' · осталось ' + percent + '%')
      }
      return { label, left, reset: reset ?? (expired || renewed ? null : old?.reset ?? null), warned }
    })
    // A partial response must not erase the other window's warning flags.
    for (const old of previous?.windows ?? []) {
      if (!windows.some(w => w.label === old.label)) windows.push(old)
    }
    const history = previous?.history ?? []
    const message = [
      ...(recovered.length ? ['Лимит восстановлен · ' + recovered.join(' · ')] : []),
      ...warnings,
    ].join(' / ')
    if (message) history.unshift({ checkedAt, message })
    this.records.set(id, { identity, checkedAt, windows, history: history.slice(0, 20) })
    this.save()
    return { ...status, warnings, recovered }
  }
}
