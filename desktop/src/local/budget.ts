import type { Plan, Task } from './queue'
import type { LocalModel } from './routing'

export type Limits = { seconds:number, tokens:number, localOnly:boolean }
export type Usage = { elapsed:number, tokens:number, unknown:number }
export const defaults:Limits={seconds:0,tokens:0,localOnly:false}

export function validateLimits(limits?:Limits,spent?:Usage) {
  const valid=(n:number,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n) && n>=0 && n<=max
  if ((limits!==undefined && (!limits || !valid(limits.seconds,86400) || !valid(limits.tokens,1_000_000_000) ||
    typeof limits.localOnly!=='boolean')) || (spent!==undefined && (!spent || !valid(spent.elapsed) ||
    !valid(spent.tokens) || !valid(spent.unknown)))) throw 'Проверьте ограничения и расходы плана.'
}

// Legacy plans have only the last 20 attempts per step. Newer plans checkpoint
// totals separately so pruning an attempt or removing a task cannot refund it.
export function usage(plan:Plan):Usage {
  if(plan.spent) return plan.spent
  const attempts=plan.tasks.flatMap(t=>t.attempts??[])
  const cloud=attempts.filter(a=>a.model.provider==='codex')
  return {
    elapsed:attempts.reduce((sum,a)=>sum+Math.max(0,(a.ended??a.started)-a.started),0),
    tokens:cloud.reduce((sum,a)=>sum+(a.tokens??0),0),
    unknown:cloud.filter(a=>a.tokens===undefined).length,
  }
}

export function blockedByBudget(plan:Plan,model:Task['model']) {
  return budgetBlock(plan,model.provider??'ollama')
}

export function budgetBlock(plan:Plan,provider:'ollama'|'codex') {
  const limits=plan.limits
  if(!limits) return ''
  const used=usage(plan)
  if(limits.seconds && used.elapsed>=limits.seconds*1000) return 'Лимит времени исчерпан. Очередь на паузе.'
  if(provider!=='codex') return ''
  if(limits.localOnly) return 'В этом плане разрешена только Ollama.'
  if(limits.tokens && used.unknown) return 'Расход Codex неизвестен. Проверьте квоту перед изменением лимита.'
  if(limits.tokens && used.tokens>=limits.tokens) return 'Лимит токенов Codex исчерпан.'
  return ''
}

export function localProfiles(models:LocalModel[]) {
  const specialized=/reason|think|deepseek-r1|qwq|gpt-oss/i
  const general=models.find(m=>m.name==='qwen2.5:1.5b') ??
    models.find(m=>!specialized.test(m.name) && !/code/i.test(m.name)) ?? models[0]
  const reasoning=models.find(m=>specialized.test(m.name))
  return {General:general,Reasoning:reasoning}
}
