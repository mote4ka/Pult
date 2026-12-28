import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { locale, tr } from '../i18n'
import type { Snapshot } from '../ipc/workspace'
import { ChartNoAxesCombined } from 'lucide-react'
import { aggregate, measuredTokens, partialTokens, midnights, period, type Group, type Totals, type DailyRow } from './report'
import { TokenDetails } from './TokenDetails'
import { TokenHeatmap } from './TokenHeatmap'
import './analytics.css'

const periods = [[1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days']] as const
const groups = { profile: 'Accounts', model: 'Models', project: 'Projects', chat: 'Chats' } as const

function duration(ms: number) {
  const seconds = Math.round(ms / 1000)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => value.toString().padStart(2, '0')).join(':')
}

function metrics(row: Totals) {
  return [
    row.requests ? row.requests.toLocaleString(locale) : '—',
    measuredTokens(row) ? row.tokens.toLocaleString(locale) + (partialTokens(row) ? '*' : '') : '—',
    row.timed ? duration(row.elapsed) + (row.timed < row.requests ? '*' : '') : '—',
  ]
}

function assistantMetrics(row: Totals) {
  if (!row.helperCalls) return '—'
  const measured = row.helperMeasured ?? 0
  const calls = (measured < row.helperCalls ? measured + '/' : '') + row.helperCalls.toLocaleString(locale)
  const tokens = measured ? row.helperTokens?.toLocaleString(locale) : undefined
  return (tokens ?? '—') + ' · ' + calls
}

function ModelShare({row, total}: {row: Totals, total: Totals}) {
  if (!total.tokens || !measuredTokens(row)) return null
  const ratio = row.tokens / total.tokens
  return <div className="model-share" title={tr('Share of recorded tokens')}>
    <span><i style={{width:(100 * ratio) + '%'}} /></span>
    {ratio.toLocaleString(locale,{style:'percent',maximumFractionDigits:1})}
  </div>
}

function useUsage(start: number, end: number, revision: number) {
  const [attempt, retry] = useState(0)
  const [report, setReport] = useState<{ key: string, rows?: DailyRow[] }>()
  const key = [start, end, revision, attempt].join(':')
  useEffect(() => {
    if (end <= start) return
    let current = true
    invoke<DailyRow[]>('usage_report', { midnights: midnights(start, end) }).then(rows => {
      if (current) setReport({ key, rows: Array.isArray(rows) ? rows : [] })
    }).catch(() => { if (current) setReport({ key }) })
    return () => { current = false }
  }, [key, start, end])
  const ready = report?.key === key
  return {
    rows: ready ? report.rows : undefined,
    pending: !ready ? <small role="status">{tr('Loading statistics…')}</small> :
      !report.rows && <div role="alert">{tr('Could not load statistics.')} <button onClick={() => retry(n => n + 1)}>{tr('Retry')}</button></div>,
  }
}

export function UsageReport({ data, now }: { data: Snapshot, now: Date }) {
  const [days, setDays] = useState(7)
  const [project, select] = useState('')
  const [group, by] = useState<Group>('profile')
  const [picked, pick] = useState<number>()
  const current = +new Date(now.getFullYear(), now.getMonth(), 1)
  const month = Math.min(picked ?? current, current)
  const next = new Date(month)
  next.setMonth(next.getMonth() + 1)
  const { start, end } = period(now, days)
  // Reuse a single query for this month and all three rolling reporting periods.
  const recent = useUsage(Math.min(current, period(now, 30).start), end, data.revision)
  const past = useUsage(month, month === current ? month : +next, data.revision)
  const heat = month === current ? recent : past
  const rows = useMemo(() => recent.rows?.filter(r => r.day >= start && r.day < end), [recent.rows, start, end])
  const filter = data.projects.some(p => p.id === project) ? project : ''
  const { total, sorted } = useMemo(() => aggregate(rows ?? [], group, filter), [rows, group, filter])
  const names = useMemo(() => {
    const projects = new Map(data.projects.map(p => [p.id, p.name]))
    if (group === 'model') return new Map<string,string>()
    if (group === 'project') return projects
    if (group === 'profile') return new Map(data.profiles.map(p => [p.id, p.name]))
    return new Map(data.chats.map(c => [c.id, (filter ? '' : (projects.get(c.project) ?? '') + ' / ') + (c.title || tr('New chat'))]))
  }, [data, group, filter])
  const headers = [tr('Requests'), tr('Tokens'), tr('Response time')]
  return <>
    <TokenHeatmap month={month} current={current} today={period(now, 1).start} pick={pick}
      pending={heat.pending} rows={heat.rows} profiles={data.profiles} />
    <section className="quota-settings usage-report" aria-label={tr('Usage statistics')}>
      <header className="analytics-heading"><ChartNoAxesCombined /><h2>{tr('Usage statistics')}</h2>
        <small>{tr('Accounts, models, projects and chats')}</small></header>
      <div className="quota-tools">
        <select aria-label={tr('Group by')} value={group} onChange={e => by(e.target.value as Group)}>
          {Object.entries(groups).map(([id, label]) => <option key={id} value={id}>{tr(label)}</option>)}
        </select>
        <select aria-label={tr('Filter by project')} value={filter} onChange={e => select(e.target.value)}>
          <option value="">{tr('All projects')}</option>
          {data.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <div role="group" aria-label={tr('Reporting period')}>
          {periods.map(([n, label]) => <button key={n} className="plain" aria-pressed={n === days}
            onClick={() => setDays(n)}>{tr(label)}</button>)}
        </div>
      </div>
      <small>{tr('Project chats in Pult, including stopped and failed requests. Time is summed across replies.')}</small>
      {recent.pending || (!sorted.length ? <small>{tr('No requests in this period.')}</small> : <>
        <div className="report-totals">{metrics(total).map((value, i) =>
          <div key={i}><small>{headers[i]}</small><strong>{value}</strong></div>)}</div>
        <TokenDetails row={total} />
        <div className="report-scroll">
          <table>
            <thead><tr><th scope="col">{tr(groups[group])}</th>{headers.map(h => <th key={h} scope="col">{h}</th>)}
              {!!total.workerCalls && <th scope="col">{tr('Worker tokens')}</th>}
              {!!total.helperCalls && <th scope="col"><span>{tr('Assistant tokens')}</span> · <span>{tr('Assistant calls')}</span></th>}</tr></thead>
            <tbody>{sorted.map(([id, row]) => <tr key={id}>
              <th scope="row">{group === 'model' ? <>
                {id || tr('Model not recorded')}
                <ModelShare row={row} total={total} />
              </> : names.get(id) ?? tr('Archived profile')}</th>
              {metrics(row).map((value, i) => <td key={i}>{value}</td>)}
              {!!total.workerCalls && <td>{row.workerMeasured ? row.workerTokens?.toLocaleString(locale) : '—'}</td>}
              {!!total.helperCalls && <td>{assistantMetrics(row)}</td>}
            </tr>)}</tbody>
          </table>
        </div>
        {!!total.workerCalls && <small>{tr('Worker usage recorded for {0} of {1} assignments. Requests and time count once per team.', total.workerMeasured ?? 0, total.workerCalls)}</small>}
        {!!total.helperCalls && <small>
          {tr('Tokens include assistants. Usage recorded for {0} of {1} assistant calls. Requests and time refer to the main chat.', total.helperMeasured ?? 0, total.helperCalls)}
        </small>}
        {((total.measured < total.requests || total.timed < total.requests) || partialTokens(total)) && <small>
          {tr('* Partial data. Tokens recorded for {0} of {1} requests, time for {2}. A dash means no data.', total.measured, total.requests, total.timed)}
        </small>}
      </>)}
    </section>
  </>
}
