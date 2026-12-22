import { locale, tr } from '../i18n'

export function WindowMeter({ usage }: { usage?: [number, number] | null }) {
  if (!usage || usage[0] <= 0 || usage[1] <= 0) return null
  const [used, limit] = usage
  const percent = Math.min(100, Math.round(100 * used / limit))
  const label = tr('Last model request · {0} of {1} context tokens', used.toLocaleString(locale), limit.toLocaleString(locale))
  return <span className="window-meter" role="meter" aria-label={label} aria-valuenow={percent}
    aria-valuemin={0} aria-valuemax={100} title={label} data-high={percent >= 85}>
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" opacity=".22" />
      <circle cx="10" cy="10" r="8" stroke="currentColor" pathLength="100" strokeDasharray={`${percent} 100`} transform="rotate(-90 10 10)" />
    </svg>
    <span>{percent}%</span>
  </span>
}
