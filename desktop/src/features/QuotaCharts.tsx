import { useMemo, useState } from 'react'
import { locale, quotaText, tr } from '../i18n'
import { week, type QuotaSample } from './quotaJournal'

const day = 86400
type Series = { id: string, name: string, samples: readonly QuotaSample[] }

export function chartPoints(samples: readonly QuotaSample[]) {
  const first = samples[0]?.checkedAt ?? 0
  const span = (samples.at(-1)?.checkedAt ?? first) - first
  const position = (time: number) => span ? (time - first) / span * 100 : 50
  let deadline: number | null = null
  return samples.map(({ checkedAt, left, reset }, i) => {
    const prev = samples[i - 1]
    // A later check can move the deadline or omit it. Plot each known
    // boundary once, at its own timestamp even across a gap in checks.
    const boundary = deadline !== null && deadline <= checkedAt
      ? { time: deadline, x: position(deadline) } : null
    const recovered = !!prev && left > prev.left
    const start = !prev || checkedAt - prev.checkedAt > 3600 || recovered || !!boundary
    if (boundary || recovered) deadline = null
    if (reset !== null && reset > checkedAt) deadline = reset
    return { checkedAt, used: 100 - left, x: position(checkedAt), start, boundary }
  })
}

function plotTime(at: number) {
  return new Date(at * 1000).toLocaleString(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

function Plot({ label, samples }: { label: string, samples: QuotaSample[] }) {
  const points = useMemo(() => chartPoints(samples), [samples])
  const path = useMemo(() => points.map(p =>
    (p.start ? 'M' : 'L') + p.x.toFixed(3) + ',' + (100 - p.used).toFixed(3) +
      (p.start ? 'l0,.001' : '')).join(' '), [points])
  const [cursor, setCursor] = useState<number>()
  const last = points.length - 1
  const index = Math.min(last, cursor ?? last)
  const point = points[index]!
  const time = plotTime(point.checkedAt)
  const value = tr('{0}% used', point.used.toLocaleString(locale, { maximumFractionDigits: 2 }))
  return <figure className="quota-plot">
    <figcaption><strong>{quotaText(label)}</strong><small>{time}</small><b>{value}</b></figcaption>
    <div className="quota-scale">
      <div aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
      <div className="quota-trace" role="slider" aria-label={quotaText(label) + ' · ' + tr('Quota use')}
        tabIndex={0} aria-valuemin={0} aria-valuemax={last} aria-valuenow={index}
        aria-valuetext={time + ' · ' + value + (point.boundary ? ' · ' + tr('Quota reset · {0}', plotTime(point.boundary.time)) : '')} onBlur={() => setCursor(undefined)}
        onPointerLeave={() => setCursor(undefined)} onPointerMove={event => {
          const box = event.currentTarget.getBoundingClientRect()
          if (!box.width) return
          const x = (event.clientX - box.left) / box.width * 100
          setCursor(points.reduce((best, p, i) =>
            Math.abs(p.x - x) <= Math.abs(points[best]!.x - x) ? i : best, 0))
        }} onKeyDown={event => {
          switch (event.key) {
            case 'Home': setCursor(0); break
            case 'End': setCursor(last); break
            case 'ArrowLeft': case 'ArrowDown': setCursor(Math.max(0, index - 1)); break
            case 'ArrowRight': case 'ArrowUp': setCursor(Math.min(last, index + 1)); break
            default: return
          }
          event.preventDefault()
        }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 0H100 M0 50H100 M0 100H100" stroke="var(--edge)" vectorEffect="non-scaling-stroke" />
          {points.map(({ boundary }) => boundary && <line key={boundary.time}
            x1={boundary.x} x2={boundary.x} y1="0" y2="100"
            stroke="var(--accent)" strokeOpacity=".72" strokeWidth="1.5" strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke">
            <title>{tr('Quota reset · {0}', plotTime(boundary.time))}</title>
          </line>)}
          <path d={path} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"
            vectorEffect="non-scaling-stroke" />
        </svg>
        <span style={{ left: point.x + '%', bottom: point.used + '%' }} />
      </div>
    </div>
    <div className="quota-axis">{last > 0 ? <>
      <span>{plotTime(points[0]!.checkedAt)}</span><span>{plotTime(points[last]!.checkedAt)}</span>
    </> : <span>{tr('The next check will add another point.')}</span>}</div>
  </figure>
}

export function QuotaCharts({ series, now }: { series: Series[], now: number }) {
  const [selection, select] = useState('')
  const [range, setRange] = useState(day)
  const active = series.find(s => s.id === selection) ?? series.find(s => s.samples.length) ?? series[0]
  const groups = useMemo(() => {
    const result = new Map<string, QuotaSample[]>()
    for (const sample of active?.samples ?? []) {
      if (sample.checkedAt < now - range || sample.checkedAt > now) continue
      const group = result.get(sample.label)
      if (group) group.push(sample)
      else result.set(sample.label, [sample])
    }
    return result
  }, [active?.samples, now, range])
  if (!active) return null
  return <section className="quota-charts" aria-label={tr('Quota use')}>
    <div className="quota-tools">
      <strong>{tr('Quota use')}</strong>
      <select aria-label={tr('Chart profile')} value={active.id} onChange={event => select(event.target.value)}>
        {series.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>
      <div role="group" aria-label={tr('Time range')}>
        <button className="plain" aria-pressed={range === day} onClick={() => setRange(day)}>{tr('{0} h', 24)}</button>
        <button className="plain" aria-pressed={range === week} onClick={() => setRange(week)}>{tr('{0} d', 7)}</button>
      </div>
    </div>
    {groups.size ? <div className="quota-plots">
      {Array.from(groups, ([label, samples]) =>
        <Plot key={active.id + ':' + range + ':' + label} label={label} samples={samples} />)}
    </div> : <small>{tr('No quota readings for this period.')}</small>}
    <small>{tr('Points show usage at each check. Vertical dashed lines mark quota resets.')}</small>
  </section>
}
