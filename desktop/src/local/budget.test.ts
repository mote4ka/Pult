import { describe, expect, it, vi } from 'vitest'
import { blockedByBudget, defaults, localProfiles, usage } from './budget'
import { Queue, restore, task, type Plan } from './queue'

const remote={provider:'codex' as const,profile:'a',identity:'u',version:'1',name:'gpt',effort:null}
const local={name:'qwen',digest:'1'}
const step=()=>task('Agent','input','out',remote)
function plan():Plan {return {project:'p',goal:'test',memory:'',tasks:[step()],limits:{...defaults,tokens:10}}}

describe('plan budget',()=>{
  it('refuses cloud even after confirmation under the local-only policy',async()=>{
    const p=plan()
    p.limits!.localOnly=true
    const cloud=vi.fn(), save=vi.fn()
    await new Queue(p,[],save,vi.fn()).start(p.tasks[0]!.id,cloud)
    expect(save).not.toHaveBeenCalled()
    expect(cloud).not.toHaveBeenCalled()
    expect(blockedByBudget(p,local)).toBe('')
  })
  it('checkpoints an unknown debit, then accounts for a response even over threshold',async()=>{
    let p=plan()
    const snapshots:Plan[]=[]
    await new Queue(p,[],async next=>{snapshots.push(next);p=next},vi.fn()).start(p.tasks[0]!.id,async()=>({answer:'ok',tokens:12}))
    const crashed=restore(JSON.stringify(snapshots[0]),'p')
    expect(usage(crashed).unknown).toBe(1)
    expect(blockedByBudget(crashed,remote)).toContain('неизвестен')
    expect(usage(p)).toMatchObject({tokens:12,unknown:0})
    p=restore(JSON.stringify({...p,tasks:[step()]}),'p')
    const cloud=vi.fn()
    await new Queue(p,[],vi.fn(),vi.fn()).start(p.tasks[0]!.id,cloud)
    expect(cloud).not.toHaveBeenCalled()
    expect(blockedByBudget(p,local)).toBe('')
  })
  it('pauses only cloud attempts with a missing token count and a threshold',async()=>{
    let p=plan()
    await new Queue(p,[],async next=>{p=next},vi.fn()).start(p.tasks[0]!.id,async()=>({answer:'ok'}))
    expect(usage({...p,spent:undefined}).unknown).toBe(1)
    expect(blockedByBudget(p,remote)).toContain('неизвестен')
    expect(blockedByBudget({...p,limits:defaults},remote)).toBe('')
  })
  it('counts shared wall time once, aborts both workers and keeps later work queued',async()=>{
    vi.useFakeTimers()
    try {
      let p={...plan(),tasks:Array.from({length:3},()=>task('a','i','o',local)),limits:{...defaults,seconds:1},parallelism:2} as Plan
      const run=vi.fn((_m:unknown,_t:unknown,signal:AbortSignal)=>new Promise<string>((_,reject)=>signal.addEventListener('abort',()=>reject('abort'))))
      const queue=new Queue(p,[local],async next=>{p=next},run).start()
      await vi.advanceTimersByTimeAsync(1000)
      await queue
      expect(p.tasks.map(t=>t.state)).toEqual(['interrupted','interrupted','queued'])
      expect(usage(p).elapsed).toBe(1000)
      await new Queue(p,[local],vi.fn(),run).start()
      expect(run).toHaveBeenCalledTimes(2)
    }finally{vi.useRealTimers()}
  })
  it('validates stored limits and suggests only installed models',()=>{
    for(const limits of [{...defaults,seconds:-1},{...defaults,tokens:2.4},{...defaults,localOnly:1}])
      expect(()=>restore(JSON.stringify({...plan(),limits}))).toThrow()
    const reasoning={name:'deepseek-r1:8b',digest:'2'}
    expect(localProfiles([reasoning,local])).toEqual({General:local,Reasoning:reasoning})
    expect(localProfiles([local]).Reasoning).toBeUndefined()
  })
})
