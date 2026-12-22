import { forecast, imminent } from './forecast'
import { known, recovery } from './quota'
import type { Status } from './Usage'

const storageKey = 'pult.quota.v1'
const levels = [20, 5, 0] as const
export const week = 7 * 86400
// At the regular 15-minute cadence a week with both windows takes 1,344 samples.
const maxSamples = 1536
export type QuotaSample = { checkedAt: number, label: string, left: number, reset: number | null }
type AlertOptions = { forecast?: boolean, warning: boolean, critical: boolean, exhausted?: boolean, recovery: boolean }
type Level = typeof levels[number]
type Reading = Status['windows'][number] & { warned: Level[], forecastSent?: boolean }
type Entry = { checkedAt: number, message: string }
type RecordForProfile = {
  identity: string, checkedAt: number, windows: Reading[], history: Entry[], samples?: QuotaSample[]
}

const validTime = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8_640_000_000_000
const validLeft = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100
function validSamples(samples: QuotaSample[]) {
  return Array.isArray(samples) && samples.length <= maxSamples &&
    samples.every((s, i) => s && validTime(s.checkedAt) && (!i || s.checkedAt >= samples[i - 1]!.checkedAt)
      && typeof s.label === 'string' && known(s.label) && validLeft(s.left)
      && (s.reset === null || (validTime(s.reset) && s.reset > s.checkedAt)))
}
function validRecord(r: RecordForProfile) {
  return typeof r.identity === 'string' && r.identity && validTime(r.checkedAt)
    && Array.isArray(r.windows) && r.windows.every((w: Reading) => known(w.label)
      && validLeft(w.left) && (w.reset === null || validTime(w.reset))
      && Array.isArray(w.warned) && w.warned.every(n => levels.includes(n)))
    && (r.samples === undefined || validSamples(r.samples))
    && Array.isArray(r.history) && r.history.length <= 20
    && r.history.every((e: Entry) => validTime(e.checkedAt) && typeof e.message === 'string')
}

// The native client supplies a digest of the login and workspace. Never persist
// the full Status (email, login command, chat cursors) or derive ready from disk.
export class QuotaJournal {
  private records = new Map<string, RecordForProfile>()
  persistent = true
  private revision = 0
  private listeners = new Set<() => void>()
  snapshot = () => this.revision
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  constructor() {
    try {
      const raw = localStorage.getItem(storageKey)
      if (!raw) return
      const { records } = JSON.parse(raw)
      const restored = new Map<string, RecordForProfile>(records)
      if ([...restored.values()].every(validRecord)) {
        this.records = restored
      }
    } catch { this.persistent = false }
  }

  private save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        records: [...this.records],
      }))
      this.persistent = true
    } catch { this.persistent = false }
    this.revision++
    for (const fn of this.listeners) fn()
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

  samples(id: string, identity: string): readonly QuotaSample[] {
    const record = this.records.get(id)
    return record?.identity === identity ? record.samples ?? [] : []
  }

  clearHistory() {
    for (const record of this.records.values()) {
      record.history = []
      record.samples = []
    }
    this.save()
  }

  observe(id: string, status: Status, options: AlertOptions = { warning: true, critical: true, recovery: true }) {
    const events: QuotaEvent[] = []
    const { identity, checkedAt } = status
    if (!identity || status.stale || !validTime(checkedAt)) return events
    const saved = this.records.get(id)
    const previous = saved?.identity === identity ? saved : undefined
    if (previous && checkedAt < previous.checkedAt) return events
    const readings = status.windows.filter(w => known(w.label) && validLeft(w.left)
      && (w.reset === null || (validTime(w.reset) && w.reset > checkedAt))
      && status.windows.filter(other => other.label === w.label).length === 1)
    if (!readings.length) {
      if (saved && !previous) { this.records.delete(id); this.save() }
      return events
    }
    // Import 0.7.0 thresholds so an update does not repeat an active warning.
    const markers = !saved ? legacyMarkers(id, identity, readings) : []
    const prior = previous ?? { identity, checkedAt, windows: markers }
    const recovered = recovery(prior, { ...status, windows: readings })
    if (options.recovery && recovered.length) {
      events.push({ kind: 'recovery', text: 'Лимит восстановлен · ' + recovered.join(' · ') })
    }
    const windows: Reading[] = readings.map(({ label, left, reset }) => {
      const old = prior.windows.find(w => w.label === label)
      // A moved deadline alone can be a correction. With no deadline, re-arm
      // only once the remaining quota has actually risen above the low zone.
      const expired = old?.reset != null && old.reset <= checkedAt
      const renewed = old && old.left === 0 && left > 0
      const newPeriod = !old || expired || renewed || ((reset === null || old.reset === null) && left > 20)
      const warned: Level[] = newPeriod ? [] : [...old.warned]
      const crossed = levels.filter(n => left <= n && !warned.includes(n))
      if (crossed.length) {
        warned.push(...crossed)
        const kind = crossed.includes(0) && options.exhausted !== false ? 'exhausted'
          : crossed.includes(5) && options.critical ? 'critical'
          : crossed.includes(20) && options.warning ? 'warning' : undefined
        const percent = left > 0 && left < 1 ? '<1' : Math.floor(left)
        if (kind === 'exhausted') events.push({ kind, text: label + ' · лимит исчерпан' })
        else if (kind) events.push({ kind, text: label + ' · осталось ' + percent + '%' })
      }
      let forecastSent = !newPeriod && old?.forecastSent === true
      if (options.forecast && !forecastSent && previous?.checkedAt !== checkedAt && !crossed.length) {
        const estimate = forecast(previous?.samples ?? [], { label, left, reset, checkedAt })
        if (estimate && imminent(estimate, checkedAt)) {
          events.push({ kind: 'forecast', text: label + ' · возможное исчерпание в течение часа' })
          forecastSent = true
        }
      }
      return { label, left, reset: reset ?? (expired || renewed ? null : old?.reset ?? null), warned, forecastSent }
    })
    // A partial response must not erase the other window's warning flags.
    for (const old of previous?.windows ?? []) {
      if (!windows.some(w => w.label === old.label)) windows.push(old)
    }
    if (!events.length && previous?.checkedAt === checkedAt &&
        JSON.stringify(windows) === JSON.stringify(previous.windows)) return events
    const history = [
      ...events.map(e => ({ checkedAt, message: e.text })),
      ...(previous?.history ?? []),
    ].slice(0, 20)
    // Keep only actual observations. Missing windows retain their warning
    // markers above, but must never become invented points on the chart.
    const samples = (previous?.samples ?? []).filter(s => s.checkedAt >= checkedAt - week
      && (s.checkedAt !== checkedAt || !readings.some(w => w.label === s.label)))
    for (const { label, left, reset } of readings) samples.push({ checkedAt, label, left, reset })
    this.records.set(id, { identity, checkedAt, windows, history, samples: samples.slice(-maxSamples) })
    this.save()
    return events
  }
}

export type QuotaEvent = { kind: 'warning' | 'critical' | 'exhausted' | 'recovery' | 'forecast', text: string }

function legacyMarkers(id: string, identity: string, readings: Status['windows']): Reading[] {
  return readings.flatMap(({ label }) => {
    const key = JSON.stringify(['quota-notice', id, identity, label])
    try {
      const old = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (!old || ![0, 1, 2].includes(old.level) || typeof old.depleted !== 'boolean'
          || !(old.reset === null || validTime(old.reset))) return []
      localStorage.removeItem(key)
      return [{ label, left: old.depleted ? 0 : 100, reset: old.reset, warned: levels.slice(0, old.level) }]
    } catch { return [] }
  })
}
