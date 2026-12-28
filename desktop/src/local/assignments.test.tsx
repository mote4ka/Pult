import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import type { Profile, Project } from '../ipc/workspace'
import type { Status } from '../features/Usage'
import { Agents } from './AgentQueue'
import { MemoryProvider } from './Memory'
import { PlanRouting } from './PlanRouting'
import { applySelection, assignLocal, propose, reassign } from './assignments'
import { suggestCodex, type PlanHost } from './CodexStep'
import { dependencies, prompt, restore, task, type Plan } from './queue'
import { defaults } from './budget'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn(),Channel:class {}}))
afterEach(()=>{cleanup();vi.resetAllMocks();vi.useRealTimers()})

const fast={name:'qwen2.5:1.5b',digest:'1'}
const coder={name:'qwen2.5-coder:7b',digest:'2'}
const reasoning={name:'deepseek-r1:8b',digest:'3'}
const models=[reasoning,coder,fast]
const profile=(id:string)=>({id,name:id,enabled:true,provider:'codex'} as Profile)
function account(left:number):Status {
  return {ready:true,identity:'login-'+left,version:'1',user:'private',space:'',plan:'plus',
    reason:'',login:null,checkedAt:1,windows:[{label:'Week',left,reset:null},{label:'5h',left:85,reset:null}],
    models:[{id:'mini',label:'Mini',efforts:[],preferred:null,default:true},
      {id:'codex',label:'Code',efforts:['low','high'],preferred:'high',default:false}]}
}
function host():PlanHost {
  return {project:{id:'p',policy:1,restricted:false,blocked:[],pinned:null} as unknown as Project,
    chat:'chat',revision:1,profiles:[profile('first'),profile('second')],
    accounts:{first:account(25),second:account(70)},refresh:vi.fn()}
}
function plan():Plan {
  const a=task('A','Сократи заголовок','Одна строка',fast)
  const b=task('B','Напиши функцию Python','Код',fast)
  const c={...task('C','Проверь ответы','Вывод',fast,true),dependsOn:[a.id,b.id]}
  return {project:'p',revision:5,goal:'CSV',memory:'private note',tasks:[a,b,c]}
}

it('routes new local steps by content and the dependency graph without using unrelated answers',()=>{
  const p=plan()
  p.tasks[1]!.answer='private answer'
  expect(assignLocal(p.tasks,models).map(t=>t.model)).toEqual([fast,coder,reasoning])
  const rows=propose(p,models,host())
  expect(rows.map(r=>r.kind)).toEqual(['General','Coding','Reasoning'])
  expect(rows.map(r=>r.target)).toEqual([fast,coder,expect.objectContaining({provider:'codex',profile:'second',effort:'high'})])
  const solo=task('Analyst','Докажи теорему','Ответ',fast)
  expect(assignLocal([solo],models)[0]!.model).toEqual(reasoning)
  expect(propose(p,[]).every(row=>!row.target)).toBe(true)
  expect(propose(p,[],host()).map(row=>row.target?.name)).toEqual(['mini','codex','codex'])
  expect(propose(p,[fast],host(),80).map(row=>row.target)).toEqual([fast,fast,fast])
})

it('uses the smallest verified quota window, respects pins and excludes unverified recipients',()=>{
  const h=host()
  h.accounts.first!.windows[0]!.left=98
  h.accounts.first!.windows[1]!.left=9
  expect(suggestCodex(h,true,0)?.model.profile).toBe('second')
  h.project.pinned='first'
  expect(suggestCodex(h,true,10)).toBeUndefined()
  expect(suggestCodex(h,true,9)?.model.profile).toBe('first')
  h.project.blocked=['first']
  expect(suggestCodex(h,true,0)).toBeUndefined()
  h.project.blocked=[]
  h.project.restricted=true
  h.project.allowed=['second']
  expect(suggestCodex(h,true,0)).toBeUndefined()
  const account=h.accounts.second!
  for (const patch of [{stale:true},{ready:false},{identity:''},{version:''},{missingCli:true},
    {inspectionFailed:true},{login:'pending'},{windows:[]},{windows:[{left:10,reset:1}]}]) {
    const invalid={...host(),profiles:[profile('second')],accounts:{second:{...account,...patch} as Status}}
    expect(suggestCodex(invalid,true,0)).toBeUndefined()
  }
  expect(suggestCodex({...host(),chat:undefined},true,20)).toBeUndefined()
})

it('respects local-only plans and stops suggestions at the time or token threshold',()=>{
  const p=plan()
  const h=host()
  const local=()=>propose(p,models,h).map(r=>r.target)
  p.limits={...defaults,localOnly:true}
  expect(local()).toEqual([fast,coder,reasoning])
  p.limits={...defaults,tokens:10}
  p.spent={tokens:10,unknown:0,elapsed:0}
  expect(local()).toEqual([fast,coder,reasoning])
  p.spent={tokens:0,unknown:1,elapsed:0}
  expect(local()).toEqual([fast,coder,reasoning])
  p.limits={...defaults,seconds:10}
  p.spent.elapsed=10_000
  expect(local()).toEqual([undefined,undefined,undefined])
  expect(propose({...plan(),project:'other'},[],h).every(row=>!row.target)).toBe(true)
})

it('rejects the whole preview if a model, account, permission, or quota changes',()=>{
  const p=plan()
  const h=host()
  const selected=propose(p,models,h).slice(1)
  const changed=[fast,{...coder,digest:'replacement'},reasoning]
  expect(applySelection(p,selected,propose(p,changed,h))).toBeUndefined()
  for(const patch of [{identity:'new'},{version:'new'},{windows:[]}]){
    const other=host()
    Object.assign(other.accounts.second!,patch)
    expect(applySelection(p,selected,propose(p,models,other))).toBeUndefined()
  }
  h.project.blocked=['second']
  expect(applySelection(p,selected,propose(p,models,h))).toBeUndefined()
  expect(p.tasks.map(t=>t.model)).toEqual([fast,fast,fast])
})

