import { useRef, useState } from 'react'
import { decryptDraft, draftOf, encryptDraft, imported, previewDecisions, swap,
  type Decision, type Draft, type ImportDecision, type LocalDecision } from './transfer'
import type { Plan } from './queue'

function Preview({draft}:{draft:Draft}){
  return <div className="transfer-preview">
    <strong>{draft.goal}</strong>
    {draft.steps.map((s,i)=><div key={i}>
      <strong>{i+1}. {s.role}</strong>
      <p>{s.input}</p><small>{s.expected}</small>
      {!!s.wait.length && <small>После шагов {s.wait.map(n=>n+1).join(', ')}</small>}
    </div>)}
  </div>
}

function DecisionText({item}:{item:Decision}){
  return <span className="transfer-entry">{item.decision}<small>{item.source} · {item.author}</small></span>
}

type Props={
  plan:Plan, update:(value:Partial<Plan>)=>void, entries:LocalDecision[], unavailable:boolean,
  receive:(patch:Partial<Plan>,decisions:ImportDecision[])=>Promise<void>,
}

export function PlanTransfer({plan,update,entries,unavailable,receive}:Props){
  const hasPlan=!!plan.goal.trim() || !!plan.tasks.length
  const [selecting,expand]=useState(false)
  const [sendPlan,include]=useState(hasPlan)
  const [password,enter]=useState('')
  const [packet,paste]=useState('')
  const [draft,show]=useState<Draft>()
  const [incoming,preview]=useState<Draft>()
  const [status,tell]=useState('')
  const [busy,lock]=useState(false)
  const [deleting,confirm]=useState(false)
  const [selected,select]=useState<string[]>([])
  const [accepted,accept]=useState<number[]>([])
  const generation=useRef(0)
  const note:LocalDecision={id:'',version:'',source:'Заметка для агентов',author:'Pult',decision:plan.memory}
  const choices=plan.memory.trim()?[note,...entries]:entries
  const keyOf=(e:LocalDecision)=>JSON.stringify([e.id,e.version])
  const outgoing=choices.filter(e=>selected.includes(keyOf(e)))
  const proposed=previewDecisions(incoming?.decisions??[],entries)
  const selectedImports=proposed.flatMap(({exists,incoming},i)=>!exists && accepted.includes(i)?[incoming]:[])
  const withPlan=!!incoming && (!!incoming.goal.trim() || !!incoming.steps.length)
  function reset(){
    generation.current++
    enter('')
    paste('')
    show(undefined)
    preview(undefined)
    tell('')
    confirm(false)
    expand(false)
    select([])
    accept([])
    include(hasPlan)
  }
  async function act(mode:'show'|'encrypt'|'decrypt'|'copy'){
    if(busy)return
    const id=generation.current
    lock(true)
    tell('')
    try{
      if(mode==='show'){
        show(draftOf(plan,outgoing,sendPlan))
        paste('')
        enter('')
      }else if(mode==='encrypt' && draft){
        const encrypted=await encryptDraft(draft,password)
        if(id!==generation.current)return
        paste(encrypted)
        enter('')
        tell('Пакет зашифрован. Передайте пароль по другому каналу.')
      }else if(mode==='decrypt'){
        const decrypted=await decryptDraft(packet.trim(),password)
        if(id!==generation.current)return
        preview(decrypted)
        accept([])
        enter('')
      }else if(mode==='copy'){
        await navigator.clipboard.writeText(packet)
        if(id===generation.current)tell('Зашифрованный пакет скопирован.')
      }
    }catch(e){if(id===generation.current)tell(typeof e==='string'?e:mode==='copy'?'Скопируйте пакет вручную.':'Не удалось обработать пакет.')}
    finally{lock(false)}
  }
  function apply(usePlan:boolean){
    if(!incoming || busy || (usePlan && plan.alternate))return
    const patch=usePlan?imported(plan,incoming):{}
    if(!selectedImports.length){
      if(usePlan)update(patch)
    }else if(!unavailable){
      void receive(patch,selectedImports)
    }
  }
  return <details className="local-card plan-transfer" onToggle={e=>{if(!e.currentTarget.open)reset()}}>
    <summary>Перенос плана между устройствами</summary>
    <small>Можно передать план и до 12 выбранных записей. Уберите из текста личные данные и ключи. Пароль не сохраняется. Восстановить его через Pult нельзя.</small>
    {plan.alternate && <div>
      <strong>Вторая локальная версия · {plan.alternate.tasks.length} шагов</strong>
      <p>{plan.alternate.goal}</p>
      <div className="local-row">
        <button disabled={busy} onClick={()=>update(swap(plan))}>Поменять версии местами</button>
        {deleting ? <>
          <button disabled={busy} onClick={()=>update({alternate:undefined})}>Удалить вторую версию с ответами</button>
          <button onClick={()=>confirm(false)}>Отмена</button>
        </> : <button disabled={busy} onClick={()=>confirm(true)}>Оставить только текущую</button>}
      </div>
    </div>}
    {!draft && !incoming && <>
      {!!choices.length && <details onToggle={e=>expand(e.currentTarget.open)}>
        <summary>Данные для экспорта · выбрано записей {outgoing.length} / 12</summary>
        {selecting && hasPlan && <label><input type="checkbox" checked={sendPlan} disabled={busy} onChange={e=>include(e.target.checked)}/>Цель, задания и зависимости</label>}
        {selecting && <div className="memory-list">{choices.map(item=>{
          const key=keyOf(item)
          const picked=selected.includes(key)
          return <label key={key} className="transfer-choice">
            <input type="checkbox" checked={picked} disabled={busy || unavailable || (!picked && selected.length>=12)}
              onChange={()=>select(picked?selected.filter(s=>s!==key):[...selected,key])}/>
            <DecisionText item={item}/>
          </label>
        })}</div>}
      </details>}
      <button disabled={busy || (!sendPlan && !outgoing.length) || (!!selected.length && (unavailable || outgoing.length!==selected.length))}
        onClick={()=>void act('show')}>Проверить состав экспорта</button>
    </>}
    {draft && <>
      <Preview draft={draft}/>
      {draft.decisions?.map((item,i)=><DecisionText key={i} item={item}/>)}
      <button disabled={busy} onClick={reset}>Вернуться к выбору</button>
    </>}
    {!incoming && (!draft || !packet) && <label>Пароль для переноса
      <input type="password" autoComplete="new-password" value={password} maxLength={256} placeholder="Не менее 12 символов"
        disabled={busy} onChange={e=>enter(e.target.value)}/>
    </label>}
    {draft && !packet ? <button disabled={busy || password.trim().length<12} onClick={()=>void act('encrypt')}>{draft.decisions?'Зашифровать пакет':'Зашифровать план'}</button> :
      <label>Зашифрованный пакет<textarea maxLength={940000} value={packet} readOnly={!!draft} disabled={busy}
        onChange={e=>{preview(undefined);accept([]);paste(e.target.value);tell('')}}/></label>}
    <div className="local-row">
      {draft && packet && <button disabled={busy} onClick={()=>void act('copy')}>Скопировать пакет</button>}
      {!draft && !incoming && <button disabled={busy || !packet.trim() || password.trim().length<12}
        onClick={()=>void act('decrypt')}>Открыть для просмотра</button>}
      <button className="plain" disabled={busy} onClick={reset}>Очистить поля</button>
    </div>
    {busy && <small role="status">Обработка…</small>}
    {status && <small role="status">{status}</small>}
    {incoming && <>
      {withPlan && hasPlan && <small className="warning">{plan.alternate?'Перед заменой плана оставьте одну локальную версию.':'При выборе входящего плана текущий план с ответами останется второй версией на этом устройстве.'}</small>}
      {withPlan && <Preview draft={incoming}/>}
      {!!proposed.length && <>
        <strong>Выберите записи для памяти проекта</strong>
        <small>Записи добавляются отдельными копиями. Заметка и решения этого проекта сохранятся. Для отправки модели потребуется новый выбор.</small>
        <div className="memory-list">{proposed.map(({others,exists,incoming:item},i)=><div key={i}>
          <label className="transfer-choice">
            <input type="checkbox" disabled={exists || unavailable} checked={!exists && accepted.includes(i)}
              onChange={e=>accept(e.target.checked?[...accepted,i]:accepted.filter(j=>i!==j))}/>
            <DecisionText item={item}/>
          </label>
          {exists?<small>Такая запись уже есть.</small>:!!others.length && <details>
            <summary>Тот же источник и автор, другой текст · сравнить</summary>
            {others.map(e=><DecisionText key={e.id} item={e}/>)}
          </details>}
        </div>)}</div>
      </>}
      {withPlan && <small>Шаги не запускаются автоматически. Бюджет проекта сохраняется. Назначьте исполнителей заново.</small>}
      <div className="local-row">
        <button onClick={reset}>Оставить текущую версию</button>
        {!!proposed.length && <button disabled={!selectedImports.length || unavailable} onClick={()=>apply(false)}>Добавить только записи ({selectedImports.length})</button>}
        {withPlan && <button disabled={!!plan.alternate || (!!selectedImports.length && unavailable)}
          onClick={()=>apply(true)}>{selectedImports.length?'Принять план и записи ('+selectedImports.length+')':'Выбрать входящую версию'}</button>}
      </div>
    </>}
  </details>
}
