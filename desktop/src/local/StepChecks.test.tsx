import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { correct, recordCheck, StepChecks, type CheckResult } from './StepChecks'
import { task, restore, type Task } from './queue'
vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}))
afterEach(()=>{cleanup(); vi.resetAllMocks()})
const source:Task={...task('Runner','test','code',{name:'qwen',digest:'1'}),state:'done',answer:'def add(a,b): return a-b'}
const failed:CheckResult={passed:false,detail:'AssertionError',tests:'assert add(1,2)==3',file:'add.py',attempt:0}
it('retains the first error, does not submit a correction and stops after three',()=>{
  let t=source
  for(let n=1;n<=3;n++){
    t=recordCheck(t,{...failed,attempt:n})
    const [next]=correct([t],t,failed)
    expect(next?.state).toBe('interrupted')
    expect(next?.input).toContain(failed.detail)
    expect(next?.corrections).toBe(n)
    t={...next!,state:'done',answer:'still incorrect'}
  }
  expect(correct([t],t,failed)[0]).toBe(t)
  for(let n=4;n<10;n++) t=recordCheck(t,{...failed,attempt:n,passed:true})
  const restored=restore(JSON.stringify({tasks:[t]})).tasks[0]!
  expect(restored.checks?.[0]?.attempt).toBe(1)
  expect(restored.checks?.at(-1)?.passed).toBe(true)
  expect(restored.checks).toHaveLength(6)
})
it('sends only an identified review and manual tests, never a command or file path',async()=>{
  const send=vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce({passed:false,detail:'AssertionError'})
  const save=vi.fn()
  const fix=vi.fn()
  render(<StepChecks disabled={false} task={source} file={{path:'add.py',id:'review',stamp:'s'}} project="p" onBusy={()=>{}} save={save} fix={fix}/>)
  fireEvent.click(screen.getByText('Проверить синтаксис'))
  await waitFor(()=>expect(send).toHaveBeenCalledTimes(1))
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Тесты на Python'),{target:{value:failed.tests}})
  fireEvent.click(screen.getByText('Запустить тесты'))
  await waitFor(()=>expect(save).toHaveBeenCalledWith(failed))
  expect(send).toHaveBeenLastCalledWith('check_plan_file',{project:'p',id:'review',stamp:'s',tests:failed.tests})
  expect(fix).not.toHaveBeenCalled()
})

it('requires explicit selection of reviewed Python modules and records their paths',async()=>{
  const send=vi.mocked(invoke).mockResolvedValue({passed:true,detail:'ok'})
  const save=vi.fn()
  render(<StepChecks disabled={false} task={source} file={{path:'start.py',id:'r',stamp:'s'}} project="p"
    modules={[{id:'one',stamp:'a',path:'add.py'},{id:'two',stamp:'b',path:'other.py'}]} onBusy={()=>{}} save={save} fix={vi.fn()}/>)
  fireEvent.click(screen.getByLabelText('add.py'))
  fireEvent.click(screen.getByText('Проверить синтаксис'))
  await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({file:'start.py',modules:['add.py']})))
  expect(send).toHaveBeenCalledWith('check_plan_file',{project:'p',id:'r',stamp:'s',tests:'',modules:[['one','a']]})
})
