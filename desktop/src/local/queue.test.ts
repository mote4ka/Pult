import { describe, expect, it, vi } from 'vitest'
import { forReview, prepare, prepareParallel, prompt, Queue, restore, type Plan } from './queue'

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
    expect(run).toHaveBeenNthCalledWith(1, fast, expect.not.stringContaining(plan.memory), expect.anything(), plan.tasks[0]!.id, plan.tasks[0]!.attempts?.[0]?.operation)
    expect(run).toHaveBeenNthCalledWith(2, coder, expect.stringContaining(plan.memory), expect.anything(), plan.tasks[2]!.id, plan.tasks[2]!.attempts?.[0]?.operation)
    expect(run).toHaveBeenNthCalledWith(2, coder, expect.stringContaining('Результат'), expect.anything(), plan.tasks[2]!.id, plan.tasks[2]!.attempts?.[0]?.operation)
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

function pair(): Plan {
  return { goal:'Сверить', memory:'', parallelism:2, tasks:prepareParallel('Сверить',models) }
}

describe('parallel local plans', () => {
  it('overlaps two workers, checkpoints both replies, then joins them once in plan order', async () => {
    let plan = pair()
    const [a,b,c] = plan.tasks.map(t => t.id) as [string,string,string]
    const finish = new Map<string,(reply:string)=>void>()
    const seen: string[] = []
    const writes: string[][] = []
    const queue = new Queue(plan,models,async p => {
      plan = p
      writes.push(p.tasks.map(t => t.state))
    }, async (_model,text,_signal,id) => {
      seen.push(id)
      if (id === c) {
        expect(plan.tasks.map(t=>t.state)).toEqual(['done','done','running'])
        expect(text.indexOf('first answer')).toBeGreaterThan(-1)
        expect(text.indexOf('second answer')).toBeGreaterThan(text.indexOf('first answer'))
        return 'joined'
      }
      return new Promise<string>(resolve=>finish.set(id,resolve))
    })
    const run = queue.start()
    await vi.waitFor(()=>expect(finish.size).toBe(2))
    finish.get(b)!('second answer')
    await vi.waitFor(()=>expect(plan.tasks[1]?.state).toBe('done'))
    expect(seen).toEqual([a,b])
    finish.get(a)!('first answer')
    await run
    await queue.start()
    expect(seen).toEqual([a,b,c])
    expect(plan.tasks[2]?.answer).toBe('joined')
    expect(writes).toContainEqual(['done','done','queued'])
    const restored = restore(JSON.stringify(plan))
    const replay = vi.fn()
    await new Queue(restored,models,async()=>{},replay).start()
    expect(replay).not.toHaveBeenCalled()
  })

  it('keeps a cancelled dependency blocked even on manual launch and resumes without repeating a sibling', async () => {
    let plan = pair()
    const first = plan.tasks[0]!.id, last = plan.tasks[2]!.id
    let abortable = false
    const save = async (p:Plan) => { plan=p }
    const queue = new Queue(plan,models,save,async (_model,_text,signal,id) => {
      if (id !== first) return 'saved sibling'
      return new Promise<string>((_ok,no) => {
        signal.addEventListener('abort',()=>no('stop'))
        abortable=true
      })
    })
    const run = queue.start()
    await vi.waitFor(()=>expect(abortable).toBe(true))
    queue.cancel(first)
    await run
    expect(plan.tasks.map(t=>t.state)).toEqual(['cancelled','done','queued'])
    const rerun = vi.fn(async()=> 'result')
    await new Queue(plan,models,save,rerun).start(last)
    expect(rerun).not.toHaveBeenCalled()
    plan.tasks[0]!.state='queued'
    await new Queue(plan,models,save,rerun).start()
    expect(rerun).toHaveBeenCalledTimes(2)
    expect(plan.tasks[1]!.answer).toBe('saved sibling')
  })

  it('waits without sharing, shares only chosen replies and never leaks unrelated context', async () => {
    const plan = pair()
    const [a,b,c] = plan.tasks
    Object.assign(a!,{state:'done',answer:'secret'})
    Object.assign(b!,{state:'done',answer:'approved'})
    c!.previous = false
    expect(prompt(plan,c!)).not.toMatch(/secret|approved/)
    c!.dependsOn=[b!.id]
    c!.previous = true
    expect(prompt(plan,c!)).toContain('approved')
    expect(prompt(plan,c!)).not.toContain('secret')
  })

  it('refills a freed slot without waiting for another long task, respecting the limit', async () => {
    let plan = pair()
    plan.tasks.push({...plan.tasks[0]!,id:'more'})
    const hold = new Map<string,()=>void>()
    let peak=0
    const queue = new Queue(plan,models,async p=>{plan=p},async (_model,_text,_signal,id)=>{
      await new Promise<void>(done=>{
        hold.set(id,()=>{hold.delete(id);done()})
        peak=Math.max(peak,hold.size)
      })
      return 'ok'
    })
    const done = queue.start()
    await vi.waitFor(()=>expect(hold.size).toBe(2))
    hold.get(plan.tasks[0]!.id)!()
    await vi.waitFor(()=>expect(hold.has('more')).toBe(true))
    hold.get(plan.tasks[1]!.id)!()
    await vi.waitFor(()=>expect(hold.has(plan.tasks[2]!.id)).toBe(true))
    hold.forEach(release=>release())
    await done
    expect(peak).toBe(2)
    expect(plan.tasks.every(t=>t.state==='done')).toBe(true)
  })

  it('serializes snapshots and stops both workers after a failed disk write', async () => {
    let saves=0, aborted=0
    const run = vi.fn(async (_m: unknown,_text:string,signal:AbortSignal) => new Promise<string>((_res,rej)=>{
      signal.addEventListener('abort',()=>{aborted++;rej('closed')})
    }))
    const queue=new Queue(pair(),models,async ()=>{
      if (++saves === 2) throw Error('disk')
    },run)
    await expect(queue.start()).rejects.toThrow('disk')
    expect(run).toHaveBeenCalledTimes(1)
    expect(aborted).toBe(1)
    expect(saves).toBe(2)
  })

  it('interrupts all in-flight tasks on restore and rejects corrupt limits and dependencies', () => {
    const plan=pair()
    plan.tasks[0]!.state=plan.tasks[1]!.state='running'
    expect(restore(JSON.stringify(plan)).tasks.map(t=>t.state)).toEqual(['interrupted','interrupted','queued'])
    for (const parallelism of [0,1.1,5,'2']) expect(()=>restore(JSON.stringify({...plan,parallelism}))).toThrow()
    for (const deps of [[plan.tasks[1]!.id],[plan.tasks[0]!.id],['unknown'],[null],{}]) {
      expect(()=>restore(JSON.stringify({...plan,tasks:[{...plan.tasks[0],dependsOn:deps},...plan.tasks.slice(1)]}))).toThrow()
    }
  })
})

