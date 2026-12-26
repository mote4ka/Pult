import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { StepFiles } from './StepFiles'
import { forReview, prepareParallel, Queue, reopen, restore, type Plan } from './queue'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn(),Channel:class{}}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
const model={name:'small',digest:'1'}
const tasks=prepareParallel('Report',[model]).map((t,i)=>({...t,state:'done' as const, answer:'reply'+i}))
const file={id:'copy',step:tasks[0]!.id,stamp:'stamp',path:'x.ts',branch:'refs/heads/main',base:'abc',directory:'/copy',diff:'+reply0',conflict:null}
function show() {
  render(<StepFiles project="p" folder="/project" tasks={tasks} disabled={false}/>)
  fireEvent.click(screen.getByText('Правки файлов'))
}
it('reviews only the selected answer and waits for explicit apply',async()=>{
  const send=vi.mocked(invoke)
  send.mockResolvedValueOnce([]).mockResolvedValueOnce([file]).mockResolvedValueOnce([])
  show()
  fireEvent.change(await screen.findByLabelText('Файл в проекте'),{target:{value:'x.ts'}})
  fireEvent.click(screen.getByText('Сравнить в отдельной копии'))
  fireEvent.click(await screen.findByText('Применить файл'))
  expect(send).toHaveBeenLastCalledWith('plan_files',{project:'p',request:{action:'prepare',step:file.step,path:'x.ts',answer:'reply0'}})
  fireEvent.click(screen.getByText('Подтвердить'))
  await screen.findByText(/Правка применена/)
  expect(send).toHaveBeenLastCalledWith('plan_files',{project:'p',request:{action:'apply',id:'copy',stamp:'stamp'}})
})
it('blocks conflicts and requires confirmation to discard a saved copy', async()=>{
  const send=vi.mocked(invoke)
  send.mockResolvedValueOnce([{...file,conflict:'Изменено'}]).mockResolvedValueOnce([])
  show()
  expect((await screen.findByText('Применить файл') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('Отклонить правку'))
  expect(send).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('Подтвердить'))
  await waitFor(()=>expect(send).toHaveBeenLastCalledWith('plan_files',{project:'p',request:{action:'discard',id:'copy',stamp:'stamp'}}))
})
it('invalidates transitive results without rerunning the sibling or sharing stale replies', async()=>{
  const last={...tasks[2]!,id:'last',dependsOn:[tasks[2]!.id],answer:'reply3'}
  let plan:Plan=restore(JSON.stringify({tasks:reopen([...tasks,last],tasks[0]!.id)}))
  expect(plan.tasks.map(t=>t.state)).toEqual(['stale','done','stale','stale'])
  expect(plan.tasks[2]?.answer).toBe('reply2')
  expect(forReview(plan)).toContain('reply1')
  expect(forReview(plan)).not.toContain('reply2')
  const run=vi.fn(async()=>'new')
  await new Queue(plan,[model],async next=>{plan=next},run).start()
  expect(run).not.toHaveBeenCalled()
  plan.tasks[0]!.state='queued'
  await new Queue(plan,[model],async next=>{plan=next},run).start()
  expect(run).toHaveBeenCalledTimes(1)
  expect(plan.tasks.map(t=>t.state)).toEqual(['done','done','stale','stale'])
})

it('prepares just the selected file from a multi-file response',async()=>{
  const answer=JSON.stringify({pultFiles:[{path:'one.py',content:'x=1'},{path:'two.py',content:'x=2'}]})
  const send=vi.mocked(invoke).mockResolvedValue([{...file,path:'one.py'}])
  render(<StepFiles project="p" folder="/project" tasks={[{...tasks[0]!,answer}]} disabled={false}/>)
  fireEvent.click(screen.getByText('Правки файлов'))
  const pick=await screen.findByLabelText('Файл из ответа')
  expect(pick.querySelectorAll('option')).toHaveLength(2)
  fireEvent.change(pick,{target:{value:'two.py'}})
  fireEvent.click(screen.getByText('Сравнить в отдельной копии'))
  await waitFor(()=>expect(send).toHaveBeenLastCalledWith('plan_files',{project:'p',request:{action:'prepare',step:file.step,path:'two.py',answer}}))
})
