import type { Status } from './Usage'

export function ageLabel(checked: number, now: number) {
  const minutes = Math.floor((now - checked) / 60)
  if (minutes < 0) return 'проверьте часы'
  if (minutes === 0) return 'только что'
  if (minutes < 60) return minutes + ' мин назад'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' ч назад'
  return Math.floor(minutes / 1440) + ' дн назад'
}

// A deadline alone never proves that the provider has granted more quota.
export function currentStatus(status: Status, now: number): Status {
  if (!status.windows.some(w => w.reset !== null && w.reset <= now)) return status
  return { ...status, ready: false, recovered: undefined, warnings: undefined,
    reason: [status.reason, 'Время сброса прошло. Обновите список для проверки.'].filter(Boolean).join(' ') }
}

export function recovery(previous: Pick<Status, 'identity' | 'checkedAt' | 'windows'> | undefined, next: Status) {
  if (!previous || !next.identity || previous.identity !== next.identity ||
      !previous.checkedAt || !(next.checkedAt > previous.checkedAt)) return []
  return next.windows.flatMap(w => {
    if (!['5 ч', 'Неделя'].includes(w.label) || !(w.left > 0 && w.left <= 100) ||
        (w.reset !== null && w.reset <= next.checkedAt)) return []
    const before = previous.windows.filter(old => old.label === w.label)
    if (before.length !== 1 || before[0]?.left !== 0 ||
        next.windows.filter(other => other.label === w.label).length !== 1) return []
    const deadline = before[0].reset
    return [w.label + (deadline !== null && deadline > next.checkedAt ? ' (досрочно)' : '')]
  })
}
