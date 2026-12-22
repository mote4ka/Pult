import { invoke } from '@tauri-apps/api/core'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remembered } from './CodexWeb'
import { WebChats } from './WebChats'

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
