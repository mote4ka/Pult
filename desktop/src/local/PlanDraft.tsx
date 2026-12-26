import { useEffect, useRef, useState } from 'react'
import { Sparkles, Square } from 'lucide-react'
import { describe } from '../ipc/workspace'
import { generate } from './client'
import { parseProposal, planningPrompt } from './planner'
import type { LocalModel } from './routing'
import type { Task } from './queue'

type Props = {
  models: LocalModel[], goal: string, disabled: boolean, lock: (busy: boolean) => void,
  checkpoint: () => Promise<void>, accept: (tasks: Task[]) => void,
}

export function PlanDraft({models,goal,disabled,lock,checkpoint,accept}: Props) {
  const [picked, pick] = useState('')
  const [error, warn] = useState('')
  const [pending, wait] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const identity = (m:LocalModel) => JSON.stringify([m.name,m.digest])
  const model = models.find(m => identity(m) === picked)
  const content = planningPrompt(goal)
  async function propose() {
    if (!model || !goal.trim() || disabled || active.current) return
    const request = new AbortController()
    active.current = request
    lock(true)
    wait(true)
    warn('')
    try {
      await checkpoint()
      request.signal.throwIfAborted()
      const answer = await generate(model,[{role:'user',content}],request.signal,
        undefined,undefined,undefined,{draftPlan:true})
      request.signal.throwIfAborted()
      accept(parseProposal(answer,model))
    } catch (e) {
      if (!request.signal.aborted) warn(describe(e))
    } finally {
      active.current = null
      wait(false)
      lock(false)
    }
  }
  return <section className="plan-draft">
    <h2><Sparkles size={16}/> Черновик от Ollama</h2>
    <label>Модель для плана
      <select value={model ? picked : ''} disabled={disabled || pending}
        onChange={e=>{pick(e.target.value);warn('')}}>
        <option value="">Выберите локальную модель</option>
        {models.map(m=><option key={identity(m)} value={identity(m)}>{m.name}</option>)}
      </select>
    </label>
    {picked && !model && <small className="warning">Модель недоступна или обновилась. Выберите её заново.</small>}
    {model && <>
      <small>Ollama · {model.name} · {model.digest.slice(0,10)}. Передаётся только запрос ниже. Память и переписка остаются в Pult.</small>
      <p className="local-text memory-preview">{content}</p>
    </>}
    {pending ? <button onClick={()=>active.current?.abort()}><Square/>Остановить подготовку</button>
      : model && <button disabled={disabled || !goal.trim()} onClick={()=>void propose()}>Запросить черновик</button>}
    {error && <p className="warning" role="alert">{error}</p>}
    <small>Сначала проверьте предложенные шаги. Запуск очереди подтверждается отдельно.</small>
  </section>
}
