import type { Status } from '../features/Usage'

export type QuotaUpdate = { at: number, windows: Status['windows'] }
type Listener = (profile: string, identity: string, update: QuotaUpdate) => void
const listeners = new Set<Listener>()

export function onQuota(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function publishQuota(profile: string, identity: string, update: QuotaUpdate) {
  for (const listener of listeners) listener(profile, identity, update)
}

// A turn can report just one window. Only a full inspection can renew
// availability, switch identities or remove an existing limit.
export function liveQuota(current: Status, identity: string, { at, windows }: QuotaUpdate): Status {
  if (!identity || current.identity !== identity || current.stale || current.inspectionFailed ||
      at < current.checkedAt || !windows.length) return current
  const merged = [...current.windows]
  for (const next of windows) {
    if (next.reset !== null && next.reset <= at) continue
    const index = merged.findIndex(w => w.label === next.label)
    const previous = merged[index]
    if (!previous) merged.push(next)
    else if (previous.reset === next.reset && next.left >= previous.left) continue
    else if (previous.reset && next.reset && next.reset < previous.reset && previous.left !== 100) continue
    else merged[index] = next
  }
  const exhausted = merged.some(w => w.left === 0)
  if (merged.length === current.windows.length && merged.every((w, i) => w === current.windows[i])) return current
  return { ...current, windows: merged, checkedAt: at, liveAt: at, ready: current.ready && !exhausted,
    reason: current.reason || (exhausted ? 'Лимит подписки исчерпан или расход остановлен.' : '') }
}
