import { useTeams } from '../state/team'
import { liveQuota, onQuota } from '../state/liveQuota'
import { useStreams } from '../state/streams'
import { useConsultations } from '../state/consultations'
import { useAgents } from '../state/agents'
import { locale, quotaText, statusText, tr } from '../i18n'
import { ChartSpline, TrendingUp } from 'lucide-react'
import { age, clockChanged, localTime, maskAddress } from '../state/daily'
import type { Forecasts } from './forecast'
import { QuotaCharts } from './QuotaCharts'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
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
  fastTier?: string | null
  preferred: string | null
}
export interface Status {
  liveAt?: number
  inspectionFailed?: boolean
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

// Match the account/read failure before translating display text. A rejected
// quota probe, a changed identity or a depleted window needs a different action.
export function shouldOfferReauthentication(status?: Status) {
  return !!status && !status.ready && !status.stale && !status.login && !status.missingCli &&
    status.reason === 'Codex could not check the account. Refresh and try again.' &&
    !status.windows.some(window => window.left <= 0)
}

async function inspect(profile: string): Promise<Status> {
  try {
    return await invoke<Status>('inspect_profile', { profile })
  } catch (e) {
    return {
      models: [], identity: '', user: '', space: '', plan: '', version: '', ready: false, windows: [],
      reason: typeof e === 'string' ? e : describe(e), checkedAt: 0, login: null, inspectionFailed: true,
    }
  }
}

export function useAccounts(profiles: Profile[] | undefined, masked: boolean, pending?: string) {
  const [raw, setAccounts] = useState<Accounts>({})
  const [now, setNow] = useState(() => new Date())
  useEffect(() => onQuota((profile, identity, event) => {
    setAccounts(prev => {
      const current = prev[profile]
      if (!current) return prev
      const next = liveQuota(current, identity, event)
      return next === current ? prev : { ...prev, [profile]: next }
    })
  }), [])
  const latest = useRef(raw)
  useEffect(() => { latest.current = raw }, [raw])
  const [checking, setChecking] = useState(() => new Set<string>())
  const [checks] = useState(() => new ProfileChecks(inspect, (id, value) => {
    setAccounts(prev => {
      const current = prev[id]
      // A failed probe is not a sign-out. Keep drafts and steering tied to
      // the authenticated pipe, but never let stale quota authorize a new turn.
      if (value.inspectionFailed && current?.identity) {
        return { ...prev, [id]: { ...value, identity: current.identity, version: current.version,
          models: current.models, user: current.user, space: current.space, plan: current.plan } }
      }
      // A stream update may have overtaken an inspection of the same account.
      if (current?.liveAt && !current.stale && current.version === value.version && current.identity === value.identity &&
          current.liveAt >= value.checkedAt && current.liveAt <= Date.now() / 1000) return prev
      if (current && !current.stale && current.version === value.version && value.checkedAt > 0 && current.checkedAt > value.checkedAt) {
        return { ...prev, [id]: { ...current, stale: true } }
      }
      return { ...prev, [id]: value }
    })
  }, setChecking))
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
        const running = new Set<string>()
        for (const job of Object.values(useStreams.getState().jobs)) {
          if (job && !job.queued && !job.ending) running.add(job.profile)
        }
        for (const task of useAgents.getState().tasks) if (task.running) running.add(task.profile)
        for (const job of useConsultations.getState().jobs) if (job.status === 'running') running.add(job.profile)
        for (const team of Object.values(useTeams.getState().jobs)) {
          if (!team) continue
          if (team.phase === 'planning' || team.phase === 'review') running.add(team.input.leader.profile)
          if (team.phase === 'running') team.input.members.forEach((member, i) => {
            if (team.progress[i + 1]?.done == null) running.add(member.profile)
          })
        }
        for (const [id, a] of Object.entries(latest.current)) {
          if (a?.windows.some(w => w.reset !== null && w.reset > +previous.date / 1000 && w.reset <= seconds)) {
            checks.refresh(id)
          } else if (running.has(id) && !event && seconds - (a?.liveAt ?? 0) >= 15) {
            checks.poll(id)
          }
        }
      }
      previous = current
    }
    const timer = setInterval(tick, 15_000)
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
    now, accounts, checking,
    update: (id: string, value: Status) => checks.update(id, value),
    refresh: (id?: string) => {
      setAccounts(prev => Object.fromEntries(Object.entries(prev).map(([key, status]) =>
        [key, (!id || id === key) && status?.missingCli ? undefined : status])))
      checks.refresh(id)
    },
  }
}

