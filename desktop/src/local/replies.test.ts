import { expect, it } from 'vitest'
import { journal } from './PlanJournal'
import { correct } from './StepChecks'
import { draftOf } from './transfer'
import { prompt, Queue, replySelection, replySources, restore, task, waitingFor, type Plan } from './queue'

const model={name:'private model',digest:'private checksum'}
const make=()=>{
  const a=task('private A','private input','private goal',model)
  const b=task('private B','private input','private goal',model)
  const c={...task('private C','private input','private goal',model),...replySelection([a.id,b.id],[a.id])}
  const plan:Plan={project:'private project',tasks:[a,b,c],goal:'private goal',memory:'private note'}
  return {a,b,c,plan}
}

it('keeps waiting for an excluded source and respects plan order when forming a local prompt',async()=>{
  const {a,b,c,plan}=make()
  a.state='done'
  a.answer='A answer'
  expect(waitingFor(plan,c)).toEqual([b])
  expect(replySources(plan,c)).toEqual([a])
  const calls:string[]=[]
  let latest=plan
  await new Queue(plan,[model],async p=>{latest=p},async (_model,text)=>{
    calls.push(text)
    return 'B answer'
  }).start()
  expect(calls).toHaveLength(2)
  expect(calls[1]).toContain('A answer')
  expect(calls[1]).not.toContain('B answer')
  expect(latest.tasks[2]?.attempts?.[0]?.replySteps).toEqual([1])
  expect(draftOf(plan).steps[2]).toEqual({role:c.role,input:c.input,expected:c.expected,wait:[0,1]})
  const fixed=correct(plan.tasks,c,{passed:false,file:'app.py',attempt:1,detail:'failed',tests:'assert False'})
  expect(fixed[2]?.shareFrom).toBeUndefined()
  expect(prompt({...plan,tasks:fixed},fixed[2]!)).not.toContain('A answer')
})

it('refuses invalid or ambiguous transfers, and keeps legacy all-or-none plans readable',()=>{
  const {a,b,c,plan}=make()
  for(const patch of [{shareFrom:['missing']},{shareFrom:[a.id,a.id]},{shareFrom:null},
    {previous:true},{dependsOn:undefined},{dependsOn:[b.id]},{shareFrom:[c.id]}]) {
    expect(()=>restore(JSON.stringify({...plan,tasks:[a,b,{...c,...patch}]}),'private project')).toThrow()
  }
  for(const previous of [true,false]){
    const old=restore(JSON.stringify({...plan,tasks:[a,b,{...c,shareFrom:undefined,previous}]}),'private project')
    expect(replySources(old,old.tasks[2]!)).toHaveLength(previous?2:0)
  }
  expect(replySelection([b.id],[a.id])).toEqual({dependsOn:[b.id],previous:false,shareFrom:undefined})
})

it('exports only diagnostic metadata and distinguishes unknown tokens from reported zero',()=>{
  const {a,b,c,plan}=make()
  const cloud={provider:'codex' as const,profile:'private account',name:'private model',version:'private version',identity:'private hash',effort:null}
  const base={operation:'private operation',model:cloud,state:'done' as const,number:1,revision:0,started:123456789}
  a.attempts=[base]
  b.attempts=[{...base,tokens:0,replySteps:[],ended:123456799}]
  c.answer='private result'
  c.error='private diagnostic'
  c.checks=[{passed:false,attempt:1,file:'private path',detail:'private traceback',tests:'private test'}]
  const text=journal(plan)
  expect(text).not.toContain('private')
  expect(text).not.toContain(a.id)
  expect(text).not.toContain('123456789')
  const steps=JSON.parse(text).steps
  expect(steps[0].attempts[0]).toMatchObject({tokens:null,durationMs:null,replySteps:null})
  expect(steps[1].attempts[0]).toMatchObject({tokens:0,durationMs:10,replySteps:[]})
  expect(steps[2]).toMatchObject({selectedReplies:[1],waitsFor:[1,2],checks:[{passed:false,attempt:1}]})
})
