import { route, same, type LocalModel } from './routing'

export const states = {
  queued: 'В очереди', running: 'В работе', done: 'Готово',
  cancelled: 'Отменено', interrupted: 'Прервано', failed: 'Ошибка',
}

export type Task = {
  id: string, role: string, input: string, expected: string, model: LocalModel,
  state: keyof typeof states, memory: boolean, previous: boolean, answer: string, error: string,
}
export type Plan = { goal: string, memory: string, tasks: Task[] }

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

export function restore(body: string): Plan {
  const { goal = '', tasks = [], memory = '' } = JSON.parse(body)
  const invalid = 'Не удалось прочитать очередь проекта.'
  if (typeof goal !== 'string' || typeof memory !== 'string' || !Array.isArray(tasks) || tasks.length > 12) throw invalid
  const ids = new Set<string>()
  return { goal, memory, tasks: tasks.map((t: Task) => {
    if (!t || !Object.hasOwn(states, t.state) || ids.has(t.id) || typeof t.memory !== 'boolean'
      || typeof t.previous !== 'boolean' || [t.id, t.input, t.role, t.expected, t.answer, t.error,
        t.model?.name, t.model?.digest].some(s => typeof s !== 'string')) throw invalid
    ids.add(t.id)
    return t.state === 'running' ? { ...t, state: 'interrupted', error: 'Повторите вручную.' } : t
  }) }
}

export function prompt(plan: Plan, item: Task) {
  // Keep explicit skill mentions ahead of the role. Never scan notes or earlier replies.
  const prefix = item.input.match(/^(?:\s*\$[\p{L}\p{N}_.-]+(?=\s|$))+/u)?.[0] ?? ''
  const parts = [(prefix ? prefix.trim() + '\n' : '') + 'Роль — ' + item.role, item.input.slice(prefix.length), 'Ожидаемый результат\n' + item.expected]
  if (item.memory && plan.memory.trim()) parts.push('Заметка проекта\n' + plan.memory)
  if (item.previous) {
    for (const prior of plan.tasks) {
      if (prior.id === item.id) break
      if (prior.state === 'done') parts.push(prior.role + ' (справочный материал)\n' + prior.answer)
    }
  }
  return parts.join('\n\n')
}

export function forReview(plan: Plan) {
  return [plan.goal, ...plan.tasks.filter(t => t.state === 'done').map(t => t.role + '\n' + t.answer)].join('\n\n')
}

type Run = (model: LocalModel, text: string, signal: AbortSignal) => Promise<string>
type Save = (plan: Plan) => Promise<void>

// A run owns one immutable plan snapshot. Checkpoint before sending and after each reply.
export class Queue {
  private active?: { id: string, controller: AbortController }
  private stopped = false
  private started = false
  private writeError = false

  constructor(private plan: Plan, private models: LocalModel[], private save: Save, private run: Run) {}

  private commit(id: string, patch: Partial<Task>) {
    this.plan = { ...this.plan, tasks: this.plan.tasks.map(t => t.id === id ? { ...t, ...patch } : t) }
    return this.save(this.plan).catch(error => {
      this.writeError = true
      this.stop()
      throw error
    })
  }

  cancel(id: string) {
    if (this.active?.id === id) this.active.controller.abort()
    else if (this.plan.tasks.some(t => t.id === id && t.state === 'queued')) {
      void this.commit(id, { state: 'cancelled' }).catch(() => {})
    }
  }

  stop() {
    this.stopped = true
    this.active?.controller.abort()
  }

  async start(only?: string) {
    if (this.started) return
    this.started = true
    while (!this.stopped) {
      const current = this.plan.tasks.find(t => t.state === 'queued' && (!only || t.id === only))
      if (!current) break
      const { id, model } = current
      const controller = new AbortController()
      this.active = { id, controller }
      await this.commit(id, { state: 'running', error: '' })
      let result: Partial<Task>
      try {
        controller.signal.throwIfAborted()
        if (!this.models.some(m => same(m, model))) throw 'Модель изменилась. Выберите её заново.'
        const input = prompt(this.plan, current)
        if (!current.input.trim() || !current.expected.trim()) throw 'Заполните задачу и ожидаемый результат.'
        if (input.length > 32000) throw 'Сократите запрос или исключите предыдущие ответы.'
        const answer = await this.run(model, input, controller.signal)
        controller.signal.throwIfAborted()
        result = { state: 'done', answer }
      } catch (e) {
        const cancelled = controller.signal.aborted
        if (!cancelled) this.stopped = true
        result = { state: cancelled ? 'cancelled' : 'failed', error: cancelled ? '' :
          typeof e === 'string' ? e : 'Ошибка выполнения. Проверьте Ollama.' }
      }
      this.active = undefined
      if (this.writeError) return
      await this.commit(id, result)
    }
  }
}
