import { blockedByBudget, usage, validateLimits, type Limits, type Usage } from './budget'
import { route, same, type LocalModel } from './routing'

export const states = {
  queued: 'В очереди', running: 'В работе', done: 'Готово',
  cancelled: 'Отменено', interrupted: 'Прервано', stale: 'Устарело', failed: 'Ошибка',
}

export type CodexModel = {
  provider: 'codex', profile: string, identity: string, version: string, name: string, effort: string | null,
}
export type StepModel = (LocalModel & {provider?: 'ollama'}) | CodexModel

function validModel(model: StepModel, project?: string) {
  if (!model || typeof model.name !== 'string') return false
  if (model.provider === 'codex') return !!project && !!model.name &&
    [model.profile, model.identity, model.version].every(v => typeof v === 'string' && v.length > 0) &&
    (model.effort === null || typeof model.effort === 'string')
  return (model.provider === undefined || model.provider === 'ollama') && typeof model.digest === 'string'
}

type Attempt = {
  operation: string, number: number, revision: number, model: StepModel, tokens?: number,
  replySteps?: number[],
  state: Exclude<keyof typeof states, 'queued'>, started: number, ended?: number,
}

export type Task = {
  checks?:import('./StepChecks').CheckResult[], corrections?:number,
  id: string, role: string, input: string, expected: string, model: StepModel,
  manualModel?: boolean,
  dependsOn?: string[],
  shareFrom?: string[],
  attempts?: Attempt[],
  records?: {id:string, version:string}[],
  state: keyof typeof states, memory: boolean, previous: boolean, answer: string, error: string,
}
export type Variant = {goal:string,tasks:Task[],parallelism?:number}
export type Plan = {
  alternate?:Variant,
  sharedMemory?: boolean,
  limits?:Limits, spent?:Usage,
  project?: string, revision?: number, parallelism?: number, goal: string, memory: string, tasks: Task[],
}

export function editPlan(plan: Plan, patch: Partial<Plan>): Plan {
  return { ...plan, ...patch, revision: (plan.revision ?? 0) + 1 }
}

export function task(role: string, input: string, expected: string, model: StepModel, previous = false): Task {
  return { id: crypto.randomUUID(), role, input, expected, model, previous, memory: false, state: 'queued', error: '', answer: '' }
}

export function prepare(goal: string, models: LocalModel[]): Task[] {
  const preferred = route(models, '', goal).model
  const analyst = route(models, '', 'Краткий план').model
  const reviewer = route(models, '', 'Проанализируй итог').model
  if (!preferred || !analyst || !reviewer) return []
  return [
    task('Аналитик', goal, 'Выдели требования, риски и предложи краткий план.', analyst),
    task('Исполнитель', goal, 'Подготовь готовое решение задачи по плану.', preferred, true),
    task('Редактор', goal, 'Проверь решение, исправь ошибки и собери единый итоговый ответ.', reviewer, true),
  ]
}

// Explicit dependencies point to earlier tasks only. A step can wait without
// copying any answers. Old plans keep their "all previous replies" behavior.
export function dependencies(plan: Plan, item: Task) {
  const index = plan.tasks.findIndex(t => t.id === item.id)
  if (index < 1) return []
  const prior = plan.tasks.slice(0, index)
  const selected = item.dependsOn
  if (selected) return prior.filter(t => selected.includes(t.id))
  return item.previous ? prior.filter(t => t.state !== 'cancelled') : []
}

// Keep scheduling edges separate from the replies that enter the prompt.
// For partial sharing, old clients see previous=false and send no replies.
export function replySources(plan:Plan, item:Task) {
  const deps=dependencies(plan,item)
  return item.previous ? deps : deps.filter(t=>item.shareFrom?.includes(t.id))
}

export function replySelection(deps:string[], replies:string[]) {
  const selected=deps.filter(id=>replies.includes(id))
  const all=selected.length>0 && selected.length===deps.length
  return {dependsOn:deps, previous:all, shareFrom:all || !selected.length ? undefined : selected}
}

// Completed answers form a dependency graph in plan order. Editing a
// predecessor never reenqueues a previously confirmed request.
export function reopen(tasks: Task[], id: string): Task[] {
  const affected = new Set([id])
  const plan:Plan = {tasks, goal:'', memory:''}
  return tasks.map(t=>{
    if (!affected.has(t.id) && !dependencies(plan,t).some(dep=>affected.has(dep.id))) return t
    affected.add(t.id)
    return {
      ...t, records:undefined,
      state:t.state==='done' ? 'stale' : t.state,
    }
  })
}

