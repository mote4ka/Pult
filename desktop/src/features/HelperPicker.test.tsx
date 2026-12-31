import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { HelperPicker } from './HelperPicker'
import { ModelPicker } from './ModelPicker'
import { PermissionCard } from './AgentPermissions'
import { connectAssistant, readDefaultHelper, saveDefaultHelper, selectHelper, services, useAssistant, useHelpers } from '../state/helpers'
import { tr } from '../i18n'

vi.mock('@tauri-apps/api/core', () => ({ invoke:vi.fn(), isTauri:()=>false, Channel:class {} }))
const models = [
  {id:'astra',label:'Astra',default:true,efforts:['high'],preferred:'high'},
  {id:'sol',label:'Sol',default:false,efforts:['low','high'],preferred:'low'},
]
function picker(linked=true) {
  const close=vi.fn()
  render(<HelperPicker scope="scope1" main="Astra" models={models} linked={linked} close={close} />)
  const panel=within(screen.getByRole('dialog'))
  return {
    close, panel, provider:(id:string)=>fireEvent.change(panel.getByLabelText(tr('Provider')),{target:{value:id}}),
    model:async(id:string)=>fireEvent.change(await panel.findByLabelText(tr('Assistant model')),{target:{value:id}}),
    enable:panel.getByText(tr('Enable for this chat')) as HTMLButtonElement,
  }
}
beforeEach(()=>{
  vi.resetAllMocks()
  localStorage.clear()
  useHelpers.setState({choices:{},connections:{},defaultHelper:undefined})
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
})
afterEach(cleanup)

it('keeps main generation separate and scopes the helper to one chat',async()=>{
  const dialog=picker()
  dialog.provider('codex')
  await dialog.model('sol')
  expect(dialog.panel.getByLabelText(tr('Reasoning effort'))).toHaveProperty('value','low')
  expect(dialog.panel.getByText('Codex · Astra')).toBeDefined()
  fireEvent.click(dialog.enable)
  expect(useHelpers.getState().choices).toEqual({scope1:{provider:'codex',model:'sol',effort:'low'}})
  expect(invoke).not.toHaveBeenCalled()
})

it('only loads Ollama on selection and pins the local model digest',async()=>{
  const dialog=picker()
  expect(invoke).not.toHaveBeenCalled()
  const model={name:'llama:3b',digest:'a'.repeat(64)}
  vi.mocked(invoke).mockResolvedValueOnce([model])
  dialog.provider('ollama')
  await dialog.panel.findByText('llama:3b')
  await dialog.model('llama:3b')
  fireEvent.click(dialog.enable)
  expect(useHelpers.getState().choices.scope1).toEqual({provider:'ollama',model})
  expect(invoke).toHaveBeenCalledTimes(1)
})

it('opts into text consultation separately and pins the automatically selected installed worker',async()=>{
  const dialog=picker()
  const qwen={name:'qwen2.5-coder:7b',digest:'a'.repeat(64)}
  const deepseek={name:'deepseek-r1:1.5b',digest:'b'.repeat(64)}
  vi.mocked(invoke).mockResolvedValueOnce([deepseek,qwen])
  dialog.provider('ollama')
  await dialog.panel.findByText(qwen.name)
  const automatic=dialog.panel.getByRole('button',{name:tr('Auto-select installed model')})
  await waitFor(()=>expect(automatic).toHaveProperty('disabled',false))
  fireEvent.click(automatic)
  await waitFor(()=>expect(dialog.panel.getByLabelText(tr('Assistant model'))).toHaveProperty('value',qwen.name))
  const choice=dialog.panel.getByRole('checkbox',{name:tr('Let Codex delegate text tasks to this local model')})
  expect(choice).toHaveProperty('checked',false)
  fireEvent.click(choice)
  await dialog.model(deepseek.name)
  await waitFor(()=>expect(dialog.enable.disabled).toBe(false))
  fireEvent.click(dialog.enable)
  const helper=useHelpers.getState().choices.scope1
  expect(helper).toEqual({provider:'ollama',model:deepseek,consult:true})
  expect(saveDefaultHelper(helper)).toBe(true)
  expect(readDefaultHelper()).toEqual(helper)
  expect(invoke).toHaveBeenCalledTimes(1)
})

