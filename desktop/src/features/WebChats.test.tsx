import { invoke } from '@tauri-apps/api/core'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remembered } from './CodexWeb'
import { WebChats } from './WebChats'
import { readLinks, saveLink, webTabs, slotForProfile } from './webLinks'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}))
let resize: ()=>void
let left = 240
beforeEach(()=>{
  localStorage.clear()
  vi.mocked(invoke).mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('ResizeObserver', class {
    constructor(f:()=>void) { resize = f }
    observe() {}
    disconnect() {}
  })
  left = 240
  vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(() =>
    new DOMRect(left,100,window.innerWidth-left,window.innerHeight-100))
})
afterEach(async ()=>{
  cleanup()
  await Promise.resolve()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('adds isolated Web accounts, returns in one click and hides a shortcut without unlinking it',async()=>{
  const project='tabs'
  saveLink(undefined,project,1,{profile:'work',identity:'account'})
  const slots=()=>webTabs(undefined,project,readLinks(undefined,project),1)
  const open=(n:number)=>screen.getByLabelText('Открыть Web '+n+' в этом окне')
  const view=render(<WebChats project={project} close={()=>{}}/>)
  fireEvent.click(screen.getByLabelText('Добавить Web 2 в проект'))
  await waitFor(()=>expect(slots()).toEqual([1,2]))
  fireEvent.click(open(1))
  await waitFor(()=>expect(remembered(project).slot).toBe(1))
  fireEvent.click(open(2))
  await waitFor(()=>expect(remembered(project).slot).toBe(2))
  fireEvent.click(screen.getByLabelText('Скрыть вкладку Web 1'))
  view.unmount()
  render(<WebChats project={project} close={()=>{}}/>)
  expect(slots()).toEqual([2])
  expect(readLinks(undefined,project)[1]?.identity).toBe('account')
  expect(webTabs('other',project,{},1)).toEqual([1])
  expect(open(2).getAttribute('aria-pressed')).toBe('true')
  expect(vi.mocked(invoke).mock.calls.every(([cmd,args])=>['pause_web_chat','web_chat','resize_web_chat'].includes(cmd)
    && !JSON.stringify(args??{}).includes('account'))).toBe(true)
})

it('re-measures the connection bar after a delayed native open',async()=>{
  let finish!:()=>void
  const gate=new Promise<void>(resolve=>{finish=resolve})
  vi.mocked(invoke).mockImplementation(async (cmd,args)=>{
    if(cmd==='web_chat' && (args as {slot:number}).slot===1) await gate
  })
  render(<WebChats project="reflow" close={()=>{}}/>)
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('web_chat',expect.objectContaining({slot:1})))
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(left,200,window.innerWidth-left,window.innerHeight-200))
  finish()
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('resize_web_chat',{bounds:expect.objectContaining({top:200/window.innerHeight})}))
})

it('resizes within the chat column, pauses for dialogs, and stays hidden after unmount',async()=>{
  const view = render(<WebChats project="one" initialSlot={3} close={()=>{}} />)
  const args = ()=>({service:'codex',slot:3,bounds:{left:left/window.innerWidth,top:100/window.innerHeight,right:1,bottom:1}})
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('web_chat',args()))
  left = 300
  resize()
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('resize_web_chat',{bounds:args().bounds}))
  const dialog = document.createElement('dialog')
  document.body.append(dialog)
  dialog.open = true
  await waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('pause_web_chat'))
  dialog.remove()
  await waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('web_chat',args()))
  view.unmount()
  await waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('pause_web_chat'))
})

it('remembers only the selected web service and slot by project, with an independent browser fallback',async()=>{
  render(<WebChats project="two" close={()=>{}}/>)
  fireEvent.change(screen.getByLabelText('Веб-сервис'),{target:{value:'kimi'}})
  fireEvent.change(screen.getByLabelText('Веб-профиль'),{target:{value:'4'}})
  await waitFor(()=>expect(remembered('two',2)).toEqual({service:'kimi',slot:4}))
  expect(remembered('other',2)).toEqual({service:'codex',slot:2})
  fireEvent.click(screen.getByLabelText('Открыть сайт в браузере'))
  expect(invoke).toHaveBeenCalledWith('open_codex_web',{target:'browser',service:'kimi'})
  expect(vi.mocked(invoke).mock.calls.some(([,args])=>JSON.stringify(args??{}).includes('two'))).toBe(false)
})

it('rejects invalid stored profiles and does not replace preference if opening fails',async()=>{
  localStorage.setItem('pult.web.third',JSON.stringify({service:'https://example.com',slot:12}))
  vi.mocked(invoke).mockImplementation(async cmd=>{
    if(cmd==='web_chat') throw 'Ошибка сайта'
  })
  render(<WebChats project="third" initialSlot={2} close={()=>{}}/>)
  await screen.findByText('Ошибка сайта')
  expect(remembered('third',1)).toEqual({service:'codex',slot:1})
})

it('serializes a slow native launch and a switch back to Pult',async()=>{
  let finish!: ()=>void
  const delay = new Promise<void>(resolve=>{ finish = resolve })
  vi.mocked(invoke).mockImplementation(async (cmd,args)=>{
    if(cmd === 'web_chat' && (args as {slot:number}).slot === 2) await delay
  })
  const view = render(<WebChats project="slow" initialSlot={2} close={()=>{}}/>)
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('web_chat',expect.objectContaining({slot:2})))
  view.unmount()
  finish()
  await waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('pause_web_chat'))
  expect(remembered('slow')).toEqual({service:'codex',slot:1})
})

it('prefers a matching login over a stale duplicate and never preselects an occupied slot for a new profile', () => {
  const links = {1:{profile:'a',identity:'old'},3:{profile:'a',identity:'new'}}
  expect(slotForProfile(links,'a','new')).toBe(3)
  expect(slotForProfile(links,'b')).toBe(2)
  const full = Object.fromEntries(Array.from({length:9},(_,i)=>[i+1,links[1]]))
  expect(slotForProfile(full,'b')).toBeUndefined()
})
