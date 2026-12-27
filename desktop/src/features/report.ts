export type Totals = { requests: number, elapsed: number, timed: number, tokens: number, measured: number, helperCalls?: number, helperMeasured?: number }
export type Group = 'project' | 'profile' | 'chat' | 'model'
export type UsageRow = Record<Exclude<Group,'model'>, string> & {model?:string} & Totals

export function measuredTokens(row: Totals) {
  return row.measured + (row.helperMeasured ?? 0)
}
export function partialTokens(row: Totals) {
  return measuredTokens(row) < row.requests + (row.helperCalls ?? 0)
}

export function period(now: Date, days: number) {
  const midnight = (offset: number) => +new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  return { start: midnight(1 - days), end: midnight(1) }
}

const blank = (): Totals => ({ requests: 0, elapsed: 0, timed: 0, tokens: 0, measured: 0 })

function add(total: Totals, row: Totals) {
  total.requests += row.requests
  total.elapsed += row.elapsed
  total.tokens += row.tokens
  total.timed += row.timed
  total.measured += row.measured
  if (row.helperCalls) {
    total.helperCalls = (total.helperCalls ?? 0) + row.helperCalls
    total.helperMeasured = (total.helperMeasured ?? 0) + (row.helperMeasured ?? 0)
  }
}

export function aggregate(rows: UsageRow[], group: Group, project: string) {
  const total = blank()
  const items = new Map<string, Totals>()
  for (const row of rows) {
    if (project && row.project !== project) continue
    const id = group === 'model' ? row.model?.trim() ?? '' : row[group]
    const item = items.get(id) ?? blank()
    add(item, row)
    items.set(id, item)
    add(total, row)
  }
  const sorted = [...items].sort((a, b) => b[1].tokens - a[1].tokens || b[1].requests - a[1].requests)
  return { total, sorted }
}

export type DailyRow = UsageRow & { day: number }

// Inclusive start, exclusive end. Always advance by local calendar day.
export function midnights(start: number, end: number) {
  const days = []
  const cursor = new Date(start)
  while (+cursor < end) {
    days.push(+cursor)
    cursor.setDate(cursor.getDate() + 1)
    cursor.setHours(0, 0, 0, 0)
  }
  return [...days, end]
}

export function monthUsage(rows: DailyRow[], start: number, end: number, profile: string) {
  const total = blank()
  const dates = new Map<number, Totals>()
  for (const row of rows) {
    if (row.day < start || row.day >= end || (profile && row.profile !== profile)) continue
    const day = dates.get(row.day) ?? blank()
    add(day, row)
    dates.set(row.day, day)
    add(total, row)
  }
  const peak = Math.max(0, ...Array.from(dates.values(), day => day.tokens))
  return { dates, total, peak }
}
