import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ArrowUp, ExternalLink, Folder, LoaderCircle, Orbit, Plus, RefreshCw, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { tr, type MessageKey } from '../i18n'
import type { Project } from '../ipc/workspace'
import { Answer } from './Message'
import { useVoiceInput } from './VoiceInput'
import './antigravity.css'

type Saved = { id: string, title: string, folder: boolean }
type Status = { version: string | null, signedIn: boolean, allowed: boolean, needsConsent: boolean, canLink: boolean, sessions: Saved[] }
type Picker = { key: 'model' | 'thought_level' | 'mode', values: [string, string][], current: string }
type Row = { user: boolean, text: string }
type Approval = { ticket: string, title: string, detail: string }
type Event =
  | { type: 'settings', options: Picker[] }
  | { type: 'ready' | 'denied' }
  | ({ type: 'text' } & Row)
  | ({ type: 'permission' } & Approval)
  | { type: 'finished', reason: string }
  | { type: 'tool', id: string, title?: string, status?: string }

const problems: Record<string, MessageKey> = {
  'agy-access': 'Check project permissions and the linked folder.',
  'agy-stale': 'This session is unavailable for this project. Check the folder or start a new chat.',
  'agy-login': 'Sign in to Antigravity again using Google.',
  'agy-busy': 'Another Antigravity operation is running.',
  'agy-protocol': 'Antigravity could not complete the request. Check the CLI version, connection and account limits.',
  'agy-timeout': 'Antigravity stopped responding. Open the chat again to check the result.',
  'agy-offline': 'Antigravity CLI disconnected. Check the installation and try again.',
}
const problem = (e: unknown) => tr(problems[String(e)] ?? 'Could not connect to Antigravity CLI.')
const pickLabels = { model: 'Model', thought_level: 'Thinking level', mode: 'Execution mode' } as const