describe('attempt checkpoints', () => {
  it('records the actual operation and recipient before send and does not replay a lost response', async()=>{
    const source = {...pair(),project:'p',revision:7}
    let saved:Plan=source
    const sent:string[]=[]
    const run = vi.fn(async (_m:unknown,_input:string,_signal:AbortSignal,id:string,operation:string)=>{
      const step=saved.tasks.find(t=>t.id===id)!
      expect(step.attempts?.at(-1)).toMatchObject({operation,revision:7,model:step.model,state:'running',number:1})
      sent.push(operation)
      return 'OK'
    })
    let last=''
    await new Queue(source,models,async next=>{
      saved=next
      if (next.tasks[0]?.state==='done' && next.tasks[1]?.state==='running') last=JSON.stringify(next)
    },run).start()
    expect(new Set(sent).size).toBe(3)
    const recovered=restore(last,'p')
    expect(recovered.tasks.map(t=>t.state)).toEqual(['done','interrupted','queued'])
    expect(recovered.tasks[1]?.attempts?.[0]?.state).toBe('interrupted')
    const retry=vi.fn(async()=> 'manually resumed')
    const save=async (next:Plan)=>{saved=next}
    await new Queue(recovered,models,save,retry).start()
    expect(retry).not.toHaveBeenCalled()
    recovered.tasks[1]!.state='queued'
    await new Queue(recovered,models,save,retry).start()
    expect(retry).toHaveBeenCalledTimes(2)
    expect(saved.tasks.map(t=>t.attempts?.length)).toEqual([1,2,1])
    const attempts=saved.tasks[1]!.attempts!
    expect(attempts.map(a=>[a.number,a.state])).toEqual([[1,'interrupted'],[2,'done']])
    expect(attempts[1]!.operation).not.toBe(attempts[0]!.operation)
  })

  it('two windows with the same revision cannot both send after a compare-and-swap conflict', async()=>{
    const plan=create()
    let version=0
    const send=vi.fn(async()=> 'ok')
    function windowQueue() {
      let expected=0
      return new Queue(plan,models,async ()=>{
        if(expected!==version) throw Error('stale')
        expected=++version
      },send)
    }
    const a=windowQueue(),b=windowQueue()
    const result=await Promise.allSettled([a.start(),b.start()])
    expect(result.map(r=>r.status).sort()).toEqual(['fulfilled','rejected'])
    expect(send).toHaveBeenCalledTimes(3)
  })
})
