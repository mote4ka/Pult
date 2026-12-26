import { AgentStats } from './AgentStats'
import { PlanJournal } from './PlanJournal'
import { useState } from 'react'
import { Check, Circle, CircleAlert, Clock, Copy, Loader, X } from 'lucide-react'
import { states, waitingFor, type Plan } from './queue'

const icons = { stale:CircleAlert, queued:Circle, running:Loader, done:Check, cancelled:X, failed:CircleAlert, interrupted:CircleAlert }

export function PlanProgress({plan}: {plan:Plan}) {
  const [picked, pick] = useState<string[]>([])
  const [status, report] = useState('')
  const done = plan.tasks.filter(t => t.state === 'done')
  const attempts = plan.tasks.flatMap(t => t.attempts ?? [])
  const measured = attempts.filter(a => a.model.provider === 'codex' && a.tokens !== undefined)
  const tokens = measured.reduce((total,a) => total + (a.tokens ?? 0), 0)
  const text = done.filter(t=>picked.includes(t.id))
    .map(t=>'## '+(plan.tasks.indexOf(t)+1)+'. '+t.role+'\n\n'+t.answer).join('\n\n')
  const interrupted = plan.tasks.some(t=>t.state==='interrupted')
  return <>
    <div className="local-row plan-stats">
      <h2>Ход работы</h2>
      <small>Завершено {done.length} / {plan.tasks.length}</small>
      {!!attempts.length && <small>Попыток в журнале · {attempts.length}</small>}
      {!!measured.length && <small>Codex · {tokens.toLocaleString()} токенов · с данными {measured.length} из {attempts.filter(a=>a.model.provider==='codex').length}</small>}
    </div>
    <AgentStats plan={plan}/>
    <nav className="plan-steps" aria-label="Перейти к шагу плана">
      {plan.tasks.map((t,i)=>{
        const waiting=t.state==='queued' && waitingFor(plan,t).length>0
        const Icon=waiting ? Clock : icons[t.state]
        const label=(i+1)+'. '+t.role+' · '+(waiting ? 'Ожидает' : states[t.state])
        return <button key={t.id} className={'plain step-'+t.state} title={label} aria-label={'К шагу '+label}
          onClick={e=>{
            const root=e.currentTarget.closest('.local') ?? document
            const card=Array.from(root.querySelectorAll<HTMLElement>('article.local-card')).find(el=>el.id==='plan-step-'+t.id)
            card?.scrollIntoView?.({block:'start'})
            card?.focus({preventScroll:true})
          }}>
          <Icon size={15} aria-hidden="true"/><span>{i+1}. {t.role}</span>
        </button>
      })}
    </nav>
    {interrupted && <p className="warning" role="status">Работа прервалась. Проверьте журнал попыток перед повтором. Повторный запрос к Codex может снова потратить квоту.</p>}
    {!!attempts.length && <PlanJournal plan={plan}/>}
    {!!done.length && <details>
      <summary>Собрать отчёт в Markdown</summary>
      <div className="plan-report">
        <small>Отметьте готовые ответы. В них могут быть цитаты из памяти проекта.</small>
        {done.map(t=><label key={t.id}>
          <input type="checkbox" checked={picked.includes(t.id)} onChange={e=>{
            pick(e.target.checked ? [...picked,t.id] : picked.filter(id=>id!==t.id))
            report('')
          }}/>{plan.tasks.indexOf(t)+1}. {t.role}
        </label>)}
        {text && <textarea aria-label="Текст отчёта" value={text} readOnly />}
        <div className="local-row">
          <button disabled={!text} onClick={async()=>{
            try { await navigator.clipboard.writeText(text); report('Отчёт скопирован') }
            catch { report('Выделите текст отчёта и скопируйте вручную.') }
          }}><Copy size={15}/>Скопировать отчёт</button>
          <small role="status">{status}</small>
        </div>
      </div>
    </details>}
  </>
}
