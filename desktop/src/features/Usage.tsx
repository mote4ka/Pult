import { locale, quotaText, statusText, tr } from '../i18n'
import { age, clockChanged, localTime, maskAddress } from '../state/daily'
import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Profile } from '../ipc/workspace'
import type { QuotaJournal } from './quotaJournal'
import { currentStatus, provisionalReset } from './quota'
import { ProfileChecks } from './profileChecks'
import { describe } from '../ipc/workspace'

export interface Model {
  images?: boolean
  id: string
  label: string
  default: boolean
  efforts: string[]
  preferred: string | null
}
export interface Status {
  missingCli?: boolean
  models: Model[]
  identity: string
  plan: string
  version: string
  user: string
  space: string
  reason: string
  login: string | null
  ready: boolean
  windows: { label: string, left: number, reset: number | null, durationMins?: number | null }[]
  stale?: boolean
  checkedAt: number
}
export type Accounts = Record<string, Status | undefined>

async function inspect(profile: string): Promise<Status> {
  try {
    return await invoke<Status>('inspect_profile', { profile })
  } catch (e) {
    return {
      models: [], identity: '', user: '', space: '', plan: '', version: '', ready: false, windows: [],
      reason: describe(e), checkedAt: 0, login: null,
    }
  }
}

export function useAccounts(profiles: Profile[] | undefined, masked: boolean, pending?: string) {
  const [raw, setAccounts] = useState<Accounts>({})
  const [now, setNow] = useState(() => new Date())
  const latest = useRef(raw)
  useEffect(() => { latest.current = raw }, [raw])
  const [checks] = useState(() => new ProfileChecks(inspect, (id, value) => {
    setAccounts(prev => {
      const current = prev[id]
      if (current && !current.stale && value.checkedAt > 0 && current.checkedAt > value.checkedAt) {
        return { ...prev, [id]: { ...current, stale: true } }
      }
      return { ...prev, [id]: value }
    })
  }))
  const ids = JSON.stringify(profiles?.filter(p => p.enabled).map(p => p.id) ?? [])
  useEffect(() => {
    if (!isTauri()) return
    const enabled: string[] = JSON.parse(ids)
    setAccounts(prev => Object.fromEntries(enabled.map(id => [id, id === pending ? undefined : prev[id]])))
    // Returning from browser sign-in schedules only the profile that was paused.
    checks.sync(enabled.filter(id => id !== pending))
  }, [ids, pending, checks])
  useEffect(() => () => checks.sync([]), [checks])

  useEffect(() => {
    let previous = localTime()
    let lastPoll = +previous.date
    let lastResume = -Infinity
    function tick(event?: Event) {
      const current = localTime()
      const seconds = Math.floor(+current.date / 1000)
      const restored = event?.type === 'resume' || (event?.type === 'pageshow' && (event as PageTransitionEvent).persisted)
      const resume = clockChanged(previous, current) || (restored && +current.date - lastResume > 1000)
      if (resume) lastResume = +current.date
      setNow(current.date)
      if (resume || +current.date - lastPoll >= 15 * 60_000) {
        lastPoll = +current.date
        if (resume) setAccounts(prev => Object.fromEntries(Object.entries(prev).map(([id, a]) =>
          [id, a && { ...a, stale: true }])))
        checks.refresh()
      } else {
        for (const [id, a] of Object.entries(latest.current)) {
          if (a?.windows.some(w => w.reset !== null && w.reset > +previous.date / 1000 && w.reset <= seconds)) {
            checks.refresh(id)
          }
        }
      }
      previous = current
    }
    const timer = setInterval(tick, 30_000)
    window.addEventListener('focus', tick)
    window.addEventListener('pageshow', tick)
    document.addEventListener('resume', tick)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', tick)
      window.removeEventListener('pageshow', tick)
      document.removeEventListener('resume', tick)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [checks])
  const accounts = useMemo(() => {
    const result: Accounts = {}
    for (const [id, a] of Object.entries(raw)) {
      if (!a) continue
      const projected = masked ? { ...a, user: maskAddress(a.user), space: maskAddress(a.space ?? '') } : a
      result[id] = currentStatus(projected, Math.floor(+now / 1000))
    }
    return result
  }, [raw, masked, now])
  return {
    now, accounts,
    update: (id: string, value: Status) => checks.update(id, value),
    refresh: (id?: string) => {
      setAccounts(prev => Object.fromEntries(Object.entries(prev).map(([key, status]) =>
        [key, (!id || id === key) && status?.missingCli ? undefined : status])))
      checks.refresh(id)
    },
  }
}

export function recipient(a: Status) {
  return [a.user, a.space, a.plan.toUpperCase()].filter(Boolean).join(' · ')
}

function clock(seconds: number) {
  return new Date(seconds * 1000).toLocaleString(locale, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

function resetIn(seconds: number) {
  if (seconds < 60) return tr("in <1 min")
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const parts = days
    ? [tr("{0} d", days), hours % 24 && tr("{0} h", hours % 24)]
    : [hours && tr("{0} h", hours), minutes % 60 && tr("{0} min", minutes % 60)]
  return tr("in {0}", parts.filter(Boolean).join(" "))
}

export function Usage({ status: a, compact = false, now = Date.now() / 1000 }: {
  status?: Status | undefined, compact?: boolean, now?: number,
}) {
  if (!a) return <small>{tr("Checking sign-in and limits…")}</small>
  // The shared 30-second clock may predate a newly returned CLI snapshot.
  const time = Math.max(Math.floor(now), a.checkedAt || 0)
  return <div className="usage">
    {a.user && <small className="recipient">{recipient(a)}</small>}
    {a.windows.map((w, i) => {
      const full = provisionalReset(w, a.checkedAt)
      const title = full ? tr("Codex reports 100% remaining. The reset time may change after the next request.")
        : w.reset ? tr("Resets ") + clock(w.reset) : tr("Reset time unknown")
      return <div key={w.label + i} className="quota" title={title}>
        <span>{quotaText(w.label)}</span>
        <meter min={0} max={100} value={w.left} aria-label={tr("Remaining for ") + quotaText(w.label)} />
        <strong>{w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)}%</strong>
        {!compact && <small>{full ? tr("Full quota") : w.reset ? resetIn(w.reset - time) : tr("Reset time unknown")}</small>}
      </div>
    })}
    {a.ready && !a.windows.length && <small>{tr("Remaining quota unknown")}</small>}
    {a.reason && <small className="warning">{statusText(a.reason)}</small>}
    {!compact && a.checkedAt > 0 && <small className="timestamp" title={clock(a.checkedAt)}>CLI {a.version} {tr("· Checked")} {age(a.checkedAt, now)}</small>}
  </div>
}

export function QuotaHistory({ journal, accounts, profiles }: {
  journal: QuotaJournal, accounts: Accounts, profiles: Profile[],
}) {
  const [, redraw] = useState(0)
  const [open, setOpen] = useState(false)
  const events = open ? profiles.flatMap(p => {
    const identity = accounts[p.id]?.identity
    if (!p.enabled || !identity) return []
    return journal.history(p.id, identity).map(e => ({ ...e, id: p.id, name: p.name }))
  }).sort((a, b) => b.checkedAt - a.checkedAt) : []
  return <details className="quota-settings" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{tr("Quota history")}</summary>
    {open && <>
      <small>{tr("Up to 20 recent events per profile. Choose thresholds and recovery alerts in notification settings.")}</small>
      {!journal.persistent && <p className="warning">{tr("Could not save history on this device.")}</p>}
      <div className="flex items-center justify-between gap-3">
        <strong>{tr("Active profile history")}</strong>
        {!!events.length && <button className="plain" onClick={() => {
          journal.clearHistory()
          redraw(n => n + 1)
        }}>{tr("Clear history")}</button>}
      </div>
      {events.length ? <ol>{events.map((e, i) => <li key={e.id + ':' + e.checkedAt + ':' + i}>
        <small>{clock(e.checkedAt)}</small> <b>{e.name}</b> · {quotaText(e.message)}
      </li>)}</ol> : <small>{tr("No events yet for verified profiles.")}</small>}
    </>}
  </details>
}