export function waitingFor(plan: Plan, item: Task) {
  return dependencies(plan, item).filter(t => t.state !== 'done')
}

export function prepareParallel(goal: string, models: LocalModel[]): Task[] {
  const [analysis, solution, review] = prepare(goal, models)
  if (!analysis || !solution || !review) return []
  return [
    analysis,
    { ...solution, previous: false, expected: 'Предложи самостоятельное решение и укажи, как его проверить.' },
    { ...review, dependsOn: [analysis.id, solution.id] },
  ]
}

export function restore(body: string, scope?: string, active = false): Plan {
  const { alternate, sharedMemory, limits, spent, goal = '', tasks = [], memory = '', parallelism = 1, revision = 0, project = scope } = JSON.parse(body)
  validateLimits(limits,spent)
  const invalid = 'Не удалось прочитать очередь проекта.'
  if ((project !== undefined && (typeof project !== 'string' || (scope !== undefined && project !== scope)))
    || !Number.isSafeInteger(revision) || revision < 0) throw invalid
  if (sharedMemory !== undefined && (typeof sharedMemory !== 'boolean' || !project)) throw invalid
  if (typeof goal !== 'string' || typeof memory !== 'string' || !Array.isArray(tasks) || tasks.length > 12) throw invalid
  const ids = new Set<string>()
  if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 4) throw invalid
  let backup:Variant|undefined
  if(alternate!==undefined){
    if(!alternate || !Array.isArray(alternate.tasks) || typeof alternate.goal!=='string') throw invalid
    const saved=restore(JSON.stringify({tasks:alternate.tasks,goal:alternate.goal,parallelism:alternate.parallelism}),project)
    backup={goal:saved.goal,tasks:saved.tasks,parallelism:saved.parallelism}
  }
  return { ...(sharedMemory ? {sharedMemory:true} : {}), ...(backup ? {alternate:backup}:{}), ...(limits ? {limits}:{}), ...(spent ? {spent}:{}), goal, memory, parallelism, revision, project, tasks: tasks.map((t: Task) => {
    if (!t || !Object.hasOwn(states, t.state) || ids.has(t.id) || typeof t.memory !== 'boolean'
      || (t.manualModel!==undefined && typeof t.manualModel!=='boolean')
      || typeof t.previous !== 'boolean' || !validModel(t.model,project) ||
      [t.id, t.input, t.role, t.expected, t.answer, t.error].some(s => typeof s !== 'string')) throw invalid
    const deps = t.dependsOn
    if (!t.id) throw invalid
    if (deps !== undefined && (!Array.isArray(deps) || new Set(deps).size !== deps.length ||
      deps.some(id => !ids.has(id)))) throw 'Проверьте зависимости шага «' + t.role + '». Возможен цикл или ссылка на отсутствующий шаг.'
    if (t.shareFrom !== undefined && (t.previous || !deps || !Array.isArray(t.shareFrom) ||
      new Set(t.shareFrom).size!==t.shareFrom.length || t.shareFrom.some(id=>!deps.includes(id)))) throw invalid
    if (t.records !== undefined && (!project || !Array.isArray(t.records) || t.records.length > 12 ||
      t.records.some(r=>typeof r?.id !== 'string' || typeof r.version !== 'string') ||
      new Set(t.records.map(r=>r.id)).size !== t.records.length)) throw invalid
    if (t.corrections !== undefined && (!Number.isSafeInteger(t.corrections) || t.corrections<0 || t.corrections>3)) throw invalid
    if (t.checks !== undefined && (!Array.isArray(t.checks) || t.checks.length>6 || t.checks.some(c=>
      typeof c?.passed!=='boolean' || !Number.isSafeInteger(c.attempt) || typeof c.file!=='string' ||
      (c.modules!==undefined && (!Array.isArray(c.modules) || c.modules.length>11 || c.modules.some(m=>typeof m!=='string' || m.length>1024))) ||
      typeof c.tests!=='string' || c.tests.length>8192 || typeof c.detail!=='string' || c.detail.length>8192))) throw invalid
    if (t.attempts !== undefined) {
      if (!Array.isArray(t.attempts) || t.attempts.length > 20 || t.attempts.some(a =>
        !a || typeof a.operation !== 'string' || !Number.isSafeInteger(a.number) || a.number < 1 ||
        !Number.isSafeInteger(a.revision) || a.revision < 0 || !Number.isSafeInteger(a.started) || (a.ended !== undefined && !Number.isSafeInteger(a.ended)) ||
        !validModel(a.model,project) || !Object.hasOwn(states, a.state) ||
        (a.replySteps!==undefined && (!Array.isArray(a.replySteps) || new Set(a.replySteps).size!==a.replySteps.length ||
          a.replySteps.some(n=>!Number.isSafeInteger(n) || n<1 || n>12))) ||
        (a.tokens !== undefined && (!Number.isSafeInteger(a.tokens) || a.tokens<0)))) throw invalid
      if (!active) t.attempts = t.attempts.map(a=>a.state === 'running' ? {...a,state:'interrupted'} : a)
    }
    ids.add(t.id)
    return !active && t.state === 'running' ? { ...t, state: 'interrupted', error: 'Ответ не сохранён. Проверьте попытку перед повтором.' } : t
  }) }
}

