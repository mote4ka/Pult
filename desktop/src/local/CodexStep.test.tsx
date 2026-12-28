import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import type { Status } from '../features/Usage'
import type { Profile, Project } from '../ipc/workspace'
import { saveLink } from '../features/webLinks'
import { Agents } from './AgentQueue'
import { MemoryProvider } from './Memory'
import { destination, sendStep, type PlanHost } from './CodexStep'
import { Queue, restore, task, type CodexModel, type Plan } from './queue'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn(),Channel:class {}}))
afterEach(()=>{ cleanup(); vi.resetAllMocks(); localStorage.clear() })

const local = {name:'qwen',digest:'abc'}
const target:CodexModel={provider:'codex',name:'gpt',effort:'low',profile:'a',version:'1',identity:'hash'}
const account:Status = {ready:true,identity:'hash',version:'1',user:'Test account',space:'',plan:'plus',
  login:null,reason:'',checkedAt:1,windows:[{label:'Week',left:65,reset:null}],
  models:[{id:'gpt',label:'Code',preferred:'low',efforts:['low','high'],default:true}]}
const host:PlanHost={project:{id:'p',policy:1,restricted:false,blocked:[],folder:null} as unknown as Project,
  profiles:[{id:'a',name:'Рабочий',provider:'codex',enabled:true}] as Profile[], revision:4,chat:'c',
  accounts:{a:account},refresh:vi.fn()}
const page=(h=host,models=[local])=><MemoryProvider project="p"><Agents project="p" host={h} models={models} review={()=>null}/></MemoryProvider>

function setup(plan:Plan) {
  let doc={version:0,body:JSON.stringify(plan)}
  const calls:string[]=[]
  vi.mocked(invoke).mockImplementation((async(cmd:string,args:any)=>{
    if(cmd==='shared_skills')return []
    if(cmd==='project_memory') return [{id:'one',version:'v',decision:'chosen',author:'User',source:'docs',updated:1}]
    if (cmd === 'begin_plan') return 'plan-token'
    if (cmd === 'end_plan') return
    if(cmd==='local_document'){
      if(args.change){
        if(args.change[0]!==doc.version) throw 'stale'
        doc={version:doc.version+1,body:args.change[1]}
      }
      return doc
    }
    calls.push(cmd)
    if(cmd==='ollama_chat')return 'local result'
    if(cmd==='approve_consultation')return 'one-time'
    if(cmd==='consult'){
      const step=JSON.parse(doc.body).tasks.find((t:{id:string})=>t.id===args.plan.id)
      expect(step.attempts.at(-1)).toMatchObject({operation:args.request.operation,state:'running',model:target})
      args.stream.onmessage({kind:'tokens',value:42})
      return 'cloud result'
    }
    throw Error(cmd)
  }) as typeof invoke)
  return {calls,read:()=>restore(doc.body,'p'),body:()=>doc.body}
}

it('pauses at a Codex dependency and only sends reviewed text once, then saves its result for a local successor',async()=>{
  const first=task('Analyst','local private input','suggest',local)
  const check={...task('Reviewer','check','report',target,true),dependsOn:[first.id],records:[{id:'one',version:'v'}]}
  const final={...task('Editor','summarize','summary',local,true),dependsOn:[check.id]}
  const {calls,read,body}=setup({revision:7,project:'p',tasks:[first,check,final],goal:'unshared goal',memory:'secret note'})
  const view=render(page())
  fireEvent.click(await screen.findByText('Запустить очередь (2)'))
  const review=await screen.findByText('Проверить отправку в Codex')
  expect(calls).toEqual(['ollama_chat'])
  fireEvent.click(review)
  const preview=screen.getByLabelText('Подтверждение шага Codex').querySelector('.memory-preview')!.textContent
  expect(preview).toContain('local result')
  expect(preview).toContain('chosen')
  expect(preview).not.toMatch(/secret note|local private input|unshared goal/)
  expect(calls).toEqual(['ollama_chat'])
  fireEvent.click(screen.getByText('Подтвердить и отправить в Codex'))
  await screen.findByText('Готово 2 из 3')
  expect(calls).toEqual(['ollama_chat','approve_consultation','consult'])
  const args=vi.mocked(invoke).mock.calls.find(([cmd])=>cmd==='consult')![1] as any
  expect(args.request).toMatchObject({chat:'c',project:'p',revision:4,profile:'a',identity:'hash',
    generation:{model:'gpt',effort:'low'},fresh:true,context:preview,approval:'one-time'})
  expect(args.request.operation).toMatch(/^[a-f0-9-]{36}$/)
  expect(args.plan).toEqual({id:check.id,revision:7})
  expect(args.planRun).toBe('plan-token')
  expect(body()).not.toContain('plan-token')
  expect(invoke).toHaveBeenCalledWith('approve_consultation',{review:expect.objectContaining({
    context:preview,memory:{project:'p',model:'gpt',records:check.records}
  })})
  expect(read().tasks[1]?.attempts?.[0]).toMatchObject({tokens:42,model:target,state:'done'})
  expect(body()).not.toMatch(/one-time|Test account|chosen/)
  view.unmount()
  render(page())
  fireEvent.click(await screen.findByText('Запустить очередь (1)'))
  await screen.findByText('Готово 3 из 3')
  expect(calls.filter(cmd=>cmd==='consult')).toHaveLength(1)
  const last=vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='ollama_chat').at(-1)![1] as any
  expect(last.messages[0].content).toContain('cloud result')
  expect(last.messages[0].content).not.toContain('local result')
})

