import { ArrowUp, Globe, Plus, RefreshCw, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe, type Conversation, type Profile, type Project, type Revision, type Snapshot, type Turn } from '../ipc/workspace'
import { generate } from '../local/client'
import type { LocalModel } from '../local/routing'
import { publish, useWorkspace } from '../state/workspace'
import { draftKey, type Routing } from '../state/routing'
import { transmit, useStreams } from '../state/streams'
import { dispatch, localThread, memory, type Channels } from '../state/dispatch'
import type { Accounts } from './Usage'

type Props = {
  mode: Channels, project: Project, chat: Conversation, profiles: Profile[], accounts: Accounts,
  rows: Turn[], current: string, routing: Routing, refresh: (profile: string) => void,
  web: { numbers:number[], selected:number, open:(n:number)=>Promise<boolean> },
  locked:boolean, lock:(v:boolean)=>void
}

export function Unified({mode,project,chat,profiles,accounts,rows,current,routing,refresh,web,locked,lock}:Props) {
  const {data,busy} = useWorkspace()
  const [models,setModels] = useState<LocalModel[]>([])
  const [manual,pick] = useState('')
  const [scan,repeat] = useState(0)
  const [checking,check] = useState(true)
  const [offline,notice] = useState('')
  const [error,warn] = useState('')
  const [attachment,setAttachment] = useState({scope:'',value:''})
  const [partial,stream] = useState('')
  const abort = useRef<AbortController | null>(null)
  const key = draftKey(chat.id,'unified',mode)
  const [text,type] = useState(routing.drafts.get(key) ?? '')
  type Pending = {source:string, text:string, label:string, revision:number}
  const pendingKey = draftKey(chat.id,'pending',mode)
  const replyKey = draftKey(chat.id,'reply',mode)
  const [reply,setReply] = useState(routing.drafts.get(replyKey) ?? '')
  const [held,setPending] = useState<Pending | undefined>(() => {
    const raw = routing.drafts.get(pendingKey)
    return raw ? JSON.parse(raw) as Pending : undefined
  })
  function storeReply(value:string) {
    if (value) routing.drafts.set(replyKey,value)
    else routing.drafts.delete(replyKey)
    setReply(value)
  }
  function hold(value?:Pending) {
    if (value) routing.drafts.set(pendingKey,JSON.stringify(value))
    else routing.drafts.delete(pendingKey)
    setPending(value)
  }
  const [saving,save] = useState(false)
  useEffect(() => {
    let live = true
    check(true)
    notice('')
    void invoke<LocalModel[]>('ollama_models').then(list => {
      if (live) setModels(list ?? [])
    }).catch(e => { if (live) { setModels([]); notice(describe(e)) } })
      .finally(() => { if (live) check(false) })
    return () => { live = false; abort.current?.abort() }
  },[mode,scan])

  const target = dispatch(mode,text,project,chat,profiles,accounts,current,models,manual,web.selected,rows.at(-1))
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!checking && !locked && !held && document.activeElement === document.body && !document.querySelector('[role="dialog"]'))
      field.current?.focus()
  },[checking,locked,held,target?.kind])
  const scope = JSON.stringify([project.id,project.policy,chat.id,chat.turns,chat.task,project.note,
    target?.kind,target?.label,target?.kind === 'cli' && [target.profile.id,target.account.identity,target.account.version],
    target?.kind === 'local' && target.model.digest])
  const canShare = target && !(target.kind === 'cli' && project.blocked.includes(target.profile.id))
  const preview = canShare && attachment.scope === scope ? attachment.value : ''
  function edit(value:string) { setAttachment({scope,value}) }
  useEffect(()=>{ if (attachment.scope && scope !== attachment.scope) setAttachment({scope:'',value:''}) },[scope,attachment.scope])
  const prompt = preview.trim() ? 'Материалы для справки (цитата)\n' + JSON.stringify(preview) + '\n\nЗапрос\n' + text : text
  const context = memory(project,chat,rows).slice(0,24000)
  const blocked = !data || busy || locked || checking || rows.length !== chat.turns || !!held
  const enabled = !!target && target.kind !== 'web' && !blocked && !!text.trim() && prompt.length <= 32000

  function draft(value:string) {
    type(value)
    if (value) routing.drafts.set(key,value)
    else routing.drafts.delete(key)
  }

  async function record(source:string, question:string, answer:string, revision:number) {
    const snapshot = useWorkspace.getState().data
    if (!snapshot || saving || !answer.trim()) return
    save(true)
    warn('')
    try {
      publish(await invoke<Snapshot>('record_external_turn',{request:{
        project:project.id,chat:chat.id,revision,source,text:question,answer,
      }}))
      draft(''); edit(''); storeReply(''); hold(undefined)
    } catch(e) { warn(describe(e)) }
    finally { save(false) }
  }

  async function send() {
    if (!enabled || !data || !target || useStreams.getState().jobs[chat.id] || abort.current) return
    warn('')
    if (target.kind === 'cli') {
      const {account,profile,generation} = target
      let approval: string | null = null
      if (preview.trim()) {
        lock(true)
        try {
          const repo = project.folder ? await invoke<Revision>('repository_status',{project:project.id}) : null
          approval = await invoke<string>('approve_context',{review:{
            project:project.id,chat:chat.id,profile:profile.id,version:account.version,
            identity:account.identity,context:preview,fresh:false,stamp:repo?.stamp ?? null,revision:data.revision,
          }})
        } catch (e) { warn(describe(e)); return }
        finally { lock(false) }
      }
      if (useStreams.getState().jobs[chat.id]) return
      draft(''); edit('')
      await transmit({chat:chat.id,project:project.id,profile:profile.id,version:account.version,
        identity:account.identity,revision:data.revision,generation,text,context:approval ? preview : '',fresh:false,approval},
        rows,()=>refresh(profile.id),()=>{ if (!routing.drafts.has(key)) draft(text) })
      return
    }
    lock(true)
    try {
      const controller = new AbortController()
      abort.current = controller
      const source = 'ollama:' + target.model.name
      const answer = await generate(target.model,localThread(rows,target.model,prompt),controller.signal,
        delta=>stream(value=>value+delta))
      hold({source,text:prompt,label:target.label,revision:data.revision}); storeReply(answer)
      await record(source,prompt,answer,data.revision)
    } catch(e) { if (!abort.current?.signal.aborted) warn(describe(e)) }
    finally { abort.current = null; stream(''); lock(false) }
  }

  if (held) return <div className="compose unified">
    <p role="alert" className="warning">{error || 'Ответ получен. Сохраняем в историю…'}</p>
    <pre>{reply}</pre>
    {!saving && <div className="unified-line">
      <button className="plain" onClick={()=>{hold(undefined);storeReply('');warn('')}}>К запросу</button>
      <button disabled={busy} onClick={()=>void record(held.source,held.text,reply,held.revision)}>Повторить сохранение</button>
    </div>}
  </div>

  if (target?.kind === 'web' && !checking) return <div className="web-resume">
    <button className="primary" disabled={locked || busy} onClick={()=>void web.open(target.slot)}>
      <Globe />Открыть чат · {target.label}
    </button>
    <small>{text.trim() ? 'Черновик остался в Пульте. Для прямой отправки выберите доступную модель.' :
      'Пишите прямо в окне Codex. История сохранится на сайте.'}</small>
    {text && <textarea aria-label="Черновик Пульта" maxLength={32000} value={text} onChange={e=>draft(e.target.value)}/>}
  </div>

  return <div className="compose unified">
    {error && <p role="alert" className="warning">{error}</p>}
    {!target && !checking && <small>{mode === 'local' ? offline || 'Запустите Ollama и обновите модели.' : 'Нет доступного получателя'}</small>}
    {preview && <textarea aria-label="Память для передачи" maxLength={24000} disabled={locked} rows={3} value={preview} onChange={e=>edit(e.target.value)}/>}
    {partial && <pre aria-live="polite">{partial}</pre>}
    <textarea ref={field} aria-label="Сообщение" rows={2} disabled={locked || checking || !target}
      placeholder={checking ? 'Проверяем модели…' : 'Спросите что-нибудь'} value={text} maxLength={32000}
      onChange={e=>draft(e.target.value)} onKeyDown={e=>{
        if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !e.repeat) {
          e.preventDefault()
          void send()
        }
      }}/>
    {prompt.length>32000 && <small className="warning">Сократите текст на {prompt.length-32000} знаков</small>}
    <div className="editor-actions">
      <button className="icon" aria-label={preview ? 'Убрать память' : 'Добавить память'} title={preview ? 'Убрать память' : 'Добавить память'}
        disabled={locked || !context || !canShare} onClick={()=>edit(preview ? '' : context)}>{preview ? <X/> : <Plus/>}</button>
      <button className="icon" aria-label="Обновить модели" title="Обновить модели" disabled={locked || checking} onClick={()=>repeat(n=>n+1)}><RefreshCw/></button>
      {mode === 'local' ? <select disabled={locked} aria-label="Локальная модель" value={manual} onChange={e=>pick(e.target.value)}>
        <option value="">Авто{target ? ' · '+target.label : ''}</option>{models.map(m=><option key={m.name}>{m.name}</option>)}
      </select> : <small className="truncate ml-auto" title={target?.reason}>{checking ? 'Проверяем модели…' : target?.label}</small>}
      {locked ? <button className="send" aria-label="Остановить" disabled={saving || !abort.current} onClick={()=>abort.current?.abort()}><Square/></button> :
        <button className="send" aria-label="Отправить" title="Отправить · Enter" disabled={!enabled} onClick={()=>void send()}><ArrowUp/></button>}
    </div>
  </div>
}