export function prompt(plan: Plan, item: Task) {
  // Keep explicit skill mentions ahead of the role. Never scan notes or earlier replies.
  const prefix = item.input.match(/^(?:\s*\$[\p{L}\p{N}_.-]+(?=\s|$))+/u)?.[0] ?? ''
  const parts = [(prefix ? prefix.trim() + '\n' : '') + 'Роль — ' + item.role, item.input.slice(prefix.length), 'Ожидаемый результат\n' + item.expected]
  if ((plan.sharedMemory || item.memory) && plan.memory.trim()) parts.push('Заметка проекта\n' + plan.memory)
  for (const prior of replySources(plan, item)) {
    if (prior.state === 'done') parts.push(prior.role + ' (справочный материал)\n' + prior.answer)
  }
  return parts.join('\n\n')
}

export function forReview(plan: Plan) {
  return [plan.goal, ...plan.tasks.filter(t => t.state === 'done').map(t => t.role + '\n' + t.answer)].join('\n\n')
}

type Run = (model: LocalModel, text: string, signal: AbortSignal, taskId: string, operation: string) => Promise<string>
export type CodexRun = (target: CodexModel, text: string, signal: AbortSignal, taskId: string, operation: string) =>
  Promise<{answer:string, tokens?:number}>
type Save = (plan: Plan) => Promise<void>

export class Queue {
  private clock = Date.now()
  private timedOut = false
  private active = new Map<string, AbortController>()
  private stopped = false
  private started = false
  private single = false
  private writes = Promise.resolve()

  constructor(private plan: Plan, private models: LocalModel[], private save: Save, private run: Run) {}

  // Apply changes in memory synchronously so two workers never claim the same
  // task. Serialize snapshots and fail closed on the first rejected write.
  private commit(id: string, patch: Partial<Task>) {
    const previous=usage(this.plan)
    const now=Date.now()
    const spent={...previous,elapsed:previous.elapsed+Math.max(0,now-this.clock)}
    this.clock=now
    const attempt=patch.attempts?.at(-1)
    if(attempt?.model.provider==='codex'){
      // An interrupted process must leave a durable unknown charge.
      if(attempt.state==='running') spent.unknown+=1
      else if(attempt.tokens!==undefined){
        spent.unknown=Math.max(0,spent.unknown-1)
        spent.tokens+=attempt.tokens
      }
    }
    const snapshot = { ...this.plan, spent, tasks: this.plan.tasks.map(t => t.id === id ? { ...t, ...patch } : t) }
    this.plan = snapshot
    this.writes = this.writes.then(() => this.save(snapshot)).catch(error => {
      this.stop()
      throw error
    })
    return this.writes
  }

  cancel(id: string) {
    const active = this.active.get(id)
    if (active) active.abort()
    else if (this.plan.tasks.some(t => t.id === id && t.state === 'queued')) {
      void this.commit(id, { state: 'cancelled' }).catch(() => {})
    }
  }

  pause() {
    // Let every already claimed step finish and checkpoint its result.
    this.stopped = true
  }

  get canPause() {
    return this.started && !this.single && !this.stopped
  }

  stop() {
    this.pause()
    for (const controller of this.active.values()) controller.abort()
  }