it('waits for two results, previews one, and sends only the selected reply to Codex after a reload',async()=>{
  const first={...task('Analysis','first','report',local),state:'done' as const,answer:'share this result'}
  const second={...task('Private','second','report',local),state:'done' as const,answer:'excluded result'}
  const third={...task('Review','check','report',target,true),dependsOn:[first.id,second.id]}
  const {read,calls}=setup({revision:2,project:'p',tasks:[first,second,third],goal:'goal',memory:''})
  const view=render(page())
  fireEvent.click(await screen.findByText('Проверить отправку в Codex'))
  fireEvent.click(screen.getByLabelText('Передать шагу 3 ответ шага 2'))
  expect(screen.queryByText('Подтвердить и отправить в Codex')).toBeNull()
  await waitFor(()=>expect(read().tasks[2]?.shareFrom).toEqual([first.id]))
  expect(read().tasks[2]).toMatchObject({previous:false,dependsOn:[first.id,second.id]})
  view.unmount()
  render(page())
  fireEvent.click(await screen.findByText('Проверить отправку в Codex'))
  const context=screen.getByLabelText('Подтверждение шага Codex').querySelector('.memory-preview')!.textContent
  expect(context).toContain(first.answer)
  expect(context).not.toContain(second.answer)
  expect(calls).toEqual([])
  fireEvent.click(screen.getByText('Подтвердить и отправить в Codex'))
  await screen.findByText('Готово 3 из 3')
  const request=vi.mocked(invoke).mock.calls.find(([cmd])=>cmd==='consult')![1] as any
  expect(request.request.context).toBe(context)
  expect(read().tasks[2]?.attempts?.[0]?.replySteps).toEqual([1])
})

it('clears partial sharing when the recipient changes while keeping the wait list',async()=>{
  const first=task('A','first','report',local)
  const second=task('B','second','report',local)
  const third={...task('C','check','report',local),dependsOn:[first.id,second.id],shareFrom:[second.id]}
  const {read}=setup({project:'p',tasks:[first,second,third],goal:'goal',memory:''})
  render(page())
  fireEvent.change(await screen.findByLabelText('Исполнитель шага 3'),{target:{value:'codex:a'}})
  await waitFor(()=>expect(read().tasks[2]?.model.provider).toBe('codex'))
  expect(read().tasks[2]?.shareFrom).toBeUndefined()
  expect(read().tasks[2]).toMatchObject({previous:false,dependsOn:[first.id,second.id]})
})

it('allows a manual step without an Ollama installation, shows the Web binding and resets confirmation on edits',async()=>{
  saveLink(undefined,'p',3,{profile:'a',identity:'hash'})
  const {calls}=setup({goal:'Goal',memory:'',tasks:[]})
  const view=render(page(host,[]))
  fireEvent.click(await screen.findByText('Вручную'))
  expect(screen.getByText('Рабочий · Web 3')).toBeDefined()
  fireEvent.change(screen.getByLabelText('Исполнитель шага 1'),{target:{value:'codex:a'}})
  fireEvent.change(screen.getByLabelText('Ожидаемый результат'),{target:{value:'Report'}})
  fireEvent.click(screen.getByText('Проверить отправку в Codex'))
  fireEvent.change(screen.getByLabelText('Входные данные'),{target:{value:'Edited'}})
  expect(screen.queryByText('Подтвердить и отправить в Codex')).toBeNull()
  fireEvent.click(screen.getByText('Проверить отправку в Codex'))
  view.rerender(page({...host,accounts:{a:{...account,identity:'other'}}},[]))
  expect(screen.getByText(/Профиль, доступ/)).toBeDefined()
  view.rerender(page(host,[]))
  expect(screen.queryByText('Подтвердить и отправить в Codex')).toBeNull()
  expect(calls).toEqual([])
})