export function Antigravity({ project, close }: { project: Project, close: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const active = useRef('')
  const [info, setInfo] = useState<Status>()
  const [phase, setPhase] = useState<'loading'|'menu'|'login'|'connecting'|'ready'|'setting'|'sending'|'stopping'|'closing'|'failed'>('loading')
  const [consent, approve] = useState(false)
  const [linked, link] = useState(false)
  const [error, fail] = useState('')
  const [text, draft] = useState('')
  const [rows, update] = useState<Row[]>([])
  const [options, settings] = useState<Picker[]>([])
  const [approvals, ask] = useState<Approval[]>([])
  const [tools, steps] = useState<Record<string, string>>({})
  const [revision, refresh] = useState(0)
  const [confirm, confirmExit] = useState<'close'|'back'>()
  const atMenu = phase === 'menu' || phase === 'login' || phase === 'loading'
  const running = phase === 'sending' || phase === 'stopping'
  const voice = useVoiceInput(field, project.id, phase !== 'ready', draft)
  const blocked = phase !== 'ready' || voice.locked
  const head = approvals[0]
  const binding = { project: project.id, policy: project.policy, consent }
  useEffect(() => {
    const node = box.current!
    node.showModal()
    return () => {
      node.close()
      const operation = active.current
      active.current = ''
      if (operation) void invoke('cancel_turn', { operation }).catch(() => {})
    }
  }, [])
  useEffect(() => {
    let live = true
    setPhase('loading')
    void invoke<Status>('agy_status', { project: project.id, policy: project.policy, consent })
      .then(result => { if (live) setInfo(result) }, e => { if (live) { setInfo(undefined); fail(problem(e)) } })
      .finally(() => { if (live) setPhase('menu') })
    return () => { live = false }
  }, [revision, project.id, project.policy, consent])
  useEffect(() => {
    if (end.current) end.current.parentElement!.scrollTop = end.current.parentElement!.scrollHeight
  }, [rows, tools])
  async function login() {
    if (active.current) return
    const operation = active.current = crypto.randomUUID()
    fail('')
    setPhase('login')
    try { await invoke('agy_login', { ...binding, operation }) }
    catch (e) { if (active.current === operation) fail(problem(e)) }
    finally {
      if (active.current === operation) { active.current = ''; refresh(n => n+1) }
    }
  }
  async function input(input: object) {
    const operation = active.current
    if (!operation) return
    try { await invoke('agy_input', { operation, input }) }
    catch (e) {
      if (active.current === operation) {
        fail(problem(e))
        setPhase('failed')
        void invoke('cancel_turn', { operation }).catch(() => {})
      }
    }
  }
  function back() {
    confirmExit(undefined)
    draft('')
    link(false)
    fail('')
    if (active.current) {
      ask([])
      setPhase('closing')
      void input({ type: 'close' })
    } else refresh(n => n + 1)
  }
  function leave(action: 'close'|'back') {
    if (running || text || voice.locked || phase === 'login') confirmExit(action)
    else if (action === 'back') back()
    else close()
  }
  async function connect(session?: Saved) {
    const linkAllowed = linked && !!info?.canLink
    if (active.current || (session?.folder && !linkAllowed)) return
    const operation = active.current = crypto.randomUUID()
    setPhase('connecting')
    const folder = session?.folder ?? linkAllowed
    link(folder)
    update([])
    ask([])
    settings([])
    steps({})
    fail('')
    const stream = new Channel<Event>()
    stream.onmessage = event => {
      if (active.current !== operation) return
      switch (event.type) {
        case 'ready': setPhase('ready'); break
        case 'settings': settings(event.options); break
        case 'denied': fail(tr('This tool request was declined. Check folder access and the action details.')); break
        case 'permission': ask(prev => [...prev, event]); break
        case 'tool': steps(prev => {
          const label = event.title ?? prev[event.id]
          if (!label) return prev
          return { ...prev, [event.id]: label + (event.status === 'failed' ? ' · ' + tr('Failed') : '') }
        }); break
        case 'text':
          if (event.user && event.text) draft('')
          update(old => {
            const last = old.at(-1)
            if (last && !last.user && !event.user) return [...old.slice(0,-1), { user: last.user, text: last.text + event.text }]
            return [...old, { user: event.user, text: event.text }]
          })
          break
        case 'finished':
          setPhase('ready')
          ask([])
          if (event.reason !== 'end_turn') fail(event.reason === 'cancelled' ? tr('Request stopped.') : tr('Antigravity stopped early. Check the result before continuing.'))
      }
    }
    try {
      await invoke('agy_connect', { request: { ...binding, folder, operation, session: session?.id ?? null }, stream })
      if (active.current === operation) { link(false); refresh(n => n+1) }
    } catch (e) {
      if (active.current === operation) { fail(problem(e)); setPhase('failed') }
    } finally {
      if (active.current === operation) { active.current = ''; ask([]) }
    }
  }
  function send() {
    if (blocked || !text.trim() || !active.current) return
    setPhase('sending')
    steps({})
    fail('')
    void input({ type:'prompt', text })
  }
  function respond(allow: boolean) {
    if (!head) return
    ask(prev => prev.slice(1))
    void input({ type:'respond', ticket:head.ticket, allow })
  }
  return <dialog ref={box} className="agy" aria-label="Google Antigravity"
    onCancel={e => { e.preventDefault(); if (confirm) confirmExit(undefined); else if (!voice.locked) leave('close') }}>
    <div className="agy-top">
      {!atMenu && <button className="icon" aria-label={tr('All Antigravity chats')} onClick={() => leave('back')}><ArrowLeft /></button>}
      <Orbit /><strong>Antigravity</strong><small>{info?.version}</small>
      <span className="truncate">{project.name}</span>
      <button className="icon ml-auto" aria-label={tr('Close')} onClick={() => leave('close')}><X /></button>
    </div>
    {confirm && <div className="agy-confirm" role="alert">
      {tr('Leave this chat? Any running request will stop and unsent text will be lost.')}
      <button className="plain" onClick={()=>confirmExit(undefined)}>{tr('Cancel')}</button>
      <button onClick={()=>confirm === 'back' ? back() : close()}>{tr('Leave chat')}</button>
    </div>}
    {error && <div className="warning" role="alert">{error}</div>}
    {atMenu ? <div className="agy-list">
      <div className="agy-top"><h2>Google Antigravity</h2>
        <button className="icon ml-auto" aria-label={tr('Refresh list')} disabled={phase !== 'menu'} onClick={()=>{ fail('');refresh(n=>n+1) }}><RefreshCw /></button>
      </div>
      {phase === 'loading' ? <p role="status">{tr('Checking…')}</p> : info && <>
        {!info.allowed ? <p className="warning">{tr('Allow network and terminal access in Agent permissions to use Antigravity.')}</p>
          : info.needsConsent ? <>
            <p>{tr('Allow Antigravity CLI to run and use the network until you close this window?')}</p>
            <button className="primary" onClick={()=>approve(true)}>{tr('Allow once')}</button>
          </> : !info.version ? <>
            <p>{tr('Install the official agy CLI, restart Pult and check again.')}</p>
            <button onClick={()=>void invoke('agy_install_guide').catch(e=>fail(problem(e)))}><ExternalLink />{tr('Open installation guide')}</button>
          </> : !info.signedIn ? <>
            <p>{tr('Antigravity uses a separate Google sign-in. Your Codex chats are not shared.')}</p>
            <button className="primary" disabled={phase === 'login'} onClick={()=>void login()}><ExternalLink />{tr('Sign in with Google')}</button>
            {phase === 'login' && <p role="status">{tr('Complete sign-in in your browser')}</p>}
            <small>{tr('You can also run agy login in a terminal, then refresh this page.')}</small>
          </> : <>
            <p>{tr('Chats use the current Google login. Recent titles are saved locally for this project across logins. Codex history and personal memory stay separate.')}</p>
            {project.files && <label className="check"><input type="checkbox" checked={linked && info.canLink} disabled={!info.canLink}
              onChange={e=>link(e.target.checked)} />{tr('Use project folder')} · {project.files}</label>}
            {project.files && !info.canLink && <small>{tr('Connecting the folder requires Full access in Agent permissions.')}</small>}
            <small>{tr('Antigravity uses its own tools and permission rules. A linked folder can be edited directly. Without a folder, the CLI starts in an empty temporary directory.')}</small>
            <button className="primary" onClick={()=>void connect()}><Plus />{tr('New Antigravity chat')}</button>
            {!!info.sessions.length && <h3>{tr('Recent chats')}</h3>}
            {info.canLink && !linked && info.sessions.some(s=>s.folder) &&
              <small>{tr('To reopen a chat with files, select Use project folder.')}</small>}
            {info.sessions.map(s=><button key={s.id} className="plain agy-entry"
              disabled={s.folder && !(linked && info.canLink)} onClick={()=>void connect(s)}>
              {s.folder ? <Folder/> : <Orbit />}<span className="truncate">{s.title}</span><small>{s.folder ? tr('Working folder') : tr('No folder')}</small>
            </button>)}
          </>}
      </>}
    </div> : <>
      <div className="agy-options">
        <small title={linked ? project.files ?? '' : ''}>{linked ? tr('Working folder') : tr('No folder')}</small>
        {options.map(o=><select key={o.key} aria-label={tr(pickLabels[o.key])} title={tr(pickLabels[o.key])} value={o.current}
          disabled={blocked} onChange={e=>{setPhase('setting');void input({type:'select',key:o.key,value:e.target.value})}}>
          {o.values.map(([value,name])=><option key={value} value={value}>{name}</option>)}
        </select>)}
      </div>
      <div className="agy-feed">
        {!rows.length && phase==='ready' && <div className="agy-empty"><Orbit />{tr('Ask Antigravity')}</div>}
        {rows.map((row,i)=>row.user ? <div key={i} className="agy-question">{row.text}</div> :
          <Answer key={i} text={row.text} />)}
        {Object.keys(tools).length>0 && <details><summary>{tr('Tool activity')} · {Object.keys(tools).length}</summary>
          {Object.entries(tools).map(([id,title])=><small key={id}>{title}</small>)}</details>}
        {blocked && !voice.locked && phase!=='failed' && <small role="status"><LoaderCircle className="voice-spin" /> {phase==='connecting' ? tr('Connecting…') : tr('Working…')}</small>}
        <div ref={end} />
      </div>
      {head && <section className="agy-approval">
        <strong>{head.title || tr('Permission request')}</strong>
        <pre>{head.detail}</pre>
        <button onClick={()=>respond(false)}>{tr('Deny')}</button>
        <button className="primary" onClick={()=>respond(true)}>{tr('Allow once')}</button>
      </section>}
      <div className="agy-editor compose">
        {voice.panel}
        <textarea rows={2} ref={field} aria-label={tr('Ask Antigravity')} placeholder={tr('Ask Antigravity')} value={text}
          maxLength={32000} readOnly={blocked} onChange={e=>draft(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}/>
        <div className="agy-buttons">{voice.button}
          {running ? <button className="icon" aria-label={tr('Stop')} disabled={phase==='stopping'} onClick={()=>{setPhase('stopping');ask([]);void input({type:'stop'})}}><Square /></button>
            : <button className="icon primary" aria-label={tr('Send')} disabled={blocked||!text.trim()} onClick={send}><ArrowUp /></button>}
        </div>
      </div>
    </>}
  </dialog>
}
