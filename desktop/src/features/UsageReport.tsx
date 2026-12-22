import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { locale, tr } from '../i18n'
import type { Snapshot } from '../ipc/workspace'
import { aggregate, period, type Group, type Totals, type UsageRow } from './report'
import './analytics.css'

const periods = [[1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days']] as const
const groups = { profile: 'Accounts', project: 'Projects', chat: 'Chats' } as const

function duration(ms: number) {
  const seconds = Math.round(ms / 1000)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => value.toString().padStart(2, '0')).join(':')
}

function metrics(row: Totals) {
  function value(count: number, text: string) {
    return count ? text + (count < row.requests ? '*' : '') : '—'
  }
  return [
    row.requests.toLocaleString(locale),
    value(row.measured, row.tokens.toLocaleString(locale)),
    value(row.timed, duration(row.elapsed)),
  ]
}

function Report({ data, now }: { data: Snapshot, now: Date }) {
  const [days, setDays] = useState(7)
  const [project, select] = useState('')
  const [group, by] = useState<Group>('profile')
  const [rows, setRows] = useState<UsageRow[]>()
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const { start, end } = period(now, days)
  useEffect(() => {
    let current = true
    setRows(undefined)
    fail(false)
    invoke<UsageRow[]>('usage_report', { start, end }).then(result => {
      if (current) setRows(result)
    }).catch(() => { if (current) fail(true) })
    return () => { current = false }
  }, [start, end, data.revision, attempt])
  const filter = data.projects.some(p => p.id === project) ? project : ''
  const { total, sorted } = useMemo(() => aggregate(rows ?? [], group, filter), [rows, group, filter])
  const names = useMemo(() => {
    const projects = new Map(data.projects.map(p => [p.id, p.name]))
    if (group === 'project') return projects
    if (group === 'profile') return new Map(data.profiles.map(p => [p.id, p.name]))
    return new Map(data.chats.map(c => [c.id, (filter ? '' : (projects.get(c.project) ?? '') + ' / ') + (c.title || tr('New chat'))]))
  }, [data, group, filter])
  const headers = [tr('Requests'), tr('Tokens'), tr('Response time')]
  return <>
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
    {failed ? <div role="alert">{tr('Could not load statistics.')} <button onClick={() => retry(n => n + 1)}>{tr('Retry')}</button></div>
      : !rows ? <small role="status">{tr('Loading statistics…')}</small>
      : !sorted.length ? <small>{tr('No requests in this period.')}</small> : <>
        <div className="report-totals">{metrics(total).map((value, i) =>
          <div key={i}><small>{headers[i]}</small><strong>{value}</strong></div>)}</div>
        <div className="report-scroll">
          <table>
            <thead><tr><th scope="col">{tr(groups[group])}</th>{headers.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>{sorted.map(([id, row]) => <tr key={id}>
              <th scope="row">{names.get(id) ?? tr('Archived profile')}</th>
              {metrics(row).map((value, i) => <td key={i}>{value}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
        {(total.measured < total.requests || total.timed < total.requests) && <small>
          {tr('* Partial data. Tokens recorded for {0} of {1} requests, time for {2}. A dash means no data.', total.measured, total.requests, total.timed)}
        </small>}
      </>}
  </>
}

export function UsageReport({ data, now }: { data: Snapshot, now: Date }) {
  const [open, toggle] = useState(false)
  return <details className="quota-settings usage-report" onToggle={e => toggle(e.currentTarget.open)}>
    <summary>{tr('Usage statistics')}<small className="quota-caption">{tr('Accounts, projects and chats')}</small></summary>
    {open && <Report data={data} now={now} />}
  </details>
}
