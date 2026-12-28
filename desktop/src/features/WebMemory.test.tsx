import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { WebAccounts } from './WebAccounts'
import { WebChats } from './WebChats'
import { WebMemory } from './WebMemory'
import { saveWebTabs } from './webLinks'
import type { Entry } from '../local/Memory'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn(),Channel:class {}}))
const visit=vi.fn()
const clipboard={writeText:vi.fn()}
const row=(id:string,decision=id):Entry=>({
  id,decision,version:'v1',source:'review',author:'Ollama',created:1,updated:1,visibility:'project'
})
let entries:Entry[]
const tabs=(project='p',active?:number)=><WebAccounts key={project} project={project} slots={[1,2]}
  links={{}} accounts={{}} profiles={[]} active={active} disabled={false} visit={visit}/>
const click=(text:string)=>fireEvent.click(screen.getByText(text))
const open=async()=>{
  fireEvent.click(screen.getByLabelText('Общая память'))
  await waitFor(()=>expect((screen.getByText('Сохранить итог').closest('button')!).disabled).toBe(false))
}
const preview=async()=>{
  await open()
  fireEvent.click(screen.getByLabelText('Selected note'))
  click('Продолжить работу')
  return (screen.getByLabelText('Предпросмотр памяти') as HTMLTextAreaElement).value
}
beforeEach(()=>{
  localStorage.clear()
  vi.resetAllMocks()
  vi.stubGlobal('navigator',{...navigator,clipboard})
  vi.stubGlobal('ClipboardItem',undefined)
  vi.stubGlobal('ResizeObserver',class { observe(){} disconnect(){} })
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  entries=[row('a','Selected note'),row('b','Private note')]
  vi.mocked(invoke).mockImplementation((async(cmd:string,args:any)=>{
    if(cmd!=='project_memory') return
    if(args.project!=='p') return []
    if(args.change?.type==='save') entries=[{...row('web'),...args.change},...entries]
    return entries
  }) as typeof invoke)
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()})

it('previews just the latest project entry before a tab switch, allows cancel and skips clipboard on request',async()=>{
  saveWebTabs(undefined,'p',[1,2])
  const view=render(<WebChats project="p" initialSlot={1} close={()=>{}}/>)
  const slot=()=> (screen.getByLabelText('Веб-профиль') as HTMLSelectElement).value
  const next=()=>fireEvent.click(screen.getByLabelText('Открыть Web 2 в этом окне'))
  expect(screen.getByText('С памятью').getAttribute('aria-pressed')).toBe('false')
  click('С памятью')
  next()
  const preview=await screen.findByLabelText('Предпросмотр памяти') as HTMLTextAreaElement
  expect(preview.value).toContain('Selected note')
  expect(preview.value).not.toContain('Private note')
  expect(slot()).toBe('1')
  fireEvent.click(screen.getByLabelText('Закрыть предпросмотр'))
  expect(slot()).toBe('1')
  view.unmount()
  render(<WebChats project="p" initialSlot={1} close={()=>{}}/>)
  expect(screen.getByText('С памятью').getAttribute('aria-pressed')).toBe('true')
  fireEvent.change(screen.getByLabelText('Веб-профиль'),{target:{value:'2'}})
  await screen.findByLabelText('Предпросмотр памяти')
  click('Открыть Web 2 без копирования')
  expect(slot()).toBe('2')
  expect(clipboard.writeText).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  click('С памятью')
  fireEvent.click(screen.getByLabelText('Открыть Web 1 в этом окне'))
  expect(slot()).toBe('1')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps pinned revisions in selection order and never replaces missing pins with newer content',async()=>{
  const panel=(scope:string)=><WebMemory project="p" scope={scope} slots={[1,2]} active={1}
    switchTo={2} disabled={false} close={()=>{}} visit={visit}/>
  const first=render(panel('db-a'))
  await screen.findByLabelText('Предпросмотр памяти')
  click('Изменить выбор')
  click('Сбросить выбор')
  fireEvent.click(screen.getByLabelText('Private note'))
  fireEvent.click(screen.getByLabelText('Selected note'))
  click('Продолжить работу')
  click('Закрепить для смены Web')
  expect(JSON.stringify(localStorage)).not.toMatch(/Private note|Selected note|Ollama/)
  first.unmount()
  entries.unshift(row('latest','Newer note'))
  const second=render(panel('db-a'))
  const text=(await screen.findByLabelText('Предпросмотр памяти') as HTMLTextAreaElement).value
  expect(text).toMatch(/Private note[\s\S]+Selected note/)
  expect(text).not.toContain('Newer note')
  second.rerender(panel('db-b'))
  expect((await screen.findByLabelText('Предпросмотр памяти') as HTMLTextAreaElement).value).toContain('Newer note')
  entries[1]={...entries[1]!,version:'v2'}
  second.rerender(panel('db-a'))
  await screen.findByText(/Закреплённые записи изменились/)
  expect(screen.queryByLabelText('Предпросмотр памяти')).toBeNull()
  expect(clipboard.writeText).not.toHaveBeenCalled()
  click('Открепить записи')
  expect(screen.queryByText(/Закреплённые записи изменились/)).toBeNull()
})