it('rejects stale accounts, revoked transfers, unavailable models and unknown quotas',()=>{
  expect(destination(host,target)).toBeDefined()
  for(const patch of [{identity:'another'},{version:'2'},{stale:true},{windows:[]},{missingCli:true},
    {models:[]},{windows:[{label:'week',left:0,reset:null}]},{windows:[{label:'week',left:100,reset:1}]}]){
    expect(destination({...host,accounts:{a:{...account,...patch}}},target)).toBeUndefined()
  }
  expect(destination({...host,project:{...host.project,blocked:['a']}},target)).toBeUndefined()
  expect(destination({...host,project:{...host.project,restricted:true,allowed:[]}},target)).toBeUndefined()
  expect(destination({...host,profiles:[{...host.profiles[0]!,enabled:false}]},target)).toBeUndefined()
  expect(destination(host,{...target,effort:'other'})).toBeUndefined()
})

it('checks the live account again after obtaining consent and forwards cancellation only to the same operation',async()=>{
  const controller=new AbortController()
  let latest=host
  const send=()=>sendStep(host,()=>latest,target,{id:'t',revision:2},'operation','reviewed',undefined,controller.signal,vi.fn())
  vi.mocked(invoke).mockImplementationOnce((async()=>{
    latest={...host,accounts:{a:{...account,identity:'changed'}}}
    return 'token'
  }) as typeof invoke)
  await expect(send()).rejects.toMatch(/получателя/)
  expect(invoke).not.toHaveBeenCalledWith('consult',expect.anything())
  latest=host
  let finish!:(value:string)=>void
  vi.mocked(invoke).mockResolvedValueOnce('token').mockImplementationOnce((()=>new Promise<string>(resolve=>{finish=resolve})) as typeof invoke).mockResolvedValueOnce(null)
  const job=send()
  await waitFor(()=>expect(finish).toBeDefined())
  await act(async()=>controller.abort())
  expect(invoke).toHaveBeenCalledWith('cancel_turn',{operation:'operation'})
  finish('late')
  await expect(job).rejects.toThrow()
})

it('never promotes a stored Codex target to an automatic send, even after failure or restored approval flags',async()=>{
  const t={...task('Agent','task','answer',target),approved:true}
  const plan=restore(JSON.stringify({tasks:[t],project:'p'}),'p')
  const run=vi.fn(),cloud=vi.fn(),save=vi.fn()
  await new Queue(plan,[local],save,run).start(undefined,cloud)
  await new Queue(plan,[local],save,run).start(t.id)
  expect(save).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  expect(cloud).not.toHaveBeenCalled()
  await expect(new Queue(plan,[],async()=>{throw Error('stale')},run).start(t.id,cloud)).rejects.toThrow('stale')
  expect(cloud).not.toHaveBeenCalled()
  for(const invalid of [{...target,identity:''},{...target,provider:'unknown'},{...target,profile:null}]){
    expect(()=>restore(JSON.stringify({...plan,tasks:[{...t,model:invalid}]}),'p')).toThrow()
  }
})

it('shares the latest project memory with the entire queue after one review, without copying it to the plan',async()=>{
  const first=task('Analyst','spec','draft',local)
  const second={...task('Editor','edit','report',local),dependsOn:[first.id]}
  const {read,body,calls}=setup({project:'p',goal:'work',memory:'project rules',tasks:[first,second]})
  const view=render(page())
  const toggle=await screen.findByLabelText('Общая память для всех шагов')
  expect((toggle as HTMLInputElement).checked).toBe(false)
  fireEvent.click(toggle)
  await waitFor(()=>expect(read().sharedMemory).toBe(true))
  view.unmount()
  render(page())
  await screen.findByText('Проверить память и запустить')
  expect(screen.queryByText(/Выбрать решения/)).toBeNull()
  const entries=Array.from({length:13},(_,n)=>({
    id:String(n),version:'v2',author:'Web 1',source:'Итог',decision:'entry-'+n+'!',
  }))
  vi.mocked(invoke).mockResolvedValueOnce(entries)
  fireEvent.click(screen.getByText('Проверить память и запустить'))
  const start=await screen.findByText('Подтвердить и запустить очередь')
  const reviews=Array.from(document.querySelectorAll('.memory-preview'),el=>el.textContent)
  expect(reviews).toHaveLength(2)
  for(const review of reviews){
    expect(review).toContain('project rules')
    expect(review).toContain('[Итог · Web 1]\nentry-12!')
    expect(review).not.toContain('chosen')
  }
  expect(calls).toEqual([])
  fireEvent.click(start)
  await screen.findByText('Готово 2 из 2')
  const requests=vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='ollama_chat')
  expect(requests).toHaveLength(2)
  requests.forEach(([,args],i)=>expect(args).toMatchObject({
    messages:[{role:'user',content:reviews[i]}],
    memory:{all:true,project:'p',model:local.name,records:entries.map(({id,version})=>({id,version}))},
  }))
  expect(body()).not.toMatch(/entry-|"records"/)
  expect(read().tasks[1]?.attempts?.[0]?.replySteps).toEqual([])
  fireEvent.click(screen.getByText('Новый план'))
  fireEvent.click(screen.getByText('Удалить план и ответы'))
  await waitFor(()=>expect(read().sharedMemory).toBeUndefined())
})

