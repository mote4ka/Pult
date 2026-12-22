import type { Accounts, Status } from './Usage'
import type { QuotaJournal, QuotaSample } from './quotaJournal'

export type Forecast = {
  label: string
  rate: number // percentage points per hour
  reset: number
  depletedAt: number
}
export type Forecasts = Record<string, Forecast[] | undefined>

// Only extrapolate the latest continuous decline in one confirmed window.
// A changed reset, recovery or a long sleep starts a new observation period.
export function forecast(samples: readonly QuotaSample[], sample: QuotaSample): Forecast | undefined {
  const { checkedAt, label, left, reset } = sample
  if (!reset || reset <= checkedAt || !(left > 0 && left < 100)) return
  let first = sample
  let count = 1
  let drops = 0
  for (let i = samples.length - 1; i >= 0; i--) {
    const point = samples[i]!
    if (point.label !== label || point.checkedAt >= checkedAt) continue
    if (point.reset !== reset || point.left < first.left || first.checkedAt - point.checkedAt > 1800 ||
        checkedAt - point.checkedAt > 7200) break
    if (point.left > first.left) drops++
    first = point
    count++
  }
  const elapsed = checkedAt - first.checkedAt
  if (count < 3 || drops < 2 || elapsed < 900) return
  const rate = (first.left - left) * 3600 / elapsed
  return { label, rate, reset, depletedAt: checkedAt + Math.ceil(left * 3600 / rate) }
}

export function imminent(f: Forecast, now: number) {
  return f.depletedAt < f.reset && f.depletedAt > now && f.depletedAt - now <= 3600
}

export function estimates(journal: QuotaJournal, accounts: Accounts, now: number): Forecasts {
  const result: Forecasts = {}
  for (const [id, status] of Object.entries(accounts)) {
    if (!status || !fresh(status, now)) continue
    const history = journal.samples(id, status.identity)
    result[id] = status.windows.flatMap(w => {
      if (status.windows.filter(other => other.label === w.label).length !== 1) return []
      const estimate = forecast(history, { ...w, checkedAt: status.checkedAt })
      return estimate && estimate.depletedAt > now ? [estimate] : []
    })
  }
  return result
}

export function fresh(status: Status, now: number) {
  return !!status.identity && !status.stale && !status.login && !status.missingCli && status.ready &&
    status.checkedAt > 0 && status.checkedAt >= now - 960 && status.checkedAt <= now + 30
}
