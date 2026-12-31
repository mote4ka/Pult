import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { MemoryProvider } from './Memory'
import { Agents } from './AgentQueue'
import { task, type Plan, type StepModel } from './queue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('observes a live owner, then requeues only interrupted local work after it exits',async()=>{
  const model={name:'local',digest:'v1'}
  const codex:StepModel={provider:'codex',name:'m',identity:'id',profile:'b',version:'v',effort:null}
  const attempt=(model:StepModel,operation:string)=>({
    operation,model,number:1,revision:2,started:123,state:'running' as const
  })
  const first={...task('Analysis','First','Plan',model),state:'done' as const,answer:'Saved result'}
  const plan:Plan={
    project:'a',goal:'Build',memory:'',revision:2,spent:{elapsed:20,tokens:51,unknown:1},
    tasks:[
      first,
      {...task('Review','Second','Check',model,true),state:'running',dependsOn:[first.id],attempts:[attempt(model,'lost')]},
      {...task('Cloud','Third','Report',codex),state:'running',attempts:[attempt(codex,'unknown')]},
      {...task('Skipped','Fourth','None',model),state:'cancelled'},
    ],
  }
  let doc={body:JSON.stringify(plan),version:5,active:true}
  const requests:string[]=[]
  vi.mocked(invoke).mockImplementation((async(cmd:string,args:any)=>{
    if(cmd==='project_memory') return []
    if(cmd==='local_document') {
      if(args.change) {
        if(doc.active || args.change[0]!==doc.version) throw Error('stale')
        doc={...doc,body:args.change[1],version:doc.version+1}
      }
      return doc
    }
    if(cmd==='begin_plan') return 'new-owner'
    if(cmd==='end_plan') return
    if(cmd==='ollama_chat') {
      requests.push(args.messages[0].content)
      return 'Reviewed'
    }
    throw Error(cmd)
  }) as typeof invoke)
  const page=()=><MemoryProvider project="a"><Agents project="a" models={[model]} review={()=>null}/></MemoryProvider>
  const view=render(page())
  await screen.findByText('План выполняется в другом окне')
  expect(screen.queryByText(/Вернуть прерванные шаги Ollama/)).toBeNull()
  doc={...doc,active:false}
  fireEvent.click(screen.getByText('Обновить очередь'))
  fireEvent.click(await screen.findByText('Вернуть прерванные шаги Ollama в очередь (1)'))
  await waitFor(()=>expect(doc.version).toBe(6))
  const recovered:Plan=JSON.parse(doc.body)
  expect(recovered.tasks.map(t=>t.state)).toEqual(['done','queued','interrupted','cancelled'])
  expect(recovered.tasks[1]?.attempts?.[0]?.state).toBe('interrupted')
  expect(recovered.spent).toEqual(plan.spent)
  expect(invoke).not.toHaveBeenCalledWith('begin_plan',expect.anything())
  expect(requests).toEqual([])
  fireEvent.click(screen.getByText('Запустить очередь (1)'))
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('end_plan',{token:'new-owner'}))
  expect(requests).toEqual([expect.stringContaining('Saved result')])
  const final:Plan=JSON.parse(doc.body)
  expect(final.tasks.map(t=>t.state)).toEqual(['done','done','interrupted','cancelled'])
  expect(final.tasks[1]?.attempts?.map(a=>[a.number,a.state])).toEqual([[1,'interrupted'],[2,'done']])
  expect(final.spent).toMatchObject({tokens:51,unknown:1})
  view.unmount()
  render(page())
  await screen.findByText('Готово 2 из 4')
  expect(requests).toHaveLength(1)
  expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd.startsWith('send_'))).toBe(false)
},15000)

it('keeps parallel streams separate and resumes a completed plan without resubmission', async () => {
  const model = { name: 'local', digest: 'version' }
  const calls: { group: {id:string,limit:number}, operation:string, messages:{content:string}[],
    stream:{onmessage:(chunk:string)=>void}, finish:(answer:string)=>void }[] = []
  let doc = { version:0, body:'{}' }
  vi.mocked(invoke).mockImplementation((async (cmd:string,args:any) => {
    if (cmd === 'project_memory') return []
    if (cmd === 'begin_plan') return 'plan-token'
    if (cmd === 'end_plan') return
    if (cmd === 'local_document') {
      if (args.change) {
        if (args.change[0] !== doc.version) throw Error('stale write')
        doc = {version:doc.version+1,body:args.change[1]}
      }
      return doc
    }
    if (cmd === 'ollama_chat') return new Promise(finish=>calls.push({...args,finish}))
    throw Error(cmd)
  }) as typeof invoke)
  const page = () => <MemoryProvider project="a"><Agents project="a" models={[model]} review={()=>null}/></MemoryProvider>
  const view = render(page())
  fireEvent.change(await screen.findByLabelText('Цель работы'),{target:{value:'Спроектировать приложение'}})
  fireEvent.click(screen.getByText('Два агента и редактор'))
  expect((screen.getByLabelText('Одновременно') as HTMLSelectElement).value).toBe('2')
  expect((screen.getByLabelText('Шаг 3 ждёт шаг 1') as HTMLInputElement).checked).toBe(true)
  expect((screen.getByLabelText('Шаг 3 ждёт шаг 2') as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByText('Запустить очередь (3)'))
  await waitFor(()=>expect(calls.length).toBe(2))
  expect(calls[0]!.operation).not.toBe(calls[1]!.operation)
  expect(calls[0]!.group.limit).toBe(2)
  expect(calls[0]!.group).toEqual(calls[1]!.group)
  await act(async()=>{
    calls[0]!.stream.onmessage('left')
    calls[1]!.stream.onmessage('right')
  })
  const cards=document.querySelectorAll('article.local-card')
  expect(within(cards[0]! as HTMLElement).getByText('left')).toBeDefined()
  expect(within(cards[1]! as HTMLElement).getByText('right')).toBeDefined()
  await act(async()=>calls[1]!.finish('second'))
  expect(calls.length).toBe(2)
  await act(async()=>calls[0]!.finish('first'))
  await waitFor(()=>expect(calls.length).toBe(3))
  const prompt=calls[2]!.messages[0]!.content
  expect(prompt).toContain('first')
  expect(prompt).toContain('second')
  await act(async()=>calls[2]!.finish('final'))
  await screen.findByText('Готово 3 из 3')
  const plan:Plan=JSON.parse(doc.body)
  expect(plan.parallelism).toBe(2)
  expect(plan.tasks.map(t=>t.answer)).toEqual(['first','second','final'])
  expect(doc.body).not.toContain(calls[0]!.group.id)
  view.unmount()
  render(page())
  await screen.findByText('Готово 3 из 3')
  expect(calls.length).toBe(3)
})