  private async execute(current: Task, cloud?: CodexRun) {
    const { id, model } = current
    const history = current.attempts ?? []
    const operation = (model.provider === 'codex' ? '' : 'local:') + crypto.randomUUID()
    const attempt: Attempt = { operation, model, state:'running',
      replySteps:replySources(this.plan,current).filter(t=>t.state==='done').map(t=>this.plan.tasks.indexOf(t)+1),
      number:(history.at(-1)?.number ?? 0)+1, revision:this.plan.revision ?? 0, started:Date.now() }
    const recent = history.slice(-19)
    const controller = new AbortController()
    this.active.set(id, controller)
    try {
      await this.commit(id, { state: 'running', error: '', attempts:[...recent,attempt] })
      let result: Partial<Task> & {state:Attempt['state']}
      let tokens: number | undefined
      try {
        controller.signal.throwIfAborted()
        if(this.plan.limits?.seconds && usage(this.plan).elapsed+Math.max(0,Date.now()-this.clock)>=this.plan.limits.seconds*1000){
          this.timedOut=true
          this.stop()
          controller.signal.throwIfAborted()
        }
        const input = prompt(this.plan, current)
        if (!current.role.trim() || !current.input.trim() || !current.expected.trim()) throw 'Заполните роль, задачу и ожидаемый результат.'
        if (input.length > 32000) throw 'Сократите запрос или исключите предыдущие ответы.'
        let answer: string
        if (model.provider === 'codex') {
          if (!cloud) throw 'Сначала подтвердите отправку в Codex.'
          const response = await cloud(model,input,controller.signal,id,operation)
          answer = response.answer
          tokens = response.tokens
        } else {
          if (!this.models.some(m => same(m, model))) throw 'Модель изменилась. Выберите её заново.'
          answer = await this.run(model, input, controller.signal, id, operation)
        }
        controller.signal.throwIfAborted()
        result = { state: 'done', answer }
      } catch (e) {
        const cancelled = controller.signal.aborted
        if (!cancelled) this.stopped = true
        result = { state: this.timedOut ? 'interrupted' : cancelled ? 'cancelled' : 'failed', error: this.timedOut ? 'Достигнут лимит времени. Проверьте результат перед повтором.' : cancelled ? '' :
          typeof e === 'string' ? e : model.provider === 'codex' ? 'Проверьте подключение Codex.' : 'Ошибка выполнения. Проверьте Ollama.' }
      }
      await this.commit(id, { ...result, attempts:[...recent,{ ...attempt,tokens,state:result.state,ended:Date.now() }] })
    } finally {
      this.active.delete(id)
    }
  }

  async start(only?: string, cloud?: CodexRun) {
    if (this.started) return
    this.started = true
    this.single = only !== undefined
    const limit = this.plan.parallelism ?? 1
    if (!Number.isInteger(limit) || limit < 1 || limit > 4) throw Error('Недопустимый лимит очереди.')
    validateLimits(this.plan.limits,this.plan.spent)
    this.clock=Date.now()
    const seconds=this.plan.limits?.seconds
    const left=seconds ? seconds*1000-usage(this.plan).elapsed : undefined
    if(left!==undefined && left<=0) return
    const timer=left!==undefined ? setTimeout(()=>{this.timedOut=true;this.stop()},left) : undefined
    try { await this.schedule(limit,only,cloud) }
    finally {clearTimeout(timer)}
  }

  private async schedule(limit:number, only?:string, cloud?:CodexRun) {
    const jobs = new Set<Promise<void>>()
    for (;;) {
      while (!this.stopped && jobs.size < limit) {
        // A cloud step can only run on its own, after reviewing its resolved
        // dependencies. No persisted flag grants permission to use a quota.
        const current = this.plan.tasks.find(t => t.state === 'queued' && (!only || t.id === only)
          && (t.model.provider !== 'codex' || (cloud && only === t.id))
          && !blockedByBudget(this.plan,t.model) && !waitingFor(this.plan, t).length)
        if (!current) break
        const job = this.execute(current,cloud).catch(() => this.stop()).finally(() => jobs.delete(job))
        jobs.add(job)
      }
      if (!jobs.size) break
      await Promise.race(jobs)
    }
    // Report failed checkpoints after all requests have settled, never retry them.
    await this.writes
  }
}
