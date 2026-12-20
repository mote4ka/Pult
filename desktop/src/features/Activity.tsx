import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Running } from '../state/streams'

const numeric = new Intl.NumberFormat('ru-RU')
export function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return [Math.floor(seconds / 3600) || null, Math.floor(seconds / 60) % 60, seconds % 60]
    .filter(n => n !== null).map(n => String(n).padStart(2, '0')).join(':')
}

export function tokenCount(tokens?: number | null) {
  return tokens ? numeric.format(tokens) + ' ток.' : ''
}

export function Steps({ steps, live }: { steps?: string[], live?: boolean }) {
  if (!steps?.length) return null
  return <details className="work-steps">
    <summary><ChevronRight />{live ? 'Ход работы' : 'Шаги'} · {steps.length}</summary>
    <ol>{steps.map((text, i) => <li key={i}>{text}</li>)}</ol>
  </details>
}

const stages = ['Разбираюсь', 'Обдумываю', 'Собираю мысли', 'Уточняю детали']
export function Activity({ job }: { job: Running }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, now - job.started)
  const label = job.answer ? 'Пишу ответ' : stages[Math.floor(elapsed / 6000) % stages.length]
  return <div className="work-progress">
    <Steps steps={job.steps} live />
    {job.preview ? <div className="step-preview streaming-step">{job.preview}</div>
      : !job.answer && job.steps.length > 0 && <div className="step-preview">{job.steps.at(-1)}</div>}
    <div className="work-line">
      <span className="waiting" aria-hidden="true"><i /><i /><i /></span>
      <span role="status">{label}</span>
      <time>{duration(elapsed)}</time>
      {job.tokens && <small>{tokenCount(job.tokens)}</small>}
    </div>
  </div>
}
