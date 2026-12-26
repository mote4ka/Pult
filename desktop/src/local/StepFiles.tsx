import { correct, recordCheck, StepChecks, type CheckResult } from './StepChecks'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { FileDiff, GitBranch, RefreshCw } from 'lucide-react'
import { describe } from '../ipc/workspace'
import { CodeView } from '../features/Workbench'
import type { Task } from './queue'

type Review = {
  id:string, step:string, path:string, branch:string, base:string, directory:string,
  diff:string, conflict:string|null, stamp:string,
}
type Decision = {action:'apply'|'discard', id:string, stamp:string}
type Request = Decision | {action:'list'} | {action:'prepare', step:string, path:string, answer:string}

// Paths in a structured reply are choices for the user. Native code
// re-reads the saved reply and validates all names and contents separately.
export function pathsIn(answer:string):string[]|undefined{
  const text=answer.trim().replace(/^`{3}[^\n]*\n([\s\S]*)\n`{3}$/,'$1')
  if(!text.startsWith('{') || !text.includes('pultFiles'))return
  try{
    const value=JSON.parse(text)
    if(!Object.hasOwn(value,'pultFiles'))return
    const entries=value.pultFiles
    if(!Array.isArray(entries) || entries.length>12 || entries.some(v=>!v || typeof v.path!=='string' || typeof v.content!=='string'))return []
    return entries.map(v=>v.path)
  }catch{return}
}

export function StepFiles({project, folder, tasks, disabled, change}:{
  project:string, folder:string, tasks:Task[], disabled:boolean, change?:(tasks:Task[])=>void,
}) {
  const [files, show] = useState<Review[]>()
  const [selection, select] = useState('')
  const [path, name] = useState('')
  const [pending, confirm] = useState<Decision>()
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const [status, report] = useState('')
  const active = useRef(false)
  const mounted=useRef(false)
  useEffect(()=>{
    mounted.current=true
    return ()=>{mounted.current=false}
  },[])
  const available = tasks.filter(t=>t.state==='done' && (!files?.some(f=>f.step===t.id) ||
    pathsIn(t.answer)?.some(path=>!files.some(f=>f.step===t.id && f.path===path))))
  const selected = available.find(t=>t.id===selection) ?? available[0]
  const choices=selected && pathsIn(selected.answer)?.filter(path=>!files?.some(f=>f.step===selected.id && f.path===path))
  const target=choices && !choices.includes(path)?'':path
  const blocked = busy || disabled

  async function send(request:Request, corrected?:Task[]) {
    if (active.current || disabled) return
    active.current=true
    lock(true)
    confirm(undefined)
    fail('')
    report('')
    try {
      const call=(request:Request)=>invoke<Review[]>('plan_files',{project,request})
      const rows=await call(request)
      if (!mounted.current) return
      if (corrected && change) { change(corrected); return }
      if (request.action==='apply' || request.action==='discard') {
        report(request.action==='apply' ? 'Правка применена. Проверьте изменения в Git.' : 'Копия удалена. Проект не изменён.')
        // Removing a competing proposal may clear another step's conflict.
        show(rows.length ? await call({action:'list'}) : [])
      } else {
        show(rows)
        if (request.action==='prepare') name('')
      }
    } catch (e) {
      show(undefined)
      fail(describe(e))
    } finally { active.current=false; lock(false) }
  }
  return <details className="local-card step-files" onToggle={e=>{
    if (e.currentTarget.open) void send({action:'list'})
    else confirm(undefined)
  }}>
    <summary><FileDiff size={16}/> Правки файлов {files?.length ? '· '+files.length : ''}</summary>
    <div className="local-row">
      <small><GitBranch size={14}/> {folder}</small>
      <button className="plain" disabled={blocked} onClick={()=>void send({action:'list'})}><RefreshCw size={14}/> Обновить правки</button>
    </div>
    <small>Попросите агента вернуть текст файла или JSON с несколькими файлами. Сравнение создаёт отдельную копию из HEAD. В основной папке файл изменится только после подтверждения.</small>
    <details><summary>Формат нескольких файлов</summary>
      <code>{JSON.stringify({pultFiles:[{path:'run.py',content:'from tools import add'},{path:'tools.py',content:'def add(x,y): return x+y'}]})}</code>
      <small>Выберите нужные файлы по одному. Для совместной проверки Python подготовьте все нужные модули до применения правок.</small>
    </details>
    {files && selected && <>
      <label>Готовый ответ<select value={selected.id} disabled={blocked} onChange={e=>{select(e.target.value);name('')}}>
        {available.map(t=><option key={t.id} value={t.id}>{tasks.indexOf(t)+1}. {t.role}</option>)}
      </select></label>
      {choices ? <label>Файл из ответа<select value={target} disabled={blocked} onChange={e=>name(e.target.value)}>
        <option value="" disabled>{choices.length?'Выберите файл':'Проверьте формат pultFiles'}</option>
        {choices.map((choice,i)=><option key={i} value={choice}>{choice}</option>)}
      </select></label> : <label>Файл в проекте<input value={path} disabled={blocked} placeholder="src/report.ts" maxLength={1024} onChange={e=>name(e.target.value)}/></label>}
      <button disabled={blocked || !target.trim()} onClick={()=>void send({action:'prepare',step:selected.id,path:target,answer:selected.answer})}>
        Сравнить в отдельной копии
      </button>
    </>}
    {error && <p role="alert" className="warning">{error}</p>}
    {status && <small role="status">{status}</small>}
    {files && !files.length && !selected && <small>Для сравнения нужен завершённый шаг.</small>}
    {files?.map(file=>{
      const task=tasks.find(t=>t.id===file.step)
      const valid=task?.state==='done' && !file.conflict
      return <section key={file.id}>
        <strong>{file.path}</strong>
        <small>{task ? task.role : 'Предыдущий план'} · {file.branch.replace(/^refs\/heads\//,'')} · {file.base.slice(0,8)}</small>
        <small>{file.directory}</small>
        {file.conflict && <p role="alert" className="warning">{file.conflict}</p>}
        <CodeView text={file.diff} diff key={file.stamp}/>
        {change && valid && task && file.path.endsWith('.py') && <StepChecks
          project={project} task={task} file={file} disabled={blocked}
          modules={files.filter(f=>f.step===file.step && f.id!==file.id && !f.conflict && f.path.endsWith('.py'))}
          onBusy={v=>{confirm(undefined);lock(v)}}
          save={(check:CheckResult)=>change(tasks.map(t=>t===task?recordCheck(t,check):t))}
          fix={check=>{
            const next=correct(tasks,task,check)
            if(next!==tasks) void send({action:'discard',id:file.id,stamp:file.stamp},next)
          }} />}
        <div className="local-row">
          {pending?.id===file.id && pending.stamp===file.stamp ? <>
            <span>{pending.action==='apply' ? 'Записать в проект' : 'Удалить только отдельную копию'} · {file.path}?</span>
            <button disabled={blocked || (pending.action==='apply' && !valid)} className="primary" onClick={()=>void send(pending)}>Подтвердить</button>
            <button disabled={blocked} onClick={()=>confirm(undefined)}>Отмена</button>
          </> : <>
            <button disabled={blocked || !valid} className="primary" onClick={()=>confirm({action:'apply',id:file.id,stamp:file.stamp})}>Применить файл</button>
            <button disabled={blocked} onClick={()=>confirm({action:'discard',id:file.id,stamp:file.stamp})}>Отклонить правку</button>
          </>}
        </div>
      </section>
    })}
  </details>
}
