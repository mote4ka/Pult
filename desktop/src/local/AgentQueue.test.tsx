import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { MemoryProvider } from './Memory'
import { Agents } from './AgentQueue'
import type { Plan } from './queue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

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
