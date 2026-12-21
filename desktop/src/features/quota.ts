import { tr } from '../i18n'
import type { Status } from './Usage'
import { expired } from '../state/daily'

// At 0% used the CLI can report "now + one full period" on every read.
// Compare with the sample time, never the ticking clock. A later reading may
// show a running window even while usage still rounds to zero.
export function provisionalReset(w: Status['windows'][number], checkedAt: number) {
  if (w.left !== 100 || !w.durationMins || !w.reset || !checkedAt) return false
  const remaining = w.reset - checkedAt
  return remaining > 0 && remaining > w.durationMins * 60 - 60
}

// A deadline is a reason to poll, never evidence of renewed quota.
export function currentStatus(status: Status, now: number): Status {
  if (status.stale) {
    return { ...status, ready: false, windows: [], reason: tr("Quota data is out of date. Check with the CLI.") }
  }
  const time = Math.max(now, status.checkedAt || 0)
  if (!expired(status, time)) return status
  const windows = status.windows.filter(w => w.reset === null || w.reset > time)
  return { ...status, ready: false, windows, stale: !windows.length, reason: tr("Quota data is out of date. Check with the CLI.") }
}

export const known = (label: string) => /^(?:Неделя|Основной|Второй|[1-9]\d{0,8} (?:ч|мин))$/.test(label)

export function recovery(previous: Pick<Status, 'identity' | 'checkedAt' | 'windows'> | undefined, next: Status) {
  if (!previous || !next.identity || previous.identity !== next.identity ||
      !previous.checkedAt || next.stale || next.checkedAt < previous.checkedAt) return []
  return next.windows.flatMap(w => {
    if (!known(w.label) || !(w.left > 0 && w.left <= 100) ||
        (w.reset !== null && w.reset <= next.checkedAt)) return []
    const before = previous.windows.filter(old => old.label === w.label)
    if (before.length !== 1 || before[0]?.left !== 0 ||
        next.windows.filter(other => other.label === w.label).length !== 1) return []
    const deadline = before[0].reset
    return [w.label + (deadline !== null && deadline > next.checkedAt ? ' (досрочно)' : '')]
  })
}