it('opens a newly added Web slot exactly once after reviewing a summary in an empty project',async()=>{
  entries=[]
  render(<WebChats project="p" initialSlot={1} close={()=>{}}/>)
  click('С памятью')
  fireEvent.click(screen.getByLabelText('Добавить Web 2 в проект'))
  await screen.findByText(/Сохраните первый итог/)
  click('Сохранить итог')
  fireEvent.change(screen.getByLabelText('Итог работы'),{target:{value:'From Web 1'}})
  click('Сохранить и продолжить')
  await screen.findByLabelText('Предпросмотр памяти')
  click('Скопировать и открыть Web 2')
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
  expect((screen.getByLabelText('Веб-профиль') as HTMLSelectElement).value).toBe('2')
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('From Web 1'))
})

it('does not re-open assisted review after a manual copy and open',async()=>{
  saveWebTabs(undefined,'p',[1,2])
  render(<WebChats project="p" initialSlot={1} close={()=>{}}/>)
  click('С памятью')
  await preview()
  fireEvent.change(screen.getByLabelText('Веб-профиль для продолжения'),{target:{value:'2'}})
  click('Скопировать и открыть Web 2')
  await waitFor(()=>expect((screen.getByLabelText('Веб-профиль') as HTMLSelectElement).value).toBe('2'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(clipboard.writeText).toHaveBeenCalledTimes(1)
})

async function summaryForm(value:string) {
  render(tabs('p',1))
  await open()
  click('Сохранить итог')
  fireEvent.change(screen.getByLabelText('Итог работы'),{target:{value}})
  fireEvent.change(screen.getByLabelText('Следующий шаг'),{target:{value:'Private step'}})
  vi.mocked(invoke).mockResolvedValueOnce([{name:'qwen',digest:'v1'}])
  click('Сократить в Ollama')
  return (await screen.findByText('Создать краткий итог')).closest('button')!
}

it('summarizes only the visible draft, reviews and restores a long original without saving',async()=>{
  const original='Long answer '.repeat(800)
  const create=await summaryForm(original)
  for (let i=1;i<=4;i++) vi.mocked(invoke).mockResolvedValueOnce('Part '+i)
  fireEvent.click(create)
  await screen.findByText('Применить итог')
  const calls=vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='ollama_chat')
  expect(calls).toHaveLength(4)
  expect(calls.map(([,args])=>{
    const {messages}=args as {messages:{role:string,content:string}[]}
    expect(messages).toEqual([{role:'user',content:expect.any(String)}])
    return JSON.parse(messages[0]!.content.split('\n\n').at(-1)!)
  }).join('')).toBe(original)
  expect(JSON.stringify(calls)).not.toMatch(/Private step|Private note|Selected note|Web 1/)
  expect((screen.getByLabelText('Итог работы') as HTMLTextAreaElement).value).toBe(original)
  const save=screen.getByText('Сохранить') as HTMLButtonElement
  expect(save.disabled).toBe(true)
  click('Применить итог')
  expect(save.disabled).toBe(false)
  expect((screen.getByLabelText('Итог работы') as HTMLTextAreaElement).value).toBe('Part 1\n\nPart 2\n\nPart 3\n\nPart 4')
  click('Вернуть оригинал')
  expect((screen.getByLabelText('Итог работы') as HTMLTextAreaElement).value).toBe(original)
  expect(save.disabled).toBe(true)
  expect(entries).toHaveLength(2)
})

it('keeps the original if the model just expands it',async()=>{
  const create=await summaryForm('Already short')
  vi.mocked(invoke).mockResolvedValueOnce('A longer answer with extra words')
  fireEvent.click(create)
  await screen.findByText(/Модель не сократила текст/)
  expect(screen.getByDisplayValue('Already short')).toBeDefined()
  expect(screen.queryByText('Применить итог')).toBeNull()
})

it('cancels the summary operation and ignores a late reply',async()=>{
  const create=await summaryForm('Original')
  let finish!:(result:string)=>void
  vi.mocked(invoke).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  fireEvent.click(create)
  const operation=(vi.mocked(invoke).mock.calls.at(-1)![1] as any).operation
  click('Остановить')
  expect(invoke).toHaveBeenCalledWith('cancel_turn',{operation})
  finish('Late result')
  await waitFor(()=>expect((screen.getByText('Сохранить') as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByText('Применить итог')).toBeNull()
  expect(screen.getByDisplayValue('Original')).toBeDefined()
})

it('blocks a possible secret and keeps the original editable after an Ollama failure',async()=>{
  const create=await summaryForm('api_key=example')
  expect(create.disabled).toBe(true)
  expect(invoke).not.toHaveBeenCalledWith('ollama_chat',expect.anything())
  fireEvent.change(screen.getByLabelText('Итог работы'),{target:{value:'Safe text'}})
  vi.mocked(invoke).mockRejectedValueOnce(Error('offline'))
  fireEvent.click(create)
  await screen.findByText(/Не удалось получить итог/)
  click('Сохранить')
  await screen.findByLabelText(/Safe text/)
  expect(entries[0]?.decision).toBe('Safe text\n\nСледующий шаг\nPrivate step')
})

it('opens memory on demand, writes a summary to the agent store and reads it from a different Web slot',async()=>{
  const view=render(tabs('p',1))
  expect(invoke).not.toHaveBeenCalled()
  await open()
  click('Сохранить итог')
  fireEvent.change(screen.getByLabelText('Итог работы'),{target:{value:'Implemented export'}})
  fireEvent.change(screen.getByLabelText('Следующий шаг'),{target:{value:'Check CSV'}})
  click('Сохранить')
  await screen.findByLabelText(/Implemented export/)
  expect(invoke).toHaveBeenCalledWith('project_memory',{project:'p',change:{
    type:'save',source:'Итог работы',author:'Web 1',decision:'Implemented export\n\nСледующий шаг\nCheck CSV'
  }})
  view.unmount()
  const second=render(tabs('p',2))
  await open()
  const saved=screen.getByLabelText(/Implemented export/) as HTMLInputElement
  expect(saved.checked).toBe(false)
  fireEvent.click(saved)
  second.rerender(tabs('other',2))
  await open()
  expect(screen.queryByText(/Implemented export/)).toBeNull()
  expect(clipboard.writeText).not.toHaveBeenCalled()
  expect(JSON.stringify(localStorage)).not.toContain('Implemented export')
})

it('copies only the reviewed text and opens the destination without sending anything',async()=>{
  render(tabs())
  const body=await preview()
  expect(body).toContain('[review · Ollama]\nSelected note')
  expect(body).not.toContain('Private note')
  fireEvent.change(screen.getByLabelText('Веб-профиль для продолжения'),{target:{value:'2'}})
  click('Скопировать и открыть Web 2')
  await waitFor(()=>expect(visit).toHaveBeenCalledWith(2))
  expect(clipboard.writeText).toHaveBeenCalledWith(body)
  expect(vi.mocked(invoke).mock.calls.map(a=>a[0])).toEqual(['project_memory','project_memory'])
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each(['edit','delete'])('checks the SQLite snapshot before copying after an external %s',async operation=>{
  render(tabs())
  await preview()
  entries=operation==='edit' ? [{...entries[0]!,version:'v2'}] : []
  click('Скопировать и открыть Web 1')
  await screen.findByText(/Выбранные записи изменились/)
  expect(clipboard.writeText).not.toHaveBeenCalled()
  expect(visit).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('Предпросмотр памяти')).toBeNull()
})

it('keeps the preview open when the clipboard fails',async()=>{
  clipboard.writeText.mockRejectedValueOnce(Error('denied'))
  render(tabs())
  const text=await preview()
  click('Скопировать и открыть Web 1')
  await screen.findByText(/Не удалось скопировать/)
  expect(visit).not.toHaveBeenCalled()
  expect((screen.getByLabelText('Предпросмотр памяти') as HTMLTextAreaElement).value).toBe(text)
})

it('preserves an unsaved summary until explicit dismissal',async()=>{
  render(tabs())
  await open()
  click('Сохранить итог')
  fireEvent.change(screen.getByLabelText('Итог работы'),{target:{value:'work in progress'}})
  fireEvent.click(screen.getByLabelText('Закрыть'))
  expect((screen.getByText('Сохранить') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('Закрыть без сохранения'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(clipboard.writeText).not.toHaveBeenCalled()
})

it('limits the selection, blocks possible secrets and does not include unrelated filtered entries',async()=>{
  entries=[row('secret','api_key=abcdefghijk'),...Array.from({length:13},(_,i)=>row('decision '+i))]
  render(tabs())
  await open()
  fireEvent.click(screen.getByLabelText(/api_key/))
  expect((screen.getByText('Продолжить работу') as HTMLButtonElement).disabled).toBe(true)
  click('Сбросить выбор')
  for (let i=0;i<12;i++) fireEvent.click(screen.getByLabelText('decision '+i))
  expect((screen.getByLabelText('decision 12') as HTMLInputElement).disabled).toBe(true)
  click('Продолжить работу')
  expect((screen.getByLabelText('Предпросмотр памяти') as HTMLTextAreaElement).value).not.toContain('api_key')
})

it('hides the native website during review and resumes the same slot on dismissal',async()=>{
  vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue(new DOMRect(80,100,400,300))
  render(<WebChats project="p" initialSlot={2} close={()=>{}}/>)
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('web_chat',expect.objectContaining({slot:2})))
  await open()
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('pause_web_chat'))
  fireEvent.click(screen.getByLabelText('Закрыть'))
  await waitFor(()=>expect(vi.mocked(invoke).mock.calls.filter(([cmd,args])=>cmd==='web_chat' && (args as {slot:number}).slot===2)).toHaveLength(2))
  expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain('Selected note')
})

it('reviews only the new summary before handing work to another account',async()=>{
  render(tabs('p',1))
  await open()
  fireEvent.click(screen.getByLabelText('Private note'))
  click('Сохранить итог')
  fireEvent.change(screen.getByLabelText('Итог работы'),{target:{value:'Export ready'}})
  fireEvent.change(screen.getByLabelText('Следующий шаг'),{target:{value:'Verify CSV'}})
  click('Сохранить и продолжить')
  const body=(await screen.findByLabelText('Предпросмотр памяти') as HTMLTextAreaElement).value
  expect(body).toContain('[Итог работы · Web 1]\nExport ready\n\nСледующий шаг\nVerify CSV')
  expect(body).not.toContain('Private note')
  expect(clipboard.writeText).not.toHaveBeenCalled()
  expect(visit).not.toHaveBeenCalled()
  click('Скопировать и открыть Web 2')
  await waitFor(()=>expect(visit).toHaveBeenCalledWith(2))
  expect(clipboard.writeText).toHaveBeenCalledWith(body)
})

it('requires manual selection when two identical new summaries appear together',async()=>{
  render(tabs('p',2))
  await open()
  click('Сохранить итог')
  fireEvent.change(screen.getByLabelText('Итог работы'),{target:{value:'Parallel'}})
  entries=[...entries,{...row('other','Parallel'),source:'Итог работы',author:'Web 2'}]
  click('Сохранить и продолжить')
  await screen.findByText(/Итог сохранён/)
  expect(screen.queryByLabelText('Предпросмотр памяти')).toBeNull()
  expect(clipboard.writeText).not.toHaveBeenCalled()
})
