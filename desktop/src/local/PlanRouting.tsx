import { useState } from 'react'
import { ArrowRight, Shuffle } from 'lucide-react'
import { readLinks, webBadge } from '../features/webLinks'
import { modelLabel, type PlanHost } from './CodexStep'
import { applySelection, hasContext, propose, sameTarget, type Proposal } from './assignments'
import { budgetBlock } from './budget'
import type { Plan, StepModel, Task } from './queue'
import type { LocalModel } from './routing'

type Props = {
  plan:Plan, models:LocalModel[], host?:PlanHost, apply:(tasks:Task[])=>void
}

function changes({step,target}:Proposal) {
  return target && !sameTarget(step.model,target)
}

function defaults(plan:Plan,rows:Proposal[]) {
  return rows.filter(row=>{
    const t=row.step
    // Keep retries, explicit picks, prior accounts and context grants opt-in.
    return changes(row) && !t.manualModel && !t.attempts?.length && t.model.provider!=='codex' &&
      !hasContext(plan,t) && row.target?.name!==t.model.name
  }).map(row=>row.step.id)
}

function Preview({plan,models,host,apply}:Props) {
  const [mixed,allow]=useState(false)
  const [minimum,threshold]=useState(20)
  const [rows,show]=useState(()=>propose(plan,models))
  const [selected,select]=useState(()=>defaults(plan,rows))
  const [changed,warn]=useState(false)
  const links=host ? readLinks(host.scope,host.project.id) : {}
  const cloudBlock=budgetBlock(plan,'codex')
  const choice=rows.filter(row=>selected.includes(row.step.id))
  const resets=choice.filter(row=>hasContext(plan,row.step))
  function label(model:StepModel) {
    if (!model.name) return 'Не выбран'
    return modelLabel(model,host)+(model.provider==='codex' ? webBadge(links,model.profile,model.identity) : '')
  }
  function preview(includeCodex:boolean,min:number) {
    const next=propose(plan,models,includeCodex ? host : undefined,min)
    allow(includeCodex)
    threshold(min)
    show(next)
    select(defaults(plan,next))
    warn(false)
  }
  function commit() {
    const next=applySelection(plan,choice,propose(plan,models,mixed ? host : undefined,minimum))
    if (!next) return warn(true)
    apply(next)
  }
  return <div className="plan-routing">
    <small>Подбор на устройстве. Проверьте назначения и отметьте замены. Очередь запускается отдельно.</small>
    {cloudBlock ? <small>{cloudBlock}</small> : host && <div className="local-row">
      <label><input type="checkbox" checked={mixed} onChange={e=>preview(e.target.checked,minimum)}/>Предлагать Codex</label>
      {mixed && <label>Минимальный остаток квоты
        <select value={minimum} onChange={e=>preview(true,Number(e.target.value))}>
          {[0,10,20,40,60].map(n=><option key={n} value={n}>{n ? n+'%' : 'Любой доступный'}</option>)}
        </select>
      </label>}
    </div>}
    {mixed && <small>Codex можно выбрать для сверки результатов или при отсутствии подходящей модели Ollama. Фильтр квоты действует при подборе. Каждую отправку нужно подтвердить.</small>}
    <div className="routing-list">
      {rows.map(row=>{
        const {step,target}=row
        const index=plan.tasks.indexOf(step)+1
        const replace=changes(row)
        const marked=selected.includes(step.id)
        return <label key={step.id} className={marked?'picked':''}>
          <input type="checkbox" aria-label={'Изменить исполнителя шага '+index} disabled={!replace} checked={marked}
            onChange={e=>select(e.target.checked ? [...selected,step.id] : selected.filter(id=>id!==step.id))}/>
          <span>
            <b>{index}. {step.role}</b>
            <small>{row.kind} · {row.reason}{step.manualModel && ' · Выбран вручную'}</small>
            <span className="routing-choice">{label(step.model)}
              {target && (replace ? <><ArrowRight size={14}/><strong>{label(target)}</strong></> : <strong>Подходит</strong>)}
              {row.reserve!==undefined && <small>Остаток {row.reserve}%</small>}
            </span>
          </span>
        </label>
      })}
    </div>
    {!!resets.length && <small className="warning">После замены {resets.length===1 ? 'на шаге' : 'на шагах'} {resets.map(row=>plan.tasks.indexOf(row.step)+1).join(', ')} выберите {plan.sharedMemory ? 'ответы заново. Общая память останется включённой.' : 'ответы и память заново.'} Порядок выполнения сохранится.</small>}
    {changed && <p className="warning" role="alert">Доступ, лимиты или модели изменились. Обновите подбор и проверьте исполнителей.</p>}
    <div className="local-row">
      <button className="primary" disabled={!choice.length || changed} onClick={commit}>Применить замены ({choice.length})</button>
      <button className="plain" onClick={()=>preview(mixed,minimum)}>Обновить подбор</button>
    </div>
  </div>
}

export function PlanRouting(props:Props) {
  const [open,toggle]=useState(false)
  const [applied,save]=useState<number>()
  return <div>
    <button className="plain" aria-expanded={open} onClick={()=>toggle(!open)}>
      <Shuffle size={16}/>{open ? 'Скрыть подбор' : 'Подобрать исполнителей'}
    </button>
    {!open && applied===props.plan.revision && applied!==undefined &&
      <div><small role="status">Назначения обновлены. Проверьте шаги перед запуском.</small></div>}
    {open && <Preview key={props.plan.revision} {...props} apply={tasks=>{
      props.apply(tasks)
      save((props.plan.revision??0)+1)
      toggle(false)
    }}/>}
  </div>
}