it('keeps states, attempts and dependencies but clears all context permissions on replacement',()=>{
  const p=plan()
  const [a,b,c]=p.tasks
  a!.state='done'
  a!.answer='private A'
  b!.state='interrupted'
  c!.memory=true
  c!.records=[{id:'record',version:'old'}]
  c!.attempts=[{operation:'old',number:1,revision:1,started:1,state:'cancelled',model:fast}]
  const rows=propose(p,models)
  expect(rows).toHaveLength(1)
  const tasks=applySelection(p,rows,rows)!
  expect(tasks[0]).toBe(a)
  expect(tasks[1]).toBe(b)
  expect(tasks[2]).toMatchObject({model:reasoning,attempts:c!.attempts,previous:false,memory:false})
  expect(tasks[2]?.records).toBeUndefined()
  expect(dependencies({...p,tasks},tasks[2]!)).toEqual([a,b])
  expect(prompt({...p,tasks},tasks[2]!)).not.toContain('private')
  const manual=reassign(p,c!,coder,true)
  const stored=restore(JSON.stringify({...p,tasks:[a,b,manual]}),'p')
  expect(stored.tasks[2]?.manualModel).toBe(true)
  expect(()=>restore(JSON.stringify({...p,tasks:[{...a,manualModel:'bad'}]}),'p')).toThrow()
})

it('persists just the checked assignments in one revision without a single model call',async()=>{
  const p=plan()
  const h=host()
  let doc={version:0,body:JSON.stringify(p)}
  const extra:string[]=[]
  vi.mocked(invoke).mockImplementation((async(cmd:string,args:any)=>{
    if(cmd==='project_memory' || cmd==='shared_skills') return []
    if(cmd==='local_document') {
      if(args.change) doc={version:doc.version+1,body:args.change[1]}
      return doc
    }
    extra.push(cmd)
  }) as typeof invoke)
  const page=()=> <MemoryProvider project="p"><Agents project="p" models={models} host={h} review={()=>null}/></MemoryProvider>
  const view=render(page())
  fireEvent.click(await screen.findByText('Подобрать исполнителей'))
  expect(screen.queryByText(/Остаток 70%/)).toBeNull()
  fireEvent.click(screen.getByLabelText('Предлагать Codex'))
  expect(screen.getByText('Остаток 70%')).toBeDefined()
  expect((screen.getByLabelText('Изменить исполнителя шага 3') as HTMLInputElement).checked).toBe(false)
  fireEvent.click(screen.getByLabelText('Изменить исполнителя шага 3'))
  expect(screen.getByText(/выберите ответы и память заново/)).toBeDefined()
  fireEvent.click(screen.getByText('Применить замены (2)'))
  await waitFor(()=>expect(doc.version).toBe(1))
  const saved=restore(doc.body,'p')
  expect(saved.revision).toBe(6)
  expect(saved.tasks.map(t=>t.model.name)).toEqual([fast.name,coder.name,'codex'])
  expect(saved.tasks[2]!.model).toEqual({provider:'codex',profile:'second',identity:'login-70',name:'codex',version:'1',effort:'high'})
  view.unmount()
  render(page())
  await screen.findByText('Подобрать исполнителей')
  expect((screen.getByLabelText('Исполнитель шага 3') as HTMLSelectElement).value).toBe('codex:second')
  expect(extra).toEqual([])
  expect(h.refresh).not.toHaveBeenCalled()
})

it('keeps manual choices unchecked and expires a visible offer before applying it',()=>{
  const p=plan()
  p.tasks[1]!.manualModel=true
  const h=host()
  const apply=vi.fn()
  const panel=()=> <PlanRouting plan={p} host={h} models={models} apply={apply}/>
  const view=render(panel())
  fireEvent.click(screen.getByText('Подобрать исполнителей'))
  fireEvent.click(screen.getByLabelText('Предлагать Codex'))
  expect((screen.getByLabelText('Изменить исполнителя шага 2') as HTMLInputElement).checked).toBe(false)
  fireEvent.click(screen.getByLabelText('Изменить исполнителя шага 3'))
  h.accounts.second!.identity='changed'
  view.rerender(panel())
  fireEvent.click(screen.getByText('Применить замены (1)'))
  expect(screen.getByRole('alert').textContent).toContain('Обновите подбор')
  expect(apply).not.toHaveBeenCalled()
})

it('rechecks the selected quota floor even when the pinned account is unchanged',()=>{
  const p=plan()
  const h=host()
  h.project.pinned='second'
  const apply=vi.fn()
  const panel=()=> <PlanRouting plan={p} host={h} models={models} apply={apply}/>
  const view=render(panel())
  fireEvent.click(screen.getByText('Подобрать исполнителей'))
  fireEvent.click(screen.getByLabelText('Предлагать Codex'))
  fireEvent.change(screen.getByLabelText('Минимальный остаток квоты'),{target:{value:'60'}})
  fireEvent.click(screen.getByLabelText('Изменить исполнителя шага 3'))
  h.accounts.second!.windows[0]!.left=59
  view.rerender(panel())
  fireEvent.click(screen.getByText('Применить замены (2)'))
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Обновить подбор'))
  expect(screen.queryByText('Остаток 70%')).toBeNull()
  fireEvent.click(screen.getByLabelText('Изменить исполнителя шага 3'))
  fireEvent.click(screen.getByText('Применить замены (2)'))
  expect(apply.mock.calls[0]![0].map((t:{model:unknown})=>t.model)).toEqual([fast,coder,reasoning])
})