it('refreshes shared memory before sending to Codex and invalidates review when the library changes',async()=>{
  const {calls}=setup({project:'p',goal:'work',sharedMemory:true,memory:'team rules',
    tasks:[task('Cloud','check','report',target)]})
  render(page())
  fireEvent.click(await screen.findByText('Проверить отправку в Codex'))
  const preview=await screen.findByLabelText('Подтверждение шага Codex')
  expect(preview.textContent).toContain('team rules')
  expect(preview.textContent).toContain('chosen')
  fireEvent.click(screen.getByLabelText('Обновить память'))
  await waitFor(()=>expect(screen.queryByText('Подтвердить и отправить в Codex')).toBeNull())
  const check=await screen.findByText('Проверить отправку в Codex')
  vi.mocked(invoke).mockResolvedValueOnce([{id:'one',version:'new',decision:'updated',author:'B',source:'Web'}])
  fireEvent.click(check)
  const fresh=await screen.findByLabelText('Подтверждение шага Codex')
  expect(fresh.textContent).toContain('updated')
  expect(fresh.textContent).not.toContain('chosen')
  expect(calls).toEqual([])
  fireEvent.click(screen.getByText('Подтвердить и отправить в Codex'))
  await screen.findByText('Готово 1 из 1')
  expect(invoke).toHaveBeenCalledWith('approve_consultation',{review:expect.objectContaining({
    context:expect.stringContaining('team rules\n\n[Web · B]\nupdated'),
    memory:{project:'p',model:'gpt',all:true,records:[{id:'one',version:'new'}]},
  })})
})

it('requires a fresh review for retries and blocks oversized shared context instead of truncating it',async()=>{
  const step={...task('Author','write','report',local),state:'failed' as const}
  const {calls}=setup({project:'p',goal:'work',sharedMemory:true,memory:'rules',tasks:[step]})
  render(page())
  const retry=await screen.findByText('Повторить только этот шаг')
  vi.mocked(invoke).mockResolvedValueOnce(Array.from({length:4},(_,id)=>({
    id:String(id),version:'v',author:'A',source:'Web',decision:'x'.repeat(8000),
  })))
  fireEvent.click(retry)
  await screen.findByText(/Сократите запрос до 32 000/)
  expect((screen.getByText('Подтвердить и запустить только этот шаг') as HTMLButtonElement).disabled).toBe(true)
  expect(calls).toEqual([])
  fireEvent.click(screen.getByLabelText('Обновить память'))
  await waitFor(()=>expect((screen.getByText('Повторить только этот шаг') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByText('Повторить только этот шаг'))
  fireEvent.click(await screen.findByText('Подтвердить и запустить только этот шаг'))
  await screen.findByText('Готово 1 из 1')
  expect(calls).toEqual(['ollama_chat'])
})

it('keeps manual selections intact when shared memory is turned off and rejects invalid settings',async()=>{
  const step={...task('Author','write','report',local),records:[{id:'one',version:'v'}]}
  const {read}=setup({project:'p',goal:'work',memory:'rules',tasks:[step]})
  render(page())
  const toggle=await screen.findByLabelText('Общая память для всех шагов')
  fireEvent.click(toggle)
  expect(screen.queryByText('Снять выбор памяти')).toBeNull()
  fireEvent.click(toggle)
  expect(screen.getByText('Снять выбор памяти')).toBeDefined()
  await waitFor(()=>expect(read().sharedMemory).toBeUndefined())
  expect(read().tasks[0]?.records).toEqual(step.records)
  expect(()=>restore('{"sharedMemory":"true"}','p')).toThrow()
  expect(()=>restore('{"sharedMemory":true}')).toThrow()
})
