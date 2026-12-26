import { useState } from 'react'
import { Copy } from 'lucide-react'
import { dependencies, replySources, states, type Plan, type Task } from './queue'

// Build a small diagnostic record by allowlist. Text fields, paths, account
// and model names, absolute timestamps and operation IDs stay on the device.
export function journal(plan:Plan) {
  const positions=(tasks:Task[])=>tasks.map(t=>plan.tasks.indexOf(t)+1)
  const provider=(model:Task['model'])=>model.provider==='codex'?'codex':'ollama'
  const platform=navigator.platform || ''
  const os=/^Mac/.test(platform)?'macOS':/^Win/.test(platform)?'Windows':/^Linux/.test(platform)?'Linux':'other'
  const state=(value:string)=>typeof value==='string' && Object.hasOwn(states,value)?value:'unknown'
  return JSON.stringify({
    version:import.meta.env.VITE_PULT_VERSION, os, revision:plan.revision??0,
    parallelism:plan.parallelism??1, localOnly:plan.limits?.localOnly??false,
    steps:plan.tasks.map((t,i)=>({
      step:i+1,state:state(t.state),provider:provider(t.model),
      waitsFor:positions(dependencies(plan,t)),selectedReplies:positions(replySources(plan,t)),
      checks:(t.checks??[]).map(check=>({attempt:check.attempt,passed:check.passed})),
      attempts:(t.attempts??[]).map(a=>({
        number:a.number,revision:a.revision,state:state(a.state),provider:provider(a.model),
        replySteps:a.replySteps??null,
        durationMs:a.ended===undefined || a.ended<a.started?null:a.ended-a.started,
        tokens:a.tokens??null,
      })),
    })),
  },null,2)
}

export function PlanJournal({plan}:{plan:Plan}) {
  const [status, report]=useState('')
  const text=journal(plan)
  return <details>
    <summary>Журнал для диагностики</summary>
    <div className="plan-report">
      <small>Здесь только версия, система, параметры очереди, номера шагов, статусы и показатели попыток. Значение null означает, что данных нет.</small>
      <textarea aria-label="Журнал выполнения в JSON" readOnly value={text}/>
      <div className="local-row">
        <button onClick={async()=>{
          try { await navigator.clipboard.writeText(text); report('Журнал скопирован') }
          catch { report('Выделите текст журнала и скопируйте вручную.') }
        }}><Copy size={15}/>Скопировать журнал</button>
        <small role="status">{status}</small>
      </div>
    </div>
  </details>
}
