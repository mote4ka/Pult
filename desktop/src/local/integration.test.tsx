import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import App from '../App'
import { useStreams } from '../state/streams'
import { useWorkspace } from '../state/workspace'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true, Channel: class {} }))

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  localStorage.setItem('theme', 'standard')
  localStorage.setItem('pult.release.seen', import.meta.env.VITE_PULT_VERSION)
  useStreams.setState({ jobs: {}, status: {}, errors: {}, views: {} })
  useWorkspace.setState({ data: null, busy: false, error: '', projectId: '', chatId: '' })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const state = {
    revision: 2, imported: false, sourceAvailable: false,
    profiles: [{ id:'p',name:'Account',provider:'codex',enabled:true }],
    chats: [{id:'c',project:'atlas',task:{goal:'',decisions:'',next:''},title:'',turns:0,model:null,effort:null}],
    projects: [{id:'atlas',name:'Atlas',restricted:false,allowed:[],note:'',folder:null,blocked:[],policy:0,pinned:null,turns:0}],
  }
  const status = {ready:true, checkedAt: Math.floor(Date.now()/1000),version:'1',identity:'test',user:'me',plan:'plus',windows:[],
    models:[{id:'codex',label:'Big',default:true,efforts:[],preferred:null},{id:'mini',label:'Small',efforts:[],preferred:null}]}
  vi.mocked(invoke).mockImplementation((async(cmd:string)=>{
    if (cmd==='workspace') return state
    if (cmd==='inspect_profile') return status
    if (cmd==='history') return []
    if (cmd==='ollama_models') return [{name:'local',digest:'abc'}]
    if (cmd==='ollama_chat') return 'Ответ модели'
    if (cmd==='record_external_turn') return state
    if (cmd==='send_message') return state
  }) as typeof invoke)
})
afterEach(cleanup)

it('keeps the generating weights on save retry and drops prior context after a model refresh',async()=>{
  const original = vi.mocked(invoke).getMockImplementation()!
  const a = 'a'.repeat(64), b = 'b'.repeat(64)
  let digest = a
  let failed = false
  vi.mocked(invoke).mockImplementation((async(cmd:string,args)=>{
    if (cmd==='ollama_models') return [{name:'quick',digest:a},{name:'coder',digest}]
    if (cmd==='workspace') {
      const state = await original(cmd) as {chats:object[]}
      return {...state,chats:state.chats.map(chat=>({...chat,turns:1}))}
    }
    if (cmd==='history') return [{id:1,profile:'ollama:coder',model:'coder',digest:a,
      text:'marker A',answer:'first answer',state:'done',created:1,context:'',error:''}]
    if (cmd==='record_external_turn' && !failed) {failed=true;throw new Error('busy')}
    return original(cmd,args)
  }) as typeof invoke)
  render(<App/>)
  await screen.findByText('Big')
  fireEvent.change(screen.getByLabelText('Получатель'), {target:{value:'local'}})
  await screen.findByText('Авто · quick')
  const field = screen.getByLabelText('Сообщение')
  fireEvent.change(field,{target:{value:'Продолжи'}})
  await screen.findByText('Авто · coder')
  digest = b
  fireEvent.click(screen.getByLabelText('Обновить модели'))
  await screen.findByText('Авто · quick')
  fireEvent.change(screen.getByLabelText('Локальная модель'),{target:{value:'coder'}})
  fireEvent.keyDown(field,{key:'Enter'})
  const retry = await screen.findByText('Повторить сохранение')
  expect(invoke).toHaveBeenCalledWith('ollama_chat', expect.objectContaining({
    model:{name:'coder',digest:b},messages:[{role:'user',content:'Продолжи'}]
  }))
  digest = a
  fireEvent.click(retry)
  await waitFor(()=>expect(vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='record_external_turn')
    .map(([,args])=>args)).toEqual(Array(2).fill({request:{source:'ollama:coder',digest:b,
      text:'Продолжи',answer:'Ответ модели',project:'atlas',chat:'c',revision:2}})))
  expect(vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='ollama_chat')).toHaveLength(1)
})

it('keeps Auto independent from Ollama even for short questions and chooses the fast signed-in model',async()=>{
  render(<App/>)
  await screen.findByText('Big')
  fireEvent.change(screen.getByLabelText('Получатель'), {target:{value:'auto'}})
  const field = screen.getByLabelText('Сообщение')
  fireEvent.change(field,{target:{value:'Привет'}})
  await screen.findByText('Small')
  fireEvent.keyDown(field,{key:'Enter'})
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('send_message', expect.objectContaining({request:expect.objectContaining({
    profile:'p', generation:{model:'mini',effort:null}
  })})))
  expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd.startsWith('ollama_'))).toBe(false)
})
it('isolates the local draft and uses economy mode for explicit local sends',async()=>{
  render(<App/>)
  await screen.findByText('Big')
  fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value:'private draft'}})
  fireEvent.change(screen.getByLabelText('Получатель'), {target:{value:'local'}})
  await screen.findByText('Авто · local')
  const field = screen.getByLabelText('Сообщение')
  expect((field as HTMLTextAreaElement).value).toBe('')
  fireEvent.change(field,{target:{value:'Привет'}})
  fireEvent.keyDown(field,{key:'Enter'})
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('ollama_chat', expect.objectContaining({
    economy:true, messages:[{role:'user',content:'Привет'}]
  })))
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('record_external_turn', {request:{
    source:'ollama:local',digest:'abc',project:'atlas',chat:'c',revision:2,text:'Привет',answer:'Ответ модели'
  }}))
  fireEvent.change(screen.getByLabelText('Получатель'),{target:{value:'p'}})
  await screen.findByDisplayValue('private draft')
})
