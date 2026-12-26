import { task, type Task } from './queue'
import type { LocalModel } from './routing'

export function planningPrompt(goal: string) {
  return [
    'Предложи план для трёх агентов. Ответь на языке цели. Не выполняй задачу.',
    'Верни JSON. Для каждого агента напиши короткое поручение (input) и проверяемый результат (expected).',
    'approach — предложить способ решения. checks — независимо описать проверки. summary — сверить оба результата и собрать итог.',
    '', 'Цель', goal.trim(),
  ].join('\n')
}

const invalid = 'Не удалось прочитать план. Запросите новый черновик или добавьте шаги вручную.'

function field(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.length > max) throw invalid
  return value.trim()
}

// Never spread a proposal into a Task. The model supplies text only. Pult
// controls IDs, dependencies, state, model identity and context permissions.
export function parseProposal(reply: string, model: LocalModel): Task[] {
  let value
  try { value = JSON.parse(reply) } catch { throw invalid }
  const step = (role: string, data?: {input?: unknown, expected?: unknown}) =>
    task(role, field(data?.input, 12000), field(data?.expected, 1000), model)
  const approach = step('Исполнитель', value?.approach)
  const checks = step('Рецензент', value?.checks)
  const summary = step('Редактор', value?.summary)
  return [approach, checks, { ...summary, dependsOn: [approach.id, checks.id], previous: true }]
}