it.each(['deepseek','claude','gemini'])('keeps the %s credential out of saved choices and invalidates the handle on disconnect',async(api)=>{
  const dialog=picker()
  dialog.provider(api)
  const field=document.querySelector('input[type=password]') as HTMLInputElement
  expect(field).toBeTruthy()
  vi.mocked(invoke).mockResolvedValueOnce({id:'binding',models:['test-x']})
  fireEvent.change(field,{target:{value:'dummy-local-input'}})
  fireEvent.keyDown(field,{key:'Enter'})
  await dialog.model('test-x')
  fireEvent.click(dialog.enable)
  expect(useHelpers.getState().choices.scope1).toEqual({provider:'cloud',api,model:'test-x',connection:'binding'})
  expect(JSON.stringify(useHelpers.getState())).not.toContain('dummy-local-input')
  vi.mocked(invoke).mockResolvedValueOnce(null)
  const name=services[api as keyof typeof services]
  const button=dialog.panel.getByRole('button',{name:tr('Disconnect {0}',name)})
  fireEvent.click(button)
  await dialog.panel.findByLabelText(tr('API key for {0}',name))
  expect(useHelpers.getState().choices.scope1).toBeUndefined()
})

it('allows a model-free plan only in a linked project',()=>{
  const dialog=picker(false)
  expect(dialog.enable.disabled).toBe(true)
  expect(invoke).not.toHaveBeenCalled()
})

it('opens the assistant from the model menu without switching the main model',()=>{
  const open=vi.fn()
  const pick=vi.fn()
  render(<ModelPicker chat={{id:'x',model:'astra',effort:'high'}} models={models} nextRequest
    disabled={false} onPick={pick} speed={{tier:undefined,toggle:vi.fn()}} verifier={{open}}/>)
  fireEvent.click(screen.getByLabelText(tr('Select model')))
  fireEvent.click(screen.getByLabelText(tr('Assistant')))
  expect(open).toHaveBeenCalledOnce()
  expect(pick).not.toHaveBeenCalled()
})

it('saves a default Codex model, checks the account and supports a chat-specific opt-out', async()=>{
  render(<HelperPicker models={models}/>)
  expect(screen.getByRole('status').textContent).toContain(tr('Off'))
  fireEvent.change(screen.getByLabelText(tr('Provider')),{target:{value:'codex'}})
  fireEvent.change(screen.getByLabelText(tr('Assistant model')),{target:{value:'sol'}})
  fireEvent.change(screen.getByLabelText(tr('Reasoning effort')),{target:{value:'high'}})
  fireEvent.click(screen.getByRole('button',{name:tr('Save as default')}))
  const expected={provider:'codex',model:'sol',effort:'high'}
  expect(readDefaultHelper()).toEqual(expected)
  cleanup()
  useHelpers.setState({defaultHelper:readDefaultHelper()})
  const first=renderHook(()=>useAssistant('scope1',models))
  const second=renderHook(()=>useAssistant('scope2',models))
  const other=renderHook(()=>useAssistant('scope3',models.slice(0,1)))
  expect(first.result.current.helper).toEqual(expected)
  expect(other.result.current.helper).toBeUndefined()
  const chat=picker()
  fireEvent.click(chat.panel.getByText(tr('Disable for this chat')))
  expect(first.result.current.helper).toBeUndefined()
  expect(second.result.current.helper).toEqual(expected)
  act(()=>{saveDefaultHelper({provider:'direct'})})
  expect(first.result.current.helper).toBeUndefined()
  expect(second.result.current.helper).toEqual({provider:'direct'})
  fireEvent.click(chat.panel.getByText(tr('Use default assistant')))
  expect(first.result.current.helper).toEqual({provider:'direct'})
  expect(invoke).not.toHaveBeenCalled()
})

