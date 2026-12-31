import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Bot, X } from 'lucide-react'
import { tr, type MessageKey } from '../i18n'
import { messages } from '../messages'
import { describe } from '../ipc/workspace'
import { effortName } from './ModelPicker'
import type { Model } from './Usage'
import { route, type LocalModel } from '../local/routing'
import { useHelpers, useAssistant, helperName, inheritHelper, saveDefaultHelper, supportsAssistant, connectAssistant, selectHelper, services, type Helper, type Api } from '../state/helpers'
import './helpers.css'

type Choice = 'direct' | 'codex' | 'ollama' | Api

type PickerProps = {models:Model[]} & (
  | {scope:string, main:string, linked:boolean, close:()=>void}
  | {scope?:undefined, main?:never, linked?:never, close?:never}
)

export function HelperPicker({scope, models, main, linked, close}:PickerProps) {
  const {helper:current, choice, overridden} = useAssistant(scope,models)
  const [value, change] = useState<Helper | undefined>(current)
  const [provider, setProvider] = useState<Choice>(choice?.provider === 'cloud' ? choice.api : choice?.provider ?? 'direct')
  const [list, setList] = useState<LocalModel[]>([])
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [key, setKey] = useState('')
  const ref = useRef<HTMLDialogElement>(null)
  const api = provider in services ? provider as Api : undefined
  const connections = useHelpers(s=>s.connections)
  const connection = api && connections[api]
  const selected = value?.provider === 'codex' && models.find(m=>m.id===value.model)
  const local = value?.provider==='ollama' && list.find(m=>m.name===value.model.name && m.digest===value.model.digest)
  const valid = provider==='direct' || (selected && value?.provider==='codex' &&
    supportsAssistant(selected,value.effort))
    || local || (value?.provider==='cloud' && value.api===api && value.connection===connection?.id && connection.models.includes(value.model))
  useEffect(()=>{ref.current?.showModal()},[])
  function apply(next?:Helper) {
    if (scope === undefined) {
      if (!saveDefaultHelper(next)) return fail(tr('Could not save the default assistant.'))
      fail('')
      change(next)
      if (!next) { setProvider('direct'); setKey('') }
    } else {
      selectHelper(scope,next)
      close()
    }
  }
  async function refresh() {
    setBusy(true)
    fail('')
    try {
      const tags = await invoke<LocalModel[]>('ollama_models')
      setList(tags)
      if (!tags.length) fail(tr('No local models available.'))
    } catch (e) { setList([]); fail(describe(e)) }
    finally { setBusy(false) }
  }
  useEffect(()=>{ if (provider === 'ollama') void refresh() },[provider])
  async function connect(remove:boolean) {
    if (!api) return
    setBusy(true)
    fail('')
    const credential = key.trim()
    setKey('')
    try {
      await connectAssistant(api,remove ? undefined : credential,remove)
      const {defaultHelper, connections} = useHelpers.getState()
      const saved = defaultHelper?.provider === 'cloud' && defaultHelper.api === api ? defaultHelper : undefined
      const live = connections[api]
      change(saved && live?.models.includes(saved.model) ? {...saved,connection:live.id} : undefined)
    } catch (e) { fail(typeof e === 'string' && Object.hasOwn(messages,e) ? tr(e as MessageKey) : describe(e)) }
    finally { setBusy(false) }
  }
  const contents = <>
    {choice && !current && <p className="warning">{choice.provider === 'cloud' ?
      tr('Reconnect the API to use {0}.',helperName(choice)) : tr('This account does not support the selected assistant.')}</p>}
    <div className="helper-picker">
      <label>{tr('Provider')}
        <select value={provider} disabled={busy} onChange={e=>{
          setProvider(e.currentTarget.value as Choice)
          setKey(''); fail(''); change(undefined)
        }}>
          <option value="direct">{tr('Pult · no model')}</option>
          <option value="codex">Codex</option>
          <option value="ollama">Ollama</option>
          {Object.entries(services).map(([id,name])=><option key={id} value={id}>{name} API</option>)}
        </select>
      </label>
      {provider==='direct' && <small>{tr('Run checks in the given order without spending assistant tokens.')}</small>}
      {provider === 'codex' && <>
        <label>{tr('Assistant model')}<select value={selected ? selected.id : ''} onChange={e=>{
          const m = models.find(m=>m.id===e.currentTarget.value)
          if (m) change({provider,model:m.id,effort:m.preferred && m.efforts.includes(m.preferred) ? m.preferred : m.efforts[0] ?? null})
        }}>
          <option value="" disabled>{tr('Choose a model')}</option>
          {models.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}
        </select></label>
        {selected && value?.provider==='codex' && !!selected.efforts.length && <label>{tr('Reasoning effort')}
          <select value={value.effort ?? ''} onChange={e=>change({...value,effort:e.currentTarget.value})}>
            {selected.efforts.map(item=><option key={item} value={item}>{effortName(item)}</option>)}
          </select>
        </label>}
        <small>{tr('Uses the current Codex account in a separate temporary session.')}</small>
        {!models.length && <small className="warning">{tr('No Codex models available for this account.')}</small>}
      </>}
      {provider === 'ollama' && <>
        <label>{tr('Assistant model')}<select disabled={busy} value={local ? local.name : ''} onChange={e=>{
          const model = list.find(m=>m.name===e.currentTarget.value)
          if (model) change({provider,model,...(value?.provider==='ollama' && value.consult ? {consult:true} : {})})
        }}>
          <option value="" disabled>{tr('Choose a model')}</option>
          {list.map(m=><option key={m.name}>{m.name}</option>)}
        </select></label>
        <button type="button" className="plain" disabled={busy} onClick={()=>void refresh()}>{tr('Refresh local models')}</button>
        <button type="button" className="plain" disabled={busy || !list.length} onClick={()=>{
          const preferred = list.filter(m=>/qwen|deepseek/i.test(m.name))
          const model = route(preferred.length ? preferred : list, '', 'code review').model
          if (model) change({provider,model,...(value?.provider==='ollama' && value.consult ? {consult:true} : {})})
        }}>{tr('Auto-select installed model')}</button>
        {local && value?.provider==='ollama' && <label className="helper-check">
          <input type="checkbox" checked={value.consult === true} onChange={e=>
            change({...value,consult:e.currentTarget.checked})}/>
          {tr('Let Codex delegate text tasks to this local model')}
        </label>}
        <small>{tr('Each consultation shows exactly what will be shared and requires your approval. No API key, cloud fallback, automatic downloads or file access.')}</small>
      </>}
      {api && <>
        <small>{tr('Separate API billing. Keys stay in memory. Disconnecting affects future requests in all chats.')}</small>
        {connection ? <>
          <label>{tr('Assistant model')}<select value={value?.provider==='cloud' && value.connection===connection.id ? value.model : ''}
            onChange={e=>change({provider:'cloud',api,model:e.currentTarget.value,connection:connection.id})}>
            <option value="" disabled>{tr('Choose a model')}</option>
            {connection.models.map(id=><option key={id}>{id}</option>)}
          </select></label>
          <button type="button" className="plain" disabled={busy} onClick={()=>void connect(true)}>{tr('Disconnect {0}',services[api])}</button>
        </> : <>
          <label>{tr('API key for {0}',services[api])}<input type="password" autoComplete="off" spellCheck={false} value={key}
            maxLength={512} onKeyDown={e=>{if(e.key==='Enter' && !busy && key.trim()) void connect(false)}} onChange={e=>setKey(e.currentTarget.value)} /></label>
          <button type="button" disabled={busy || !key.trim()} onClick={()=>void connect(false)}>{tr('Connect {0}',services[api])}</button>
        </>}
      </>}
      {busy && <small role="status">{tr('Loading models…')}</small>}
      {error && <small className="warning" role="alert">{error}</small>}
    </div>
    {provider!=='direct' && <p>{value?.provider==='ollama' && value.consult ? tr('Checks share only their names and test counts. Text consultations are separately approved.') : tr('The assistant orders checks and may review skipped tests once per batch. Only check names and test counts are shared.')}</p>}
    <p>{tr('Pult runs delegated tests, builds and public GitHub Actions checks. On failure it stops and returns the error to the main model.')}</p>
    {linked === false && <p className="warning">{tr('Link a project folder to delegate checks.')}</p>}
    {scope !== undefined && <small>{tr('Applies to new messages in this chat until you quit Pult.')}</small>}
    <div className="actions">
      {scope !== undefined && overridden && <button type="button" className="plain" onClick={()=>{
        inheritHelper(scope)
        close()
      }}>{tr('Use default assistant')}</button>}
      {choice && <button type="button" className="plain" disabled={busy} onClick={()=>apply()}>
        {scope === undefined ? tr('Disable default') : tr('Disable for this chat')}
      </button>}
      <button type="button" className="primary" disabled={linked === false || busy || !valid}
        onClick={()=>apply(provider==='direct'?{provider}:value)}>
        {scope === undefined ? tr('Save as default') : tr('Enable for this chat')}
      </button>
    </div>
  </>
  if (scope === undefined) return <section className="assistant-settings">
    <div role="status" className="helper-main">
      {tr('Default assistant')} <strong>{choice ? helperName(choice) : tr('Off')}</strong>
    </div>
    <p>{tr('Applies to new requests in linked projects unless you choose otherwise in the chat. Queued messages keep their original selection.')}</p>
    {contents}
  </section>
  return <dialog ref={ref} className="helper-dialog" aria-label={tr('Assistant')} onCancel={close}
    onKeyDown={e=>e.stopPropagation()} onPointerDown={e=>{
      if(e.target!==ref.current || busy) return
      const {top,right,bottom,left}=e.currentTarget.getBoundingClientRect()
      if(e.clientX<left || e.clientX>right || e.clientY<top || e.clientY>bottom) close()
    }}>
    <header><h2><Bot aria-hidden="true"/>{tr('Assistant')}</h2>
      <button className="icon" type="button" onClick={close} aria-label={tr('Close')}><X /></button></header>
    <div className="helper-main">{tr('Main model')} <strong>Codex · {main}</strong></div>
    {contents}
  </dialog>
}
