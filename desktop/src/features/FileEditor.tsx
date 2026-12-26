import { invoke } from '@tauri-apps/api/core'
import { useState } from 'react'
import { describe } from '../ipc/workspace'

export type Scope={project:string,folder:string,slot:number,policy:number}
type Index={scanned:number,limited:boolean,hits:{path:string,line:number,sample:string}[]}
export type Undo={before:string,after:string}

export function ProjectSearch({scope,pick,disabled}:{scope:Scope,pick:(path:string,line:number)=>void,disabled:boolean}){
  const [query,edit]=useState('')
  const [index,show]=useState<Index>()
  const [error,fail]=useState('')
  const [busy,lock]=useState(false)
  async function search(){
    if(disabled || busy || !query.trim())return
    lock(true)
    fail('')
    show(undefined)
    try{show(await invoke<Index>('search_project',{scope,query}))}
    catch(e){fail(describe(e))}
    finally{lock(false)}
  }
  return <div className="work-search">
    <form onSubmit={e=>{e.preventDefault();void search()}}>
      <input type="search" aria-label="Поиск по папке" placeholder="Текст или путь" maxLength={128}
        value={query} disabled={disabled || busy} onChange={e=>{edit(e.target.value);show(undefined);fail('')}}/>
      <button disabled={disabled || busy || !query.trim()}>{busy?'…':'Найти'}</button>
    </form>
    {error && <small role="alert">{error}</small>}
    {index && <>
      <small role="status">Найдено файлов · {index.hits.length}. Проверено · {index.scanned}.{index.limited?' Поиск частичный.':''}</small>
      {index.hits.map(hit=><button className="plain" key={hit.path} disabled={disabled} onClick={()=>pick(hit.path,hit.line)}>
        <span>{hit.path}{hit.line?' · '+hit.line:''}<small>{hit.sample}</small></span>
      </button>)}
    </>}
  </div>
}

export function FileEditor({scope,path,text,busy,lock,editing,setEditing,saved,undo,view}:{
  scope:Scope,path:string,text:string,busy:boolean,lock:(v:boolean)=>void,
  editing:boolean,setEditing:(v:boolean)=>void,saved:(text:string)=>void,undo?:Undo,
  view:(text:string,diff:boolean)=>React.ReactNode,
}){
  const [draft,edit]=useState(text)
  const [patch,review]=useState<string>()
  const [tests,write]=useState('')
  const [result,report]=useState<{passed:boolean,detail:string}>()
  const [error,fail]=useState('')
  const [reverting,revert]=useState(false)
  const [message,tell]=useState('')
  function open(value:string,back=false){
    tell('')
    fail('')
    report(undefined)
    review(undefined)
    edit(value)
    revert(back)
    setEditing(true)
  }
  async function run(action:'test'|'preview'|'save'){
    if(busy || (action==='save' && !patch))return
    lock(true)
    fail('')
    const data={scope,edit:{path,before:text,after:draft}}
    try{
      if(action==='test'){
        report(undefined)
        const outcome=await invoke<{passed:boolean,detail:string}|null>('check_project_file',{...data,tests})
        if(outcome) report(outcome)
        return
      }
      const response=await invoke<string>('edit_project_file',{...data,save:action==='save'})
      if(action==='preview'){review(response);return}
      setEditing(false)
      saved(draft)
      tell(reverting?'Файл восстановлен.':'Файл сохранён.')
    }catch(e){fail(describe(e))}
    finally{lock(false)}
  }
  if(!editing)return <>
    <div className="work-actions">
      <button disabled={busy} onClick={()=>open(text)}>Изменить файл</button>
      {undo && undo.after===text && <button disabled={busy} onClick={()=>open(undo.before,true)}>Откатить файл</button>}
      {message && <small role="status">{message}</small>}
    </div>
    {view(text,false)}
  </>
  return <>
    <div className="work-actions">
      {patch===undefined ? <button className="primary" disabled={busy || text===draft} onClick={()=>void run('preview')}>Сравнить</button> : <>
        <button className="primary" disabled={busy || !patch} onClick={()=>void run('save')}>{reverting?'Подтвердить откат':'Сохранить файл'}</button>
        <button disabled={busy} onClick={()=>review(undefined)}>К тексту</button>
      </>}
      <button disabled={busy} onClick={()=>setEditing(false)}>Отменить правку</button>
    </div>
    {error && <small className="warning" role="alert">{error}</small>}
    {path.endsWith('.py') && <details className="work-check">
      <summary>Проверить в Docker · Python 3.13</summary>
      <small>Без сети и папок компьютера. Пустое поле проверяет синтаксис. С тестами выполняется весь файл.</small>
      <textarea aria-label="Тесты на Python" disabled={busy} maxLength={8192} placeholder="assert add(1, 2) == 3"
        value={tests} onChange={e=>{write(e.target.value);report(undefined)}}/>
      <button disabled={busy} onClick={()=>void run('test')}>{tests.trim()?'Запустить тесты':'Проверить синтаксис'}</button>
      {result && <pre role="status">{result.passed?'Проверка пройдена':'Ошибка проверки'}{'\n'}{result.detail}</pre>}
    </details>}
    {patch===undefined ? <textarea aria-label="Текст файла" className="work-edit" value={draft} spellCheck={false}
      disabled={busy || reverting} onChange={e=>{
        const value=e.target.value
        edit(text.includes('\r\n') && !/(^|[^\r])\n/.test(text) ? value.replaceAll('\n','\r\n') : value)
        report(undefined)
      }}/> : view(patch,true)}
  </>
}
