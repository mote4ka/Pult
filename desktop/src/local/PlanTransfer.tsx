import { useState } from 'react'
import { decryptDraft, draftOf, encryptDraft, imported, swap, type Draft } from './transfer'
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

export function PlanTransfer({plan,update}:{plan:Plan,update:(value:Partial<Plan>)=>void}){
  const [password,enter]=useState('')
  const [packet,paste]=useState('')
  const [draft,show]=useState<Draft>()
  const [incoming,preview]=useState<Draft>()
  const [status,tell]=useState('')
  const [busy,lock]=useState(false)
  const [deleting,confirm]=useState(false)
  function reset(){
    enter('')
    paste('')
    show(undefined)
    preview(undefined)
    tell('')
    confirm(false)
  }
  async function act(mode:'show'|'encrypt'|'decrypt'|'copy'){
    if(busy)return
    lock(true)
    tell('')
    try{
      if(mode==='show'){
        reset()
        show(draftOf(plan))
      }else if(mode==='encrypt' && draft){
        paste(await encryptDraft(draft,password))
        enter('')
        tell('Пакет зашифрован. Передайте пароль по другому каналу.')
      }else if(mode==='decrypt'){
        preview(await decryptDraft(packet.trim(),password))
        enter('')
      }else if(mode==='copy'){
        await navigator.clipboard.writeText(packet)
        tell('Зашифрованный пакет скопирован.')
      }
    }catch(e){tell(typeof e==='string'?e:mode==='copy'?'Скопируйте пакет вручную.':'Не удалось обработать пакет.')}
    finally{lock(false)}
  }
  return <details className="local-card plan-transfer" onToggle={e=>{if(!e.currentTarget.open)reset()}}>
    <summary>Перенос плана между устройствами</summary>
    <small>Только цель, задания и зависимости. Удалите из них личные данные и ключи. Пароль не сохраняется. Восстановить его через Pult нельзя.</small>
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
    <div className="local-row">
      <button disabled={busy || (!plan.goal.trim() && !plan.tasks.length)} onClick={()=>void act('show')}>Проверить состав экспорта</button>
      {draft && <button disabled={busy} onClick={reset}>К импорту</button>}
    </div>
    {draft && <Preview draft={draft}/>}
    {!incoming && (!draft || !packet) && <label>Пароль для переноса
      <input type="password" autoComplete="new-password" value={password} maxLength={256} placeholder="Не менее 12 символов"
        disabled={busy} onChange={e=>enter(e.target.value)}/>
    </label>}
    {draft && !packet ? <button disabled={busy || password.trim().length<12} onClick={()=>void act('encrypt')}>Зашифровать план</button> :
      <label>Зашифрованный пакет<textarea maxLength={940000} value={packet} readOnly={!!draft} disabled={busy}
        onChange={e=>{preview(undefined);paste(e.target.value);tell('')}}/></label>}
    <div className="local-row">
      {draft && packet && <button disabled={busy} onClick={()=>void act('copy')}>Скопировать пакет</button>}
      {!draft && !incoming && <button disabled={busy || !!plan.alternate || !packet.trim() || password.trim().length<12}
        onClick={()=>void act('decrypt')}>Открыть для просмотра</button>}
      <button className="plain" disabled={busy} onClick={reset}>Очистить поля</button>
    </div>
    {busy && <small role="status">Обработка…</small>}
    {status && <small role="status">{status}</small>}
    {incoming && <>
      {(!!plan.tasks.length || !!plan.goal) && <small className="warning">В проекте уже есть план. При выборе входящей версии текущий план с ответами сохранится как вторая версия на этом устройстве.</small>}
      <Preview draft={incoming}/>
      <small>Модели и память нужно выбрать заново. Шаги не запускаются автоматически. Бюджет проекта сохраняется.</small>
      <div className="local-row">
        <button onClick={reset}>Оставить текущую версию</button>
        <button onClick={()=>update(imported(plan,incoming))}>Выбрать входящую версию</button>
      </div>
    </>}
  </details>
}
