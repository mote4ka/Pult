import { invoke } from '@tauri-apps/api/core'
import { Check, ChevronDown, ChevronRight, FileCode2, Folder, GitBranch, GitCommitHorizontal, RefreshCw, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { tr } from '../i18n'
import { describe, workingFolders, type Project } from '../ipc/workspace'
import { useAgents } from '../state/agents'
import { useStreams } from '../state/streams'
import { FileEditor, ProjectSearch, type Undo } from './FileEditor'
import './workbench.css'

type GitView = { branch:string, head:string, stamp:string, files:string[], history:string, origin:boolean }
type Mode = 'files' | 'changes' | 'history'

function Tree({ project, slot, path, selected, pick }: {
  project:string, slot:number, path:string, selected:string, pick:(value:string)=>void,
}) {
  const [list, setList] = useState<string[]>()
  const [error, fail] = useState('')
  const [open, expand] = useState<string[]>([])
  useEffect(() => {
    let alive = true
    invoke<string>('browse_project', { project, slot, path:path || '.', listing:true }).then(raw => {
      if (alive) setList((JSON.parse(raw) as string[]).sort((a,b) => Number(b.endsWith('/'))-Number(a.endsWith('/')) || a.localeCompare(b)))
    }).catch(e => { if (alive) fail(describe(e)) })
    return () => { alive=false }
  }, [project,slot,path])
  if (error) return <small className="warning">{error}</small>
  if (!list) return <small>…</small>
  return <div className="work-tree">
    {list.map(entry => {
      const dir = entry.endsWith('/')
      const name = dir ? entry.slice(0,-1) : entry
      const full = path ? path+'/'+name : name
      const expanded = open.includes(full)
      return <div key={full}>
        <button title={full} className="plain" aria-expanded={dir ? expanded : undefined}
          aria-current={selected===full} disabled={entry==='… (limit 300)'}
          onClick={() => dir ? expand(expanded ? open.filter(p => p!==full) : [...open,full]) : pick(full)}>
          {dir ? <>{expanded ? <ChevronDown /> : <ChevronRight />}<Folder /></> : <FileCode2 />}
          <span>{name}</span>
        </button>
        {dir && expanded && <Tree {...{project,slot,selected,pick}} path={full} />}
      </div>
    })}
  </div>
}

export function CodeView({ text, diff, line:target=0 }: { text:string, diff:boolean, line?:number }) {
  const [page, setPage] = useState(Math.floor(Math.max(target-1,0)/500))
  const hit=useRef<HTMLSpanElement>(null)
  useEffect(()=>{hit.current?.scrollIntoView?.({block:'center'})},[target,page])
  const lines = text.split('\n')
  const count = Math.ceil(lines.length/500)
  return <>
    {count>1 && <div className="work-pages">
      <button disabled={!page} onClick={() => setPage(page-1)}>←</button>
      {page+1} / {count}
      <button disabled={page+1>=count} onClick={() => setPage(page+1)}>→</button>
    </div>}
    <pre className="work-code">{lines.slice(page*500,(page+1)*500).map((line,i) =>
      <span ref={page*500+i+1===target ? hit : undefined} className={!diff ? (page*500+i+1===target ? 'work-hit':'') : line.startsWith('+') ? 'ins' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : ''} key={i}>
        <i aria-hidden>{page*500+i+1}</i>{line}{'\n'}
      </span>)}</pre>
  </>
}

export function Workbench({ project, close }: {project:Project,close:()=>void}) {
  const ref = useRef<HTMLDialogElement>(null)
  const folders = workingFolders(project)
  const [slot, setSlot] = useState(1)
  const [mode, change] = useState<Mode>('files')
  const [rev, reload] = useState(0)
  const [path, pick] = useState('')
  const [text, show] = useState<string>()
  const [git, loaded] = useState<GitView>()
  const [chosen, select] = useState<string[]>([])
  const [message, edit] = useState('')
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  const [result, report] = useState('')
  const workers = useAgents(s => !!s.tasks.length)
  const active = useStreams(s => Object.values(s.jobs).some(Boolean)) || workers
  const id = project.id
  const scope={project:id,slot,folder:folders[slot-1]??'',policy:project.policy}
  const [editing,setEditing]=useState(false)
  const [line,focus]=useState(0)
  const undo=useRef(new Map<string,Undo>())
  const fileKey=JSON.stringify([scope,path])
  const held=busy || editing
  function choose(file:string,target=0){
    if(held)return
    if(file!==path) show(undefined)
    pick(file)
    focus(target)
  }
  function reset(next:Mode) {
    focus(0)
    show(undefined)
    pick('')
    change(next)
    loaded(undefined)
    reload(n => n+1)
    select([])
    fail('')
    report('')
  }
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  useEffect(() => {
    if (mode==='files') return
    let alive = true
    invoke<GitView>('git_overview',{ project:id,slot }).then(g => {
      if (alive) { loaded(g); if (mode==='changes') pick(g.files[0] ?? '') }
    }).catch(e => { if (alive) fail(describe(e)) })
    return () => { alive=false }
  }, [mode,id,slot,rev])
  useEffect(() => {
    show(undefined)
    if (!path) return
    let alive = true
    fail('')
    const data = mode==='files' ? invoke<string>('browse_project',{ project:id,slot, path, listing:false })
      : invoke<string>('git_patch',{project:id,slot, path, stamp:git?.stamp})
    data.then(t => { if (alive) show(t) }).catch(e => { if (alive) fail(describe(e)) })
    return () => { alive=false }
  }, [git,mode,path,id,slot])
  async function apply(push:boolean) {
    if (!git || busy || active) return
    lock(true)
    fail('')
    report('')
    try {
      const ok = await invoke<boolean>('git_apply',{ project:id,slot, stamp:git.stamp, files:push ? [] : chosen, message:push ? '' : message.trim(), push })
      if (ok) {
        reset(mode)
        if (!push) edit('')
        report(push ? tr('Push completed') : tr('Commit created'))
      }
    } catch (e) { fail(describe(e)) }
    finally { lock(false) }
  }
  return <dialog ref={ref} className="workbench" aria-label={tr('Workspace')} onCancel={e => { e.preventDefault(); if (!held) close() }}>
    <header>
      <strong className="truncate">{project.name}</strong>
      {(['files','changes','history'] as const).map(tab => <button key={tab} disabled={held}
        className="plain" aria-pressed={mode===tab} onClick={() => { if(mode!==tab) reset(tab) }}>
        {tab==='files' ? tr('Files') : tab==='changes' ? tr('Changes') : tr('Commit history')}</button>)}
      <button className="icon ml-auto" aria-label={tr('Refresh list')} disabled={held} onClick={() => reset(mode)}><RefreshCw /></button>
      <button className="icon" aria-label={tr('Close')} disabled={held} onClick={close}><X /></button>
    </header>
    {folders.length > 1 && <div className="work-branch">
      <Folder /><select aria-label={tr("Working folder")} value={slot} disabled={held}
        className="min-w-0 mt-0" onChange={e => { setSlot(Number(e.target.value)); edit(''); reset(mode) }}>
        {folders.map((folder, i) => <option key={folder} value={i + 1}>{i + 1} · {folder}</option>)}
      </select>
    </div>}
    {git && <div className="work-branch"><GitBranch />{git.branch} · {git.head.slice(0,9)}
      <button className="plain ml-auto" disabled={busy || active || !git.origin} onClick={() => void apply(true)}><Upload />{tr('Push to origin')}</button>
    </div>}
    {error && <p role="alert" className="warning">{error}</p>}
    {result && <p role="status">{result}</p>}
    {mode==='history' ? <div className="work-history">{git?.history.trim().split('\n').map(l =>
      <p key={l}><GitCommitHorizontal /><code>{l.slice(0,9)}</code>{l.slice(41)}</p>)}</div> :
      <div className="work-columns">
        <nav inert={held}>
          {mode==='files' ? <>
            <ProjectSearch scope={scope} pick={choose} disabled={held} key={JSON.stringify([scope,rev])}/>
            <Tree project={id} slot={slot} path="" selected={path} pick={file=>choose(file)} key={rev} />
          </> :
            git?.files.map(file => <div key={file} className="work-item">
              <input aria-label={tr('Include {0}', file)} type="checkbox" disabled={held} checked={chosen.includes(file)}
                onChange={e => select(e.target.checked ? [...chosen,file] : chosen.filter(p => p!==file))} />
              <button className="plain" aria-current={file===path} title={file} onClick={() => pick(file)}>{file}</button>
            </div>)}
        </nav>
        <section>
          {path && <small title={path} className="truncate">{path}</small>}
          {text !== undefined ? mode==='files' ?
            <FileEditor key={fileKey} scope={scope} path={path} text={text} busy={busy || active} lock={lock}
              editing={editing} setEditing={setEditing} undo={undo.current.get(fileKey)}
              view={(value,diff)=><CodeView key={String(diff)+line} text={value} diff={diff} line={diff ? 0 : line}/>}
              saved={next=>{
                undo.current.delete(fileKey)
                if(undo.current.size>=12)undo.current.delete(undo.current.keys().next().value!)
                undo.current.set(fileKey,{before:text,after:next})
                show(next)
                focus(0)
                reload(n=>n+1)
              }}/> : text ? <CodeView key={path} text={text} diff /> : <p>{tr('No text differences')}</p> :
            !error && <div className="empty">{path || (mode==='changes' && !git) ? '…' : mode==='files' ? tr('Select a file') : tr('No changes')}</div>}
        </section>
      </div>}
    {mode==='changes' && git && <footer>
      {active ? <small>{tr('Wait for active operations to finish.')}</small> : <small>{tr('Review each selected file. Git will include all its local changes.')}</small>}
      <input value={message} maxLength={500} disabled={held} placeholder={tr('Commit message')} aria-label={tr('Commit message')} onChange={e => edit(e.target.value)} />
      <button className="primary" disabled={busy || active || !chosen.length || !message.trim()} onClick={() => void apply(false)}>
        <Check />{tr('Commit')} ({chosen.length})</button>
    </footer>}
  </dialog>
}
