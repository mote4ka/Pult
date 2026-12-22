import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe, type Conversation, type Profile, type Project, type Revision, type Snapshot, type Turn } from '../ipc/workspace'
import { generate } from '../local/client'
import type { LocalModel } from '../local/routing'
import { publish, useWorkspace } from '../state/workspace'
import { draftKey, type Routing } from '../state/routing'
import { transmit, useStreams } from '../state/streams'
import { dispatch, memory, type Channels } from '../state/dispatch'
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
  const [checking,check] = useState(mode !== 'website')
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
  function paste(value:string) {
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
  const pref = 'web-route:' + project.id + ':'
  const [slots,assign] = useState(() => {
    function load(role:string) {
      const saved = Number(localStorage.getItem(pref + role))
      return web.numbers.includes(saved) ? saved : web.selected
    }
    return {Fast:load('Fast'),Coding:load('Coding')}
  })
  useEffect(() => {
    if (mode === 'website') return
    let live = true
    check(true)
    notice('')
    void invoke<LocalModel[]>('ollama_models').then(list => {
      if (live) setModels(list ?? [])
    }).catch(e => { if (live) { setModels([]); notice(describe(e)) } })
      .finally(() => { if (live) check(false) })
    return () => { live = false; abort.current?.abort() }
  },[mode,scan])

  const target = dispatch(mode,text,project,chat,profiles,accounts,current,models,manual,slots)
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
  const enabled = !!target && !blocked && !!text.trim() && prompt.length <= 32000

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
      draft(''); edit(''); paste(''); hold(undefined)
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
      if (target.kind === 'web') {
        try { await navigator.clipboard.writeText(prompt) }
        catch {
          hold({source:'web:'+target.slot,text:prompt,label:target.label,revision:data.revision})
          warn('Нет доступа к буферу. Раскройте запрос, скопируйте его и откройте сайт.')
          return
        }
        if (await web.open(target.slot)) hold({source:'web:'+target.slot,text:prompt,label:target.label,revision:data.revision})
        return
      }
      const controller = new AbortController()
      abort.current = controller
      const source = 'ollama:' + target.model.name
      const answer = await generate(target.model,[{role:'user',content:prompt}],controller.signal,
        delta=>stream(value=>value+delta))
      hold({source,text:prompt,label:target.label,revision:data.revision}); paste(answer)
      await record(source,prompt,answer,data.revision)
    } catch(e) { if (!abort.current?.signal.aborted) warn(describe(e)) }
    finally { abort.current = null; stream(''); lock(false) }
  }

  return <div className="compose unified">
    {error && <p role="alert" className="warning">{error}</p>}
    {held ? <>
      {held.source.startsWith('web:') && <label>Ответ из <select aria-label="Источник ответа" value={held.source} disabled={saving}
        onChange={e=>hold({...held,source:e.target.value,label:'Web '+e.target.value.slice(4)})}>
        {web.numbers.map(n=><option key={n} value={'web:'+n}>Web {n}</option>)}
      </select></label>}
      <small>{held.label} · {held.source.startsWith('web:') ? 'Проверьте аккаунт и вставьте ответ с сайта. Пульт сохранит его локально.' : 'Ответ получен. Проверьте сохранение.'}</small>
      <details><summary>Исходный запрос</summary><textarea readOnly aria-label="Исходный запрос" value={held.text}/></details>
      <textarea aria-label="Ответ для истории" maxLength={131072} value={reply} disabled={saving} rows={3}
        placeholder="Вставьте ответ сюда" onChange={e=>paste(e.target.value)}/>
      <div className="unified-line">
        <button className="plain" disabled={saving} onClick={()=>{hold(undefined);paste('');warn('')}}>К запросу</button>
        {held.source.startsWith('web:') && <button disabled={saving} onClick={()=>void web.open(Number(held.source.slice(4)))}>Вернуться на сайт</button>}
        <button className="primary" disabled={!reply.trim() || busy || saving} onClick={()=>void record(held.source,held.text,reply,held.revision)}>Сохранить в чат</button>
      </div>
    </> : <>
      <div className="unified-line">
        <strong>{checking ? 'Проверяем Ollama…' : target?.label ?? 'Нет доступного получателя'}</strong>
        {target && <small>{target.reason}</small>}
        {mode === 'local' && <select disabled={locked} aria-label="Локальная модель" value={manual} onChange={e=>pick(e.target.value)}>
          <option value="">Авто</option>{models.map(m=><option key={m.name}>{m.name}</option>)}
        </select>}
        {mode !== 'website' && <button className="plain" disabled={locked || checking} onClick={()=>repeat(n=>n+1)}>Обновить модели</button>}
      </div>
      {!target && !checking && <small>{mode === 'local' ? offline || 'Проверьте службу Ollama и установленные модели.' : 'Проверьте доступ к проекту и вход в Codex.'}</small>}
      {target?.kind === 'web' && <>
        <div className="unified-line">{(['Fast','Coding'] as const).map(role=><label key={role}>
          {role === 'Fast' ? 'Короткие' : 'Код и анализ'} <select disabled={locked} value={slots[role]} onChange={e=>{
            localStorage.setItem(pref+role,e.target.value)
            assign({...slots,[role]:Number(e.target.value)})
          }}>{web.numbers.map(n=><option key={n} value={n}>Web {n}</option>)}</select>
        </label>)}</div>
        <small>Запрос попадёт в буфер обмена. На сайте проверьте аккаунт, вставьте текст и отправьте. Скопируйте ответ и нажмите «В Пульт».</small>
      </>}
      {preview && <textarea aria-label="Память для передачи" maxLength={24000} disabled={locked} rows={3} value={preview} onChange={e=>edit(e.target.value)}/>}
      {partial && <pre aria-live="polite">{partial}</pre>}
      <textarea aria-label="Сообщение" rows={2} disabled={locked} placeholder="Опишите задачу" value={text} maxLength={32000}
        onChange={e=>draft(e.target.value)} onKeyDown={e=>{
          if (e.key==='Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {e.preventDefault(); void send()}
        }}/>
      <div className="unified-line">
        <button className="plain" disabled={locked || !context || !canShare} onClick={()=>edit(preview ? '' : context)}>{preview ? 'Убрать память' : 'Добавить память'}</button>
        {prompt.length>32000 && <small className="warning">Сократите текст на {prompt.length-32000} знаков</small>}
        {locked ? <button disabled={saving || !abort.current} onClick={()=>abort.current?.abort()}>Остановить</button> :
          <button className="primary" disabled={!enabled} onClick={()=>void send()}>{target?.kind==='web' ? 'Скопировать и открыть '+target.label : 'Отправить'}</button>}
      </div>
    </>}
  </div>
}
