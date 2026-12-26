import { defaults, usage, type Limits } from './budget'
import type { Plan } from './queue'

export function PlanBudget({plan,disabled,set}:{plan:Plan,disabled:boolean,set:(limits:Limits)=>void}){
  const limits=plan.limits??defaults
  const totals=usage(plan)
  return <details className="plan-budget">
    <summary>Бюджет плана · {Math.ceil(totals.elapsed/1000)} с · {totals.tokens.toLocaleString()} известных токенов Codex{limits.localOnly?' · Только Ollama':''}</summary>
    <div className="local-row">
      <label>Секунды работы очереди
        <input type="number" min={0} max={86400} disabled={disabled} value={limits.seconds||''} placeholder="Без лимита"
          onChange={e=>set({...limits,seconds:Math.min(86400,Math.max(0,Math.floor(Number(e.target.value))))})}/>
      </label>
      <label>Порог токенов Codex
        <input type="number" min={0} max={1000000000} disabled={disabled} value={limits.tokens||''} placeholder="Без лимита"
          onChange={e=>set({...limits,tokens:Math.min(1000000000,Math.max(0,Math.floor(Number(e.target.value))))})}/>
      </label>
    </div>
    <label><input type="checkbox" checked={limits.localOnly} disabled={disabled}
      onChange={e=>set({...limits,localOnly:e.target.checked})}/>Только Ollama · без облачных запросов из плана</label>
    <small>Время считается во время выполнения, без пауз между запусками. Ноль снимает ограничение. Расход Codex известен после ответа. Один запрос может превысить порог. При неизвестном расходе и заданном пороге следующий запрос Codex блокируется.</small>
    {!!totals.unknown && <small className="warning">Нет данных о расходе Codex для {totals.unknown} попыток.</small>}
  </details>
}
