import { useMemo, useState, type ReactNode } from 'react'
import { CalendarRange, ChevronLeft, ChevronRight } from 'lucide-react'
import { locale, tr } from '../i18n'
import type { Profile } from '../ipc/workspace'
import { measuredTokens, partialTokens, monthUsage, type DailyRow, type Totals } from './report'

type Props = {
  month: number, current: number, today: number, pick: (month: number | undefined) => void,
  pending: ReactNode, rows: DailyRow[] | undefined, profiles: Profile[],
}

function tokenCount(row: Totals | undefined) {
  if (!row) return '0'
  if (!measuredTokens(row)) return '—'
  return row.tokens.toLocaleString(locale) + (partialTokens(row) ? '*' : '')
}

export function TokenHeatmap({ month, current, today, pick, pending, rows, profiles }: Props) {
  const [selected, select] = useState('')
  const [cursor, inspect] = useState<number>()
  const profile = profiles.some(p => p.id === selected) ? selected : ''
  const first = new Date(month)
  const date = (d: number) => new Date(first.getFullYear(), first.getMonth(), d)
  const end = +new Date(first.getFullYear(), first.getMonth() + 1, 1)
  const { total, dates, peak } = useMemo(() =>
    monthUsage(rows ?? [], month, end, profile), [rows, month, end, profile])
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const focused = cursor && cursor >= month && cursor < end ? cursor : Math.min(today, +date(days))
  const detail = (day: number) => {
    const row = dates.get(day)
    return [new Date(day).toLocaleDateString(locale, { day:'numeric', month:'long' }),
      tr('Tokens') + ' ' + tokenCount(row), tr('Requests') + ' ' + (row?.requests ?? 0)].join(' · ')
  }
  const title = tr('Monthly token usage')
  return <section className="quota-settings token-heatmap" aria-label={title}>
    <header className="analytics-heading">
      <CalendarRange /><h2>{title}</h2>
      <label className="quota-tools">
        <select aria-label={tr('Filter by account')} value={profile} onChange={e => select(e.target.value)}>
          <option value="">{tr('All accounts')}</option>
          {profiles.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </select>
      </label>
    </header>
    <div className="heat-month">
      <button className="icon" aria-label={tr('Previous month')} onClick={() => pick(+new Date(first.getFullYear(), first.getMonth() - 1, 1))}><ChevronLeft /></button>
      <strong>{first.toLocaleDateString(locale, { month:'long', year:'numeric' })}</strong>
      <button className="icon" aria-label={tr('Next month')} disabled={month === current}
        onClick={() => pick(end === current ? undefined : end)}><ChevronRight /></button>
      {month !== current && <button className="plain" onClick={() => pick(undefined)}>{tr('This month')}</button>}
    </div>
    {pending || <div className="heat-content">
      <div className="heat-summary">
        <small>{tr('Tokens')}</small>
        <strong>{tokenCount(total)}</strong>
        <span>{tr('Active days')} <b>{dates.size}</b> · {tr('Requests')} <b>{total.requests.toLocaleString(locale)}</b></span>
        <div className="heat-legend" aria-hidden="true">
          {tr('Less')}{[0,1,2,3,4,5].map(level => <i key={level} data-level={level} />)}{tr('More')}
        </div>
        {partialTokens(total) && <small>{tr('* Incomplete count. A dash means no token data.')}</small>}
      </div>
      <div className="heat-calendar">
        <div className="heat-grid" onPointerLeave={() => inspect(undefined)}>
          {Array.from({ length:7 }, (_,i) => <small key={i} aria-hidden="true">
            {new Date(2024, 0, 1 + i).toLocaleDateString(locale, { weekday:'short' })}
          </small>)}
          {Array.from({ length:days }, (_,i) => {
            const day = +date(i + 1)
            const row = dates.get(day)
            const level = row?.tokens && peak ? Math.ceil(Math.sqrt(row.tokens / peak) * 5) : 0
            const label = day > today ? undefined : detail(day)
            return <button key={day} type="button" className="heat-day" data-level={level}
              style={i === 0 ? {gridColumnStart:(first.getDay() + 6) % 7 + 1} : undefined}
              data-missing={row && !measuredTokens(row) || undefined} aria-current={day === today ? 'date' : undefined}
              disabled={day > today} aria-label={label} title={label}
              tabIndex={day === focused ? 0 : -1}
              onKeyDown={e => {
                const step = { ArrowRight:1, ArrowLeft:-1, ArrowUp:-7, ArrowDown:7 }[e.key]
                if (!step) return
                e.preventDefault()
                e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('.heat-day')[i + step]?.focus()
              }}
              onFocus={() => inspect(day)} onBlur={() => inspect(undefined)}
              onPointerEnter={() => { if (day <= today) inspect(day) }} onClick={() => inspect(day)}>
              {i + 1}
            </button>
          })}
        </div>
        <output>{detail(focused)}</output>
      </div>
    </div>}
  </section>
}
