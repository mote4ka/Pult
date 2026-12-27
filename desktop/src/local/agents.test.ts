import { describe, expect, it, vi } from 'vitest'
import { forReview, prepare, prompt, Queue, restore, type Plan } from './agents'

const fast = { name: 'qwen2.5:1.5b', digest: 'abc' }
const coder = { name: 'qwen2.5-coder:7b', digest: 'def' }
const models = [fast, coder]
function create(): Plan {
  return { goal: 'Напиши скрипт', memory: 'Только локально', tasks: prepare('Напиши скрипт', models) }
}

describe('project queue', () => {
  it('keeps only explicit skill prefixes ahead of the task role', () => {
    const plan = create()
    const first = plan.tasks[0]!
    first.state = 'done'
    first.answer = '$untrusted'
    plan.memory = '$ignored'
    const step = { ...plan.tasks[1]!, input: ' $one $two-2 do work', memory: true }
    expect(prompt(plan, step).startsWith('$one $two-2\nРоль')).toBe(true)
    expect(prompt(plan, { ...step, input: 'explain $one' }).startsWith('Роль')).toBe(true)
  })
  it('uses sequential workers, skips cancelled tasks and shares only approved information', async () => {
    let plan = create()
    plan.tasks[2]!.memory = true
    const run = vi.fn(async () => 'Результат')
    const queue = new Queue(plan, models, async next => { plan = next }, run)
    const done = queue.start()
    queue.cancel(plan.tasks[1]!.id)
    await done
    expect(plan.tasks.map(t => t.state)).toEqual(['done', 'cancelled', 'done'])
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenNthCalledWith(1, fast, expect.not.stringContaining(plan.memory), expect.anything())
    expect(run).toHaveBeenNthCalledWith(2, coder, expect.stringContaining(plan.memory), expect.anything())
    expect(run).toHaveBeenNthCalledWith(2, coder, expect.stringContaining('Результат'), expect.anything())
    expect(forReview(plan)).not.toContain(plan.memory)
    expect(forReview(plan)).not.toContain('Исполнитель')
    expect(prompt(plan, { ...plan.tasks[2]!, previous: false })).not.toContain('Результат')
  })
  it('stops on model drift and never replays running work after restart', async () => {
    let plan = create()
    const run = vi.fn()
    await new Queue(plan, [coder], async next => { plan = next }, run).start()
    expect(run).not.toHaveBeenCalled()
    expect(plan.tasks.map(t => t.state)).toEqual(['failed', 'queued', 'queued'])
    plan.tasks[0]!.state = 'running'
    const recovered = restore(JSON.stringify(plan))
    expect(recovered.tasks[0]?.state).toBe('interrupted')
    expect(recovered.memory).toBe(plan.memory)
  })
  it('stops in flight without advancing, then allows a manual retry', async () => {
    let plan = create()
    const save = async (next: Plan) => { plan = next }
    const queue = new Queue(plan, models, save, async (_m, _text, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject('stop'))))
    const result = queue.start()
    await new Promise(resolve => setTimeout(resolve, 0))
    queue.stop()
    await result
    expect(plan.tasks.map(t => t.state)).toEqual(['cancelled', 'queued', 'queued'])
    plan.tasks[0]!.state = 'queued'
    await new Queue(plan, models, save, async () => 'OK').start(plan.tasks[0]!.id)
    expect(plan.tasks.map(t => t.state)).toEqual(['done', 'queued', 'queued'])
  })
  it('does not send if the checkpoint could not be saved', async () => {
    const run = vi.fn()
    const queue = new Queue(create(), models, async () => { throw Error('disk') }, run)
    await expect(queue.start()).rejects.toThrow('disk')
    expect(run).not.toHaveBeenCalled()
  })
})
