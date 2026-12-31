import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { WebMemory } from './WebMemory'
import { switchKey } from './webTransfer'
import type { SummarySource } from '../local/memoryDraft'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}))
const key=switchKey('db','atlas')
const clipboard={writeText:vi.fn()}
const visit=vi.fn(), close=vi.fn()
const click=(text:string)=>fireEvent.click(screen.getByText(text))
const field=()=>screen.findByLabelText('Сводка проекта') as Promise<HTMLTextAreaElement>
const panel=(switchTo?:number,scope='db')=><WebMemory scope={scope} project="atlas" slots={[1,2]}
  active={1} switchTo={switchTo} disabled={false} visit={visit} close={close}/>
let source:SummarySource & {revision:string}
let unavailable=false
let note=false
beforeEach(()=>{
  vi.resetAllMocks()
  localStorage.clear()
  vi.stubGlobal('navigator',{...navigator,clipboard})
  vi.stubGlobal('ClipboardItem',undefined)
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  note=unavailable=false
  source={name:'Atlas',note:'First draft',entries:[],chats:[
    {title:'Chat',goal:'Mac',decisions:'Rust',next:'Test',answers:['Last reply']}
  ],revision:'v1'}
  vi.mocked(invoke).mockImplementation((async(cmd:string)=>{
    if (cmd==='project_memory') return note ? [{id:'one',version:'v1',decision:'Pinned',source:'note',author:'me'}] : []
    if (cmd==='memory_source' && !unavailable) return source
    throw Error('offline')
  }) as typeof invoke)
})
afterEach(()=>{cleanup();vi.unstubAllGlobals();localStorage.clear()})

it('builds on demand without a saved entry, then refreshes per assisted switch and scope',async()=>{
  const view=render(panel())
  await waitFor(()=>expect(screen.getByText('Сводка проекта').closest('button')!.disabled).toBe(false))
  expect(invoke).not.toHaveBeenCalledWith('memory_source',expect.anything())
  click('Сводка проекта')
  const text=(await field()).value
  expect(invoke).toHaveBeenCalledWith('memory_source',{project:'atlas',chat:null})
  for (const part of ['First draft','Mac','Rust','Last reply','Следующий шаг','Test']) expect(text).toContain(part)
  click('Обновлять сводку при смене Web с памятью')
  expect(Object.entries(localStorage)).toEqual([[key+':brief','on']])
  view.unmount()
  source={...source,revision:'v2',note:'Revised'}
  const next=render(panel(2))
  const updated=(await field()).value
  expect(updated).toContain('Revised')
  expect(updated).not.toContain('First draft')
  expect(clipboard.writeText).not.toHaveBeenCalled()
  expect(visit).not.toHaveBeenCalled()
  click('Скопировать и открыть Web 2')
  await waitFor(()=>expect(visit).toHaveBeenCalledWith(2))
  expect(clipboard.writeText).toHaveBeenCalledWith(updated)
  expect(vi.mocked(invoke).mock.calls.every(([cmd,args])=>cmd==='memory_source' ||
    (cmd==='project_memory' && (args as {change:null}).change===null))).toBe(true)
  next.rerender(panel(2,'other'))
  await screen.findByText('Продолжить работу')
  expect(screen.queryByLabelText('Сводка проекта')).toBeNull()
})

it('blocks changed input, preserves edits on failed refresh and asks before replacing them',async()=>{
  localStorage.setItem(key+':brief','on')
  render(panel(2))
  const textarea=await field()
  fireEvent.change(textarea,{target:{value:'My edits'}})
  source={...source,note:'Changed',revision:'v2'}
  click('Скопировать и открыть Web 2')
  await screen.findByText(/Данные проекта изменились/)
  expect(textarea.value).toBe('My edits')
  expect(visit).not.toHaveBeenCalled()
  expect(clipboard.writeText).not.toHaveBeenCalled()
  click('Обновить сводку')
  click('Отмена')
  expect(textarea.value).toBe('My edits')
  unavailable=true
  click('Обновить сводку')
  click('Заменить мои правки')
  await screen.findByText(/Не удалось прочитать источник/)
  expect(textarea.value).toBe('My edits')
  unavailable=false
  click('Обновить сводку')
  click('Заменить мои правки')
  await waitFor(()=>expect(textarea.value).toContain('Changed'))
  expect(textarea.value).not.toContain('My edits')
  fireEvent.change(textarea,{target:{value:'Keep me'}})
  fireEvent.click(screen.getByLabelText('Закрыть предпросмотр'))
  expect(close).not.toHaveBeenCalled()
  click('Отменить мои правки')
  expect(close).toHaveBeenCalledOnce()
})

it('excludes possible secrets and prevents copying empty, suspicious or oversized edits',async()=>{
  localStorage.setItem(key+':brief','on')
  source={...source,note:'api_key=do-not-share',chats:[]}
  render(panel(2))
  const textarea=await field()
  expect(textarea.value).toBe('')
  expect(screen.getByText(/Часть текста пропущена/)).toBeTruthy()
  for(const value of ['','password=secret','😀'.repeat(4001)]) {
    fireEvent.change(textarea,{target:{value}})
    expect(screen.queryByText('Копировать')).toBeNull()
  }
  fireEvent.change(textarea,{target:{value:'Approved'}})
  click('Копировать')
  await waitFor(()=>expect(clipboard.writeText).toHaveBeenCalledWith('Approved'))
  expect(visit).not.toHaveBeenCalled()
})

it.each(['v1','v0'])('respects a pinned selection, even if outdated · %s',async version=>{
  note=true
  localStorage.setItem(key+':brief','on')
  localStorage.setItem(key+':pins',JSON.stringify([{id:'one',version}]))
  render(panel(2))
  if (version==='v1') await screen.findByLabelText('Предпросмотр памяти')
  else await screen.findByText(/Закреплённые записи изменились/)
  expect(invoke).not.toHaveBeenCalledWith('memory_source',expect.anything())
})
