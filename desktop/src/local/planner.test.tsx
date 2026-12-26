import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { Agents } from './AgentQueue'
import { MemoryProvider } from './Memory'
import { parseProposal, planningPrompt } from './planner'
import { dependencies, restore, task } from './queue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
const model = {name:'local',digest:'abc'}
const goal = 'Добавить экспорт отчёта'
const step = {input:'Определить формат',expected:'Описание формата'}
const draft = {approach:step, checks:{...step,input:'Составить проверки'}, summary:{...step,input:'Собрать итог'}}
const entry = {id:'record',version:'v1',decision:'Only CSV',author:'Me',source:'docs',updated:1}
function fixture(body = '{}') {
  const calls: any[] = []
  let doc = {version:0,body}
  vi.mocked(invoke).mockImplementation((async (cmd:string,args:any) => {
    if (cmd==='project_memory') return [entry]
    if (cmd === 'begin_plan') return 'plan-token'
    if (cmd === 'end_plan') return
    if (cmd==='local_document') {
      if (args.change) {
        if (args.change[0]!==doc.version) throw 'stale'
        doc = {version:doc.version+1,body:args.change[1]}
      }
      return doc
    }
    if (cmd==='ollama_chat') {
      calls.push(args)
      return args.draftPlan ? JSON.stringify(draft) : 'done'
    }
    throw Error(cmd)
  }) as typeof invoke)
  return {calls,read:()=>doc.body}
}
function page(models = [model]) {
  return <MemoryProvider project="p"><Agents project="p" models={models} review={()=>null}/></MemoryProvider>
}

it('accepts only proposed text, binds fresh IDs and rejects missing fields and cross-project documents',()=>{
  const steps=parseProposal(JSON.stringify({...draft,approach:{...step,id:'fake',memory:true,
    model:{name:'remote'},role:'admin',dependsOn:['fake'],state:'done',answer:'forged'}}),model)
  expect(steps[0]).toMatchObject({model,role:'Исполнитель',state:'queued',answer:'',memory:false,previous:false})
  expect(steps[0]?.id).not.toBe('fake')
  expect(steps[2]?.dependsOn).toEqual(steps.slice(0,2).map(t=>t.id))
  for (const bad of [null,{},[],{...draft,summary:null},{...draft,checks:{...step,input:' '}},
    {...draft,approach:{...step,expected:'x'.repeat(1001)}}]) {
    expect(()=>parseProposal(JSON.stringify(bad),model)).toThrow()
  }
  expect(()=>restore(JSON.stringify({tasks:steps,project:'p'}),'another')).toThrow()
})

it('proposes once, shows only the exact planning request, then keeps a draft without dispatch across restart',async()=>{
  const {calls,read}=fixture(JSON.stringify({memory:'do not send'}))
  const view=render(page())
  fireEvent.change(await screen.findByLabelText('Цель работы'),{target:{value:goal}})
  const select=screen.getByLabelText('Модель для плана') as HTMLSelectElement
  fireEvent.change(select,{target:{value:select.options[1]!.value}})
  expect(document.querySelector('.plan-draft .memory-preview')!.textContent).toBe(planningPrompt(goal))
  expect(calls).toHaveLength(0)
  fireEvent.click(screen.getByText('Запросить черновик'))
  await screen.findByText('Готово 0 из 3')
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({model,draftPlan:true,messages:[{role:'user',content:planningPrompt(goal)}]})
  expect(JSON.stringify(calls)).not.toMatch(/Only CSV|do not send/)
  const plan=restore(read(),'p')
  expect(plan.project).toBe('p')
  expect(plan.revision).toBeGreaterThan(0)
  expect(dependencies(plan,plan.tasks[2]!)).toEqual(plan.tasks.slice(0,2))
  expect(screen.queryByText('Удалить шаг 1')).toBeNull()
  view.unmount()
  render(page())
  await screen.findByDisplayValue('Собрать итог')
  expect(restore(read(),'p')).toEqual(plan)
  fireEvent.click(screen.getByText('Удалить шаг 3'))
  fireEvent.click(screen.getByText('Подтвердить удаление шага 3'))
  await waitFor(()=>expect(restore(read(),'p').tasks).toHaveLength(2))
  expect(calls).toHaveLength(1)
})

it('starts manually without inference and requires a new model choice when weights change',async()=>{
  const {calls}=fixture()
  const view=render(page())
  fireEvent.change(await screen.findByLabelText('Цель работы'),{target:{value:goal}})
  fireEvent.click(screen.getByText('Вручную'))
  fireEvent.change(screen.getByLabelText('Ожидаемый результат'),{target:{value:'Формат'}})
  const button=screen.getByText('Запустить очередь (1)') as HTMLButtonElement
  expect(button.disabled).toBe(false)
  view.rerender(page([{...model,digest:'changed'}]))
  expect(button.disabled).toBe(true)
  expect(calls).toHaveLength(0)
})

it('persists only pinned references and requires review again after an edit or restart',async()=>{
  const {read,calls}=fixture(JSON.stringify({goal,tasks:[task('Агент',goal,'Формат',model)]}))
  const view=render(page())
  fireEvent.click(await screen.findByText(/Выбрать решения/))
  fireEvent.click(screen.getByLabelText(/Only CSV/))
  fireEvent.click(screen.getByText('Сохранить выбор для шага'))
  await waitFor(()=>expect(read()).toContain('"records"'))
  expect(read()).not.toContain('Only CSV')
  fireEvent.click(screen.getByText('Проверить память и запустить'))
  fireEvent.change(screen.getByLabelText('Одновременно'),{target:{value:'2'}})
  expect(screen.queryByText('Подтвердить и запустить очередь')).toBeNull()
  view.unmount()
  render(page())
  const review = await screen.findByText('Проверить память и запустить')
  expect(screen.queryByText('Подтвердить и запустить очередь')).toBeNull()
  fireEvent.click(review)
  expect(calls).toHaveLength(0)
  fireEvent.click(screen.getByText('Подтвердить и запустить очередь'))
  await screen.findByText('Готово 1 из 1')
  expect(calls).toHaveLength(1)
  expect(calls[0].memory).toEqual({project:'p',model:'local',records:[{id:'record',version:'v1'}]})
  expect(calls[0].messages[0].content).toContain('[docs · Me]\nOnly CSV')
  expect(restore(read(),'p').tasks[0]?.attempts?.[0]?.operation).toBe(calls[0].operation)
})