export function quotaSummary(account?: Status) {
  if (!account) return tr('Checking…')
  if (account.login) return tr('Sign-in required')
  if (account.stale || account.inspectionFailed) return tr('Quota needs refresh')
  if (!account.windows.length) return tr('Remaining quota unknown')
  return account.windows.map(w => {
    const left = w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)
    return quotaText(w.label) + ' ' + left + '%'
  }).join(' · ')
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
  // The shared clock may predate a newly returned CLI snapshot.
  const time = Math.max(Math.floor(now), a.checkedAt || 0)
  return <div className="usage">
    {a.user && <small className="recipient">{recipient(a)}</small>}
    {a.windows.map((w, i) => {
      const full = provisionalReset(w, a.checkedAt)
      const title = full ? tr("Codex reports 100% remaining. The reset time may change after the next request.")
        : w.reset ? tr("Resets ") + clock(w.reset) : tr("Reset time unknown")
      return <div key={w.label + i} className="quota" title={title}>
        <span>{quotaText(w.label)}</span>
        <span className="quota-meter" role="meter" aria-valuenow={w.left} aria-valuemin={0} aria-valuemax={100}
          aria-label={tr("Remaining for ") + quotaText(w.label)}>
          <span style={{ transform: `scaleX(${w.left / 100})` }} />
        </span>
        <strong>{w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)}%</strong>
        {!compact && <small>{full ? tr("Full quota") : w.reset ? resetIn(w.reset - time) : tr("Reset time unknown")}</small>}
      </div>
    })}
    {a.ready && !a.windows.length && <small>{tr("Remaining quota unknown")}</small>}
    {a.reason && <small className="warning">{statusText(a.reason)}</small>}
    {!compact && a.checkedAt > 0 && <small className="timestamp" title={clock(a.checkedAt)}>CLI {a.version} {tr("· Checked")} {age(a.checkedAt, now)}</small>}
  </div>
}

export function QuotaForecast({ forecasts, profiles, accounts }: {
  forecasts: Forecasts, profiles: Profile[], accounts: Accounts,
}) {
  const rows = profiles.flatMap(p => {
    const status = accounts[p.id]
    if (!p.enabled || !status?.ready || status.stale) return []
    return status.windows.map(w => {
      const prediction = forecasts[p.id]?.find(f => f.label === w.label)
      const low = prediction && prediction.depletedAt < prediction.reset
      return <li key={p.id + ':' + w.label} className="estimate-row">
        <span><strong>{p.name}</strong> · {quotaText(w.label)}</span>
        <span>{prediction ? tr('{0} pp/h', prediction.rate.toLocaleString(locale, { maximumFractionDigits: 1 })) : '—'}</span>
        <span className={low ? 'warning' : ''}>{prediction
          ? low ? tr('May run out around {0}', clock(prediction.depletedAt)) : tr('Likely to last until reset')
          : tr('Not enough data')}</span>
      </li>
    })
  })
  return <section className="quota-settings quota-forecast" aria-label={tr('Quota forecast')}>
    <header className="analytics-heading"><TrendingUp /><h2>{tr('Quota forecast')}</h2><small>{tr('At the current usage rate')}</small></header>
    <small>{tr('Estimates use the last two hours of checks in one quota period. At least three checks and two drops over 15 minutes are needed.')}</small>
    {rows.length ? <ul className="estimate-list">{rows}</ul> : <small>{tr('Not enough data')}</small>}
  </section>
}

export function QuotaHistory({ journal, accounts, profiles, now }: {
  journal: QuotaJournal, accounts: Accounts, profiles: Profile[], now: Date,
}) {
  useSyncExternalStore(journal.subscribe, journal.snapshot)
  const series = profiles.flatMap(p => {
    const identity = accounts[p.id]?.identity
    if (!p.enabled || !identity) return []
    return [{ id: p.id, name: p.name, samples: journal.samples(p.id, identity), events: journal.history(p.id, identity) }]
  })
  const events = series.flatMap(p => p.events.map(e => ({ ...e, id: p.id, name: p.name })))
    .sort((a, b) => b.checkedAt - a.checkedAt)
  return <section className="quota-settings quota-history" aria-label={tr('Quota history')}>
    <header className="analytics-heading"><ChartSpline /><h2>{tr('Quota history')}</h2><small>{tr('Usage charts and alerts')}</small></header>
    {!journal.persistent && <p className="warning">{tr("Could not save history on this device.")}</p>}
    <QuotaCharts series={series} now={Math.max(Math.floor(+now / 1000), Math.floor(Date.now() / 1000))} />
    <div className="flex items-center justify-between gap-3">
      <strong>{tr("Active profile history")}</strong>
      {(events.length > 0 || series.some(s => s.samples.length > 0)) &&
        <button className="plain" title={tr('Clear events and chart data for all profiles')}
          onClick={() => journal.clearHistory()}>{tr("Clear history")}</button>}
    </div>
    <small>{tr("Up to 20 recent events per profile. Choose thresholds and recovery alerts in notification settings.")}</small>
    {events.length ? <ol>{events.map((e, i) => <li key={e.id + ':' + e.checkedAt + ':' + i}>
      <small>{clock(e.checkedAt)}</small> <b>{e.name}</b> · {quotaText(e.message)}
    </li>)}</ol> : <small>{tr("No events yet for verified profiles.")}</small>}
  </section>
}
