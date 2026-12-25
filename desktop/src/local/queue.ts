import { route, same, type LocalModel } from './routing'

export const states = {
  queued: 'В очереди', running: 'В работе', done: 'Готово',
  cancelled: 'Отменено', interrupted: 'Прервано', failed: 'Ошибка',
}

export type Task = {
  id: string, role: string, input: string, expected: string, model: LocalModel,
  dependsOn?: string[],
  state: keyof typeof states, memory: boolean, previous: boolean, answer: string, error: string,
}
export type Plan = { parallelism?: number, goal: string, memory: string, tasks: Task[] }

export function task(role: string, input: string, expected: string, model: LocalModel, previous = false): Task {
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

export function restore(body: string): Plan {
  const { goal = '', tasks = [], memory = '', parallelism = 1 } = JSON.parse(body)
  const invalid = 'Не удалось прочитать очередь проекта.'
  if (typeof goal !== 'string' || typeof memory !== 'string' || !Array.isArray(tasks) || tasks.length > 12) throw invalid
  const ids = new Set<string>()
  if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 4) throw invalid
  return { goal, memory, parallelism, tasks: tasks.map((t: Task) => {
    if (!t || !Object.hasOwn(states, t.state) || ids.has(t.id) || typeof t.memory !== 'boolean'
      || typeof t.previous !== 'boolean' || [t.id, t.input, t.role, t.expected, t.answer, t.error,
        t.model?.name, t.model?.digest].some(s => typeof s !== 'string')) throw invalid
    const deps = t.dependsOn
    if (!t.id || (deps !== undefined && (!Array.isArray(deps) || new Set(deps).size !== deps.length ||
      deps.some(id => !ids.has(id))))) throw invalid
    ids.add(t.id)
    return t.state === 'running' ? { ...t, state: 'interrupted', error: 'Повторите вручную.' } : t
  }) }
}

export function prompt(plan: Plan, item: Task) {
  const parts = ['Роль — ' + item.role, item.input, 'Ожидаемый результат\n' + item.expected]
  if (item.memory && plan.memory.trim()) parts.push('Заметка проекта\n' + plan.memory)
  if (item.previous) {
    for (const prior of dependencies(plan, item)) {
      if (prior.state === 'done') parts.push(prior.role + ' (справочный материал)\n' + prior.answer)
    }
  }
  return parts.join('\n\n')
}

export function forReview(plan: Plan) {
  return [plan.goal, ...plan.tasks.filter(t => t.state === 'done').map(t => t.role + '\n' + t.answer)].join('\n\n')
}

type Run = (model: LocalModel, text: string, signal: AbortSignal, taskId: string) => Promise<string>
type Save = (plan: Plan) => Promise<void>

export class Queue {
  private active = new Map<string, AbortController>()
  private stopped = false
  private started = false
  private writes = Promise.resolve()

  constructor(private plan: Plan, private models: LocalModel[], private save: Save, private run: Run) {}

  // Apply changes in memory synchronously so two workers never claim the same
  // task. Serialize snapshots and fail closed on the first rejected write.
  private commit(id: string, patch: Partial<Task>) {
    const snapshot = { ...this.plan, tasks: this.plan.tasks.map(t => t.id === id ? { ...t, ...patch } : t) }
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

  stop() {
    this.stopped = true
    for (const controller of this.active.values()) controller.abort()
  }

  private async execute(current: Task) {
    const { id, model } = current
    const controller = new AbortController()
    this.active.set(id, controller)
    try {
      await this.commit(id, { state: 'running', error: '' })
      let result: Partial<Task>
      try {
        controller.signal.throwIfAborted()
        if (!this.models.some(m => same(m, model))) throw 'Модель изменилась. Выберите её заново.'
        const input = prompt(this.plan, current)
        if (!current.role.trim() || !current.input.trim() || !current.expected.trim()) throw 'Заполните роль, задачу и ожидаемый результат.'
        if (input.length > 32000) throw 'Сократите запрос или исключите предыдущие ответы.'
        const answer = await this.run(model, input, controller.signal, id)
        controller.signal.throwIfAborted()
        result = { state: 'done', answer }
      } catch (e) {
        const cancelled = controller.signal.aborted
        if (!cancelled) this.stopped = true
        result = { state: cancelled ? 'cancelled' : 'failed', error: cancelled ? '' :
          typeof e === 'string' ? e : 'Ошибка выполнения. Проверьте Ollama.' }
      }
      await this.commit(id, result)
    } finally {
      this.active.delete(id)
    }
  }

  async start(only?: string) {
    if (this.started) return
    this.started = true
    const limit = this.plan.parallelism ?? 1
    if (!Number.isInteger(limit) || limit < 1 || limit > 4) throw Error('Недопустимый лимит очереди.')
    const jobs = new Set<Promise<void>>()
    for (;;) {
      while (!this.stopped && jobs.size < limit) {
        const current = this.plan.tasks.find(t => t.state === 'queued' && (!only || t.id === only)
          && !waitingFor(this.plan, t).length)
        if (!current) break
        const job = this.execute(current).catch(() => this.stop()).finally(() => jobs.delete(job))
        jobs.add(job)
      }
      if (!jobs.size) break
      await Promise.race(jobs)
    }
    // Report failed checkpoints after all requests have settled, never retry them.
    await this.writes
  }
}
