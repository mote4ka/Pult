import { useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { locale, tr } from '../i18n'
import type { Profile } from '../ipc/workspace'
import { until } from '../state/workspace'
import { currencies, monthlyTotals, parseFee, readFees, type Fee } from './subscriptions'

function price(currency: string, cents: number) {
  return (cents / 100).toLocaleString(locale, { style: 'currency', currency, currencyDisplay: 'code' })
}

function FeeEditor({ profile, fee, save }: {
  profile: Profile, fee?: Fee, save: (fee?: Fee) => boolean,
}) {
  const [editing, edit] = useState(false)
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [failed, fail] = useState(false)
  const value = parseFee(amount, currency)
  if (!editing) return <button className="plain" aria-label={tr('Monthly price for {0}', profile.name)} onClick={() => {
    setAmount(fee ? String(fee.cents / 100) : '')
    setCurrency(fee?.currency ?? 'USD')
    fail(false)
    edit(true)
  }}>{fee ? price(fee.currency, fee.cents) : tr('Add price')}</button>
  return <form className="fee-editor" onSubmit={event => {
    event.preventDefault()
    if (!value && amount.trim()) return
    if (save(value)) edit(false)
    else fail(true)
  }}>
    <input type="text" inputMode="decimal" autoFocus aria-label={tr('Monthly price for {0}', profile.name)}
      maxLength={12} placeholder="0.00" value={amount} aria-invalid={!value && !!amount.trim()}
      onChange={event => setAmount(event.target.value)} />
    <select aria-label={tr('Currency')} value={currency} onChange={event => setCurrency(event.target.value)}>
      {currencies.map(code => <option key={code}>{code}</option>)}
    </select>
    <button type="submit" disabled={!value && (!!amount.trim() || !fee)}>{amount.trim() ? tr('Save') : tr('Clear price')}</button>
    <button type="button" className="plain" onClick={() => edit(false)}>{tr('Cancel')}</button>
    {failed && <small className="warning" role="alert">{tr('Could not save the price on this device.')}</small>}
  </form>
}

type Props = { profiles: Profile[], scope?: string, now: Date, edit: (profile: Profile) => void }

function Agenda({ profiles, scope, now, edit }: Props) {
  const key = 'pult.monthly-fees:' + (scope ?? 'default')
  const [fees, setFees] = useState(() => readFees(key))
  const sorted = [...profiles].sort((a, b) => (a.eventDate ?? '9999-99-99').localeCompare(b.eventDate ?? '9999-99-99'))
  const totals = monthlyTotals(profiles, fees, now)
  return <>
    <div className="subscription-total"><strong>{tr('Estimated monthly cost')}</strong>
      <span>{totals.map(([code, cents]) => price(code, cents)).join(' · ') || '—'}</span></div>
    <small>{tr('Enter monthly prices manually. Totals include disabled profiles until their end date. Prices stay on this device outside backups.')}</small>
    <ul className="calendar-rows">
      {sorted.map(p => <li key={p.id}>
        <strong>{p.name}</strong>
        <button className="plain" onClick={() => edit(p)} aria-label={tr('Edit subscription date for {0}', p.name)}>
          <CalendarDays />
          {p.eventDate ? <span>{new Date(p.eventDate + 'T12:00:00').toLocaleDateString(locale, {
            day: 'numeric', month: 'short', year: 'numeric',
          })}<small>{p.eventKind === 'end' ? tr('Access ends') : tr('Renews')} · {until(p.eventDate, now)}</small></span> : tr('Add date')}
        </button>
        <FeeEditor profile={p} fee={fees.get(p.id)} save={fee => {
          const next = new Map(fees)
          if (fee) next.set(p.id, fee)
          else next.delete(p.id)
          try { localStorage.setItem(key, JSON.stringify([...next])) }
          catch { return false }
          setFees(next)
          return true
        }} />
      </li>)}
    </ul>
  </>
}

export function SubscriptionCalendar(props: Props) {
  const [open, toggle] = useState(false)
  return <details className="quota-settings" onToggle={e => toggle(e.currentTarget.open)}>
    <summary>{tr('Subscription calendar')}<small className="quota-caption">{tr('Dates and monthly prices')}</small></summary>
    {open && <Agenda key={props.scope} {...props} />}
  </details>
}
