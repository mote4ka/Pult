import { locale, stepText, tr } from '../i18n'
import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Running } from '../state/streams'

export function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return [Math.floor(seconds / 3600) || null, Math.floor(seconds / 60) % 60, seconds % 60]
    .filter(n => n !== null).map(n => String(n).padStart(2, '0')).join(':')
}

export function tokenCount(tokens?: number | null) {
  return tokens ? tokens.toLocaleString(locale) + tr(" tokens") : ''
}

export function Steps({ steps, live }: { steps?: string[], live?: boolean }) {
  if (!steps?.length) return null
  return <details className="work-steps">
    <summary><ChevronRight />{live ? tr("Progress") : tr("Steps")} · {steps.length}</summary>
    <ol>{steps.map((text, i) => <li key={i}>{stepText(text)}</li>)}</ol>
  </details>
}

export function Activity({ job }: { job: Running }) {
  const stages = [tr("Figuring it out"), tr("Thinking"), tr("Gathering thoughts"), tr("Checking details")]
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, now - job.started)
  const label = job.answer ? tr("Writing a reply") : stages[Math.floor(elapsed / 6000) % stages.length]
  return <div className="work-progress">
    <Steps steps={job.steps} live />
    {job.preview ? <div className="step-preview streaming-step">{job.preview}</div>
      : !job.answer && job.steps.length > 0 && <div className="step-preview">{stepText(job.steps.at(-1)!)}</div>}
    <div className="work-line">
      <span className="waiting" aria-hidden="true"><i /><i /><i /></span>
      <span role="status">{label}</span>
      <time>{duration(elapsed)}</time>
      {job.tokens && <small>{tokenCount(job.tokens)}</small>}
    </div>
  </div>
}
