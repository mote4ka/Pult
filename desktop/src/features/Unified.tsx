import { ArrowUp, RefreshCw, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe, type Conversation, type Project, type Snapshot, type Turn } from '../ipc/workspace'
import { Economy } from '../local/Economy'
import { generate } from '../local/client'
import { route, type LocalModel } from '../local/routing'
import { publish, useWorkspace } from '../state/workspace'
import { draftKey, type Routing } from '../state/routing'
import { continuesLocal, localThread } from '../state/dispatch'
import { LinkAttachment } from './LinkAttachment'

type Props = {
  project: Project, chat: Conversation, rows: Turn[], routing: Routing,
  locked: boolean, lock: (value: boolean) => void
}
type Pending = {source:string, digest:string, text:string, answer:string, revision:number}

// This composer is mounted only on explicit selection. Its draft is separate
// from every signed-in account and the response joins the same SQLite history.
export function Unified({project,chat,rows,routing,locked,lock}: Props) {
  const {data,busy} = useWorkspace()
  const [models,setModels] = useState<LocalModel[]>([])
  const [manual,pick] = useState('')
  const [scan,repeat] = useState(0)
  const [checking,check] = useState(true)
  const [error,warn] = useState('')
  const [partial,stream] = useState('')
  const [held,hold] = useState<Pending>()
  const abort = useRef<AbortController | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const key = draftKey(chat.id,'ollama','local')
  const [text,type] = useState(routing.drafts.get(key)?.text ?? '')
  const last = rows.at(-1)
  const prior = models.find(m => continuesLocal(last, m))
  const {model} = route(models,manual,text,prior)
  const enabled = !!data && !!model && !locked && !busy && !checking && !!text.trim() && text.length<=32000 && chat.turns===rows.length
  useEffect(() => {
    let live = true
    check(true)
    warn('')
    void invoke<LocalModel[]>('ollama_models').then(list => {
      if (live) setModels(list ?? [])
    }).catch(e => { if (live) { setModels([]); warn(describe(e)) } })
      .finally(() => { if (live) check(false) })
    return () => { live = false; abort.current?.abort() }
  },[scan])
  useEffect(() => {
    if (!locked && !checking && document.activeElement === document.body && !document.querySelector('dialog[open]'))
      field.current?.focus()
  }, [locked,checking])

  function draft(value:string) {
    type(value)
    routing.book.put(key, {text:value,files:[]})
  }
  async function record(reply: Pending) {
    lock(true)
    warn('')
    try {
      publish(await invoke<Snapshot>('record_external_turn',{request:{project:project.id,chat:chat.id,...reply}}))
      hold(undefined)
      draft('')
    } catch(e) { hold(reply); warn(describe(e)) }
    finally { lock(false) }
  }
  async function send() {
    if (!enabled || !data || !model || abort.current) return
    warn('')
    lock(true)
    const controller = new AbortController()
    abort.current = controller
    try {
      const answer = await generate(model,localThread(rows,model,text),controller.signal,delta=>stream(value=>value+delta))
      await record({source:'ollama:'+model.name,digest:model.digest,text,answer,revision:data.revision})
    } catch(e) {
      if (!controller.signal.aborted) warn(describe(e))
    } finally { abort.current = null; stream(''); lock(false) }
  }
  if (held) return <div className="compose">
    <p className="warning" role="alert">{error}</p>
    <pre className="ollama-output">{held.answer}</pre>
    <button disabled={locked || busy} onClick={()=>void record(held)}>Повторить сохранение</button>
    <button className="plain" disabled={locked} onClick={()=>{hold(undefined);warn('')}}>К запросу</button>
  </div>
  return <div className="compose ollama-editor">
    {error && <p role="alert" className="warning">{error}</p>}
    {!checking && !model && !error && <small>Нет доступной модели. Запустите Ollama и обновите список.</small>}
    {locked && <pre aria-live="polite" className="ollama-output">{partial || 'Готовим ответ…'}</pre>}
    <LinkAttachment key={key} text={text} disabled={locked || busy} append={draft} />
    <textarea ref={field} aria-label="Сообщение" rows={2} disabled={locked}
      placeholder="Спросите локальную модель" value={text} maxLength={32000}
      onChange={e=>draft(e.target.value)} onKeyDown={e=>{
        if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !e.repeat) {
          e.preventDefault()
          void send()
        }
      }}/>
    <div className="editor-actions">
      <Economy disabled={locked} />
      <button className="icon" aria-label="Обновить модели" title="Обновить модели" disabled={locked || checking} onClick={()=>repeat(n=>n+1)}><RefreshCw/></button>
      <select disabled={locked || checking} aria-label="Локальная модель" value={manual} onChange={e=>pick(e.target.value)}>
        <option value="">{checking ? 'Проверка…' : 'Авто' + (model ? ' · '+model.name : '')}</option>
        {manual && !model && <option value={manual}>{manual} · недоступна</option>}
        {models.map(m=><option key={m.name}>{m.name}</option>)}
      </select>
      {locked ? <button className="send" aria-label="Остановить" onClick={()=>abort.current?.abort()}><Square/></button> :
        <button className="send" aria-label="Отправить" title="Отправить · Enter" disabled={!enabled} onClick={()=>void send()}><ArrowUp/></button>}
    </div>
  </div>
}