it('preserves local model weights and clears the default without overriding a chat',async()=>{
  const model={name:'test:1b',digest:'f'.repeat(64)}
  vi.mocked(invoke).mockResolvedValueOnce([model])
  selectHelper('special',{provider:'direct'})
  render(<HelperPicker models={[]}/>)
  fireEvent.change(screen.getByLabelText(tr('Provider')),{target:{value:'ollama'}})
  await screen.findByText('test:1b')
  fireEvent.change(screen.getByLabelText(tr('Assistant model')),{target:{value:model.name}})
  fireEvent.click(screen.getByText(tr('Save as default')))
  expect(readDefaultHelper()).toEqual({provider:'ollama',model})
  fireEvent.click(screen.getByText(tr('Disable default')))
  expect(readDefaultHelper()).toBeUndefined()
  expect(useHelpers.getState().choices.special).toEqual({provider:'direct'})
})

it('persists no credential or API handle and requires a fresh matching API connection',async()=>{
  vi.mocked(invoke).mockResolvedValueOnce({id:'binding-a',models:['model-a']})
  render(<HelperPicker models={models}/>)
  fireEvent.change(screen.getByLabelText(tr('Provider')),{target:{value:'deepseek'}})
  const field=screen.getByLabelText(tr('API key for {0}','DeepSeek'))
  fireEvent.change(field,{target:{value:'example-credential'}})
  fireEvent.keyDown(field,{key:'Enter'})
  fireEvent.change(await screen.findByLabelText(tr('Assistant model')),{target:{value:'model-a'}})
  fireEvent.click(screen.getByText(tr('Save as default')))
  const saved={provider:'cloud',api:'deepseek',model:'model-a'}
  expect(readDefaultHelper()).toEqual(saved)
  expect(JSON.stringify(localStorage)).not.toMatch(/binding-a|example-credential|connection/)
  cleanup()
  useHelpers.setState({connections:{},defaultHelper:readDefaultHelper()})
  const chat=renderHook(()=>useAssistant('test',models))
  expect(chat.result.current.helper).toBeUndefined()
  vi.mocked(invoke).mockResolvedValueOnce({id:'binding-b',models:['other']})
  await act(()=>connectAssistant('deepseek','example'))
  expect(chat.result.current.helper).toBeUndefined()
  vi.mocked(invoke).mockResolvedValueOnce({id:'binding-c',models:['model-a']})
  await act(()=>connectAssistant('deepseek','example'))
  expect(chat.result.current.helper).toEqual({...saved,connection:'binding-c'})
})

it('ignores malformed or unavailable stored preferences',()=>{
  saveDefaultHelper({provider:'direct'})
  const key=localStorage.key(0)!
  for (const bad of ['{','null','{"provider":"cloud","api":"constructor","model":"test"}',
    '{"provider":"codex","model":1}', '{"provider":"ollama","model":{"name":"bad"}}']) {
    localStorage.setItem(key,bad)
    expect(readDefaultHelper()).toBeUndefined()
  }
})

it('shows local consultation text without an always-allow button', () => {
    const prompt = { id: 'local', right: 'network', detail: 'Ollama · qwen\n\nReview this snippet', host: false, once: [], onceOnly: true } as const
    render(<PermissionCard operation="op" prompt={prompt} project="Atlas" profile="Work" />)
    expect(screen.getByText(tr('Approve local model consultation'))).toBeDefined()
    expect(screen.getByText(/Review this snippet/)).toBeDefined()
    expect(screen.queryByRole('button', { name: tr('Always allow') })).toBeNull()
    fireEvent.click(screen.getByText(tr('Allow once')))
    expect(invoke).toHaveBeenCalledWith('answer_permission', { operation: 'op', id: 'local', decision: 'once' })
  })
