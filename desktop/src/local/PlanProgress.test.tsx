import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { Agents } from './AgentQueue'
import { MemoryProvider } from './Memory'
import { PlanProgress } from './PlanProgress'
import { prepareParallel, restore, task, type Plan } from './queue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals() })

const model = { name:'local', digest:'v' }
const view = () => <MemoryProvider project="p"><Agents project="p" models={[model]} review={()=>null}/></MemoryProvider>
const initial = ():Plan => ({
  project:'p', goal:'CSV', memory:'private note', parallelism:2, tasks:prepareParallel('CSV',[model]),
})
function running() {
  const plan=initial()
  const t=plan.tasks[0]!
  t.state='running'
  t.attempts=[{number:1,operation:'local:op',state:'running',started:1,revision:0,model}]
  return plan
}

it('observes an active plan, rechecks on wake, and never starts a model on recovery', async()=>{
  const plan=running()
  let active=true
  const calls:string[]=[]
  vi.mocked(invoke).mockImplementation((async (cmd:string,args:any)=>{
    if(cmd==='project_memory' || cmd==='shared_skills') return []
    if(cmd==='local_document' && !args.change) return {version:1,body:JSON.stringify(plan),active}
    calls.push(cmd)
    throw Error(cmd)
  }) as typeof invoke)
  render(view())
  await screen.findByText('План выполняется в другом окне')
  expect(screen.getByText('В работе')).toBeDefined()
  expect(screen.queryByText('Отменить шаг')).toBeNull()
  expect(screen.queryByLabelText('Цель работы')).toBeNull()
  const saved=restore(JSON.stringify(plan),'p',true)
  expect(saved.tasks[0]?.attempts?.[0]?.state).toBe('running')
  active=false
  fireEvent.focus(window)
  await screen.findByText('Прервано')
  expect(screen.getByText('Вернуть в очередь')).toBeDefined()
  expect(restore(JSON.stringify(plan),'p').tasks[0]?.attempts?.[0]?.state).toBe('interrupted')
  expect(calls).toEqual([])
})

it('refreshes finished results from another window without losing the saved version', async()=>{
  const plan=running()
  let version=1
  let latest=-1
  vi.mocked(invoke).mockImplementation((async (cmd:string,args:any)=>{
    if(cmd==='project_memory' || cmd==='shared_skills') return []
    if(cmd==='local_document'){
      if(args.change) latest=args.change[0]
      return {version,active:version===1,body:JSON.stringify(plan)}
    }
    throw Error(cmd)
  }) as typeof invoke)
  render(view())
  const update=await screen.findByText('Обновить очередь')
  version=4
  Object.assign(plan.tasks[0]!,{state:'done',answer:'Ответ другого окна'})
  plan.tasks[0]!.attempts![0]!.state='done'
  fireEvent.click(update)
  await screen.findByText('Ответ другого окна')
  fireEvent.click(screen.getByText('Добавить шаг'))
  await waitFor(()=>expect(latest).toBe(4))
})

it('keeps both active replies on a graceful pause, then runs only the remaining step',async()=>{
  const plan=initial()
  let body=JSON.stringify(plan)
  const replies:((s:string)=>void)[]=[]
  const calls:string[]=[]
  vi.mocked(invoke).mockImplementation((async(cmd:string,args:any)=>{
    if(cmd==='project_memory' || cmd==='shared_skills') return []
    if(cmd==='local_document') {
      if(args.change) {
        expect(args.planRun).toBe('session')
        body=args.change[1]
      }
      return {version:1,body}
    }
    calls.push(cmd)
    if(cmd==='begin_plan')return 'session'
    if(cmd==='end_plan')return
    if(cmd==='ollama_chat'){
      expect(args.planRun).toEqual(['p','session'])
      return new Promise<string>(resolve=>replies.push(resolve))
    }
    throw Error(cmd)
  }) as typeof invoke)
  render(view())
  fireEvent.click(await screen.findByText('Запустить очередь (3)'))
  await waitFor(()=>expect(replies).toHaveLength(2))
  fireEvent.click(screen.getByText('Пауза после текущих шагов'))
  await act(async()=>{replies[1]!('B');replies[0]!('A')})
  const button=await screen.findByText('Запустить очередь (1)')
  expect(calls).toEqual(['begin_plan','ollama_chat','ollama_chat','end_plan'])
  expect(body).not.toContain('session')
  expect(restore(body,'p').tasks.map(t=>t.state)).toEqual(['done','done','queued'])
  fireEvent.click(button)
  await waitFor(()=>expect(replies).toHaveLength(3))
  await act(async()=>replies[2]!('C'))
  expect(restore(body,'p').tasks.map(t=>t.answer)).toEqual(['A','B','C'])
  expect(calls.at(-1)).toBe('end_plan')
})

it('losing a reservation never sends requests or writes a running attempt',async()=>{
  const body=JSON.stringify(initial())
  const calls:string[]=[]
  vi.mocked(invoke).mockImplementation((async(cmd:string,args:any)=>{
    if(cmd==='project_memory' || cmd==='shared_skills') return []
    if(cmd==='local_document' && !args.change)return {version:3,body}
    calls.push(cmd)
    throw 'План занят'
  }) as typeof invoke)
  render(view())
  fireEvent.click(await screen.findByText('Запустить очередь (3)'))
  await screen.findByText('Загрузить сохранённую очередь')
  expect(calls).toEqual(['begin_plan'])
})

it('copies only the checked results in plan order and counts only reported Codex usage',async()=>{
  const clipboard={writeText:vi.fn().mockResolvedValue(undefined)}
  vi.stubGlobal('navigator',{...navigator,clipboard})
  const plan=initial()
  const target={provider:'codex' as const,profile:'private account',identity:'private id',version:'1',name:'test',effort:null}
  const t=task('Review','private prompt','goal',target)
  t.attempts=[{model:target,number:1,operation:'secret-op',state:'done',started:1,ended:2,tokens:42,revision:0}]
  plan.tasks=[t,...plan.tasks.slice(0,2)]
  for(const [i,step] of plan.tasks.entries())Object.assign(step,{state:'done',answer:'result '+i})
  const {container}=render(<PlanProgress plan={plan}/>)
  expect(screen.getByText(/42 токенов/)).toBeDefined()
  fireEvent.click(screen.getByText('Собрать отчёт в Markdown'))
  const choices=container.querySelectorAll('input')
  fireEvent.click(choices[2]!)
  fireEvent.click(choices[0]!)
  fireEvent.click(screen.getByText('Скопировать отчёт'))
  await screen.findByText('Отчёт скопирован')
  expect(clipboard.writeText).toHaveBeenCalledWith('## 1. Review\n\nresult 0\n\n## 3. Исполнитель\n\nresult 2')
})
