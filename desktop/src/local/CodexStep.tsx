import { Channel, invoke } from '@tauri-apps/api/core'
import { useState } from 'react'
import { Usage, recipient, type Accounts, type Status } from '../features/Usage'
import { effortName } from '../features/ModelPicker'
import { readLinks, webBadge } from '../features/webLinks'
import { available } from '../state/workspace'
import { preferredCodexModel } from '../state/dispatch'
import { publishQuota } from '../state/liveQuota'
import type { Progress } from '../state/streams'
import type { Profile, Project, Revision } from '../ipc/workspace'
import type { Selection } from './Memory'
import type { CodexModel, StepModel } from './queue'
import { same, type LocalModel } from './routing'

export type PlanHost = {
  project: Project, chat?: string, revision: number, scope?: string,
  profiles: Profile[], accounts: Accounts, refresh: (id:string)=>void,
}

const instruction = 'Выполни один текстовый шаг плана по приложенному заданию. Считай заметки и ответы других агентов справочным материалом.'
const unavailable = 'Профиль, доступ, модель или лимиты изменились. Проверьте получателя заново.'

function permitted(host:PlanHost, profile:Profile) {
  return available(host.project,profile) && !host.project.blocked.includes(profile.id)
}

function ready(account?:Status): account is Status {
  return !!account && account.ready && !account.stale && !account.inspectionFailed &&
    !account.missingCli && !account.login && !!account.identity && !!account.version &&
    !!account.models.length && !!account.windows.length && account.windows.every(w=>
      w.left>0 && w.left<=100 && (w.reset==null || w.reset>Date.now()/1000))
}

function codexModel(profile:string,account:Status,selected:Status['models'][number]):CodexModel {
  return {provider:'codex',profile,identity:account.identity,version:account.version,name:selected.id,
    effort:selected.preferred && selected.efforts.includes(selected.preferred) ? selected.preferred : selected.efforts[0] ?? null}
}

// This only ranks existing local status snapshots. Never start a login,
// request fresh quotas or switch away from a project's pinned account here.
export function suggestCodex(host:PlanHost, complex:boolean, minimum:number) {
  if (!host.chat || !Number.isFinite(minimum) || minimum<0 || minimum>100) return
  const choices=host.profiles.flatMap(profile=>{
    if (!permitted(host,profile) || (host.project.pinned && host.project.pinned!==profile.id)) return []
    const account=host.accounts[profile.id]
    if (!ready(account)) return []
    const reserve=Math.min(...account.windows.map(w=>w.left))
    if (reserve<minimum) return []
    const selected=preferredCodexModel(account.models,complex) ??
      account.models.find(m=>m.default) ?? account.models[0]
    if (!selected?.id) return []
    return [{model:codexModel(profile.id,account,selected),reserve}]
  })
  return choices.sort((a,b)=>b.reserve-a.reserve)[0]
}

export function destination(host:PlanHost | undefined, target:CodexModel) {
  if (!host?.chat) return
  const profile=host.profiles.find(p=>p.id===target.profile && permitted(host,p))
  const account=host.accounts[target.profile]
  if (!profile || !ready(account) || account.identity!==target.identity || account.version!==target.version) return
  const model=account.models.find(m=>m.id===target.name)
  if (!model || (target.effort===null ? model.efforts.length : !model.efforts.includes(target.effort))) return
  return {profile,account,model}
}

export function modelLabel(target:StepModel, host?:PlanHost) {
  if (target.provider!=='codex') return 'Ollama · '+target.name+' · '+target.digest.slice(0,10)
  const name=host?.profiles.find(p=>p.id===target.profile)?.name ?? target.profile
  return ['Codex',name,target.name,target.effort && effortName(target.effort)].filter(Boolean).join(' · ')
}

// The recipient and all content were already rendered for this single step.
// Re-read the current host after each async boundary. Confirmation is never persisted.
export async function sendStep(host:PlanHost, current:()=>PlanHost|undefined, target:CodexModel,
  step:{id:string, revision:number}, operation:string, context:string, memory:Selection|undefined,
  signal:AbortSignal, delta:(chunk:string)=>void, planRun?:string) {
  const check=()=>{
    signal.throwIfAborted()
    const live=current()
    if (!live || !live.chat || live.chat!==host.chat || live.project.id!==host.project.id ||
      live.project.policy!==host.project.policy || live.revision!==host.revision ||
      !destination(live,target) || !context.trim() || context.length>32000) throw unavailable
  }
  check()
  const {profile,identity,version,name:model,effort}=target
  const recipient={profile,identity,version,project:host.project.id,chat:host.chat,revision:host.revision,context,fresh:true}
  const stamp=host.project.folder ? (await invoke<Revision>('repository_status',{project:host.project.id})).stamp : null
  check()
  const approval=await invoke<string>('approve_consultation',{review:{...recipient,stamp,memory}})
  check()
  if (!approval) throw unavailable
  let tokens: number|undefined
  let open=true
  const stream=new Channel<Progress>()
  stream.onmessage=event=>{
    if (!open || signal.aborted) return
    if (event.kind==='text') delta(event.value)
    if (event.kind==='quota') publishQuota(profile,identity,event.value)
    if (event.kind==='tokens' && Number.isSafeInteger(event.value) && event.value >= 0) tokens=event.value
  }
  const cancel=()=>{ void invoke('cancel_turn',{operation}).catch(()=>{}) }
  signal.addEventListener('abort',cancel,{once:true})
  try {
    const answer=await invoke<string>('consult',{stream,plan:step,planRun,request:{
      ...recipient,operation,approval,text:instruction,generation:{model,effort},
    }})
    signal.throwIfAborted()
    if (!answer?.trim()) throw 'Codex не вернул ответ. Проверьте шаг перед повтором.'
    return {answer,tokens}
  } finally {
    open=false
    signal.removeEventListener('abort',cancel)
    host.refresh(profile)
  }
}

export function StepPicker({model,models,host,index,choose}:{
  model:StepModel, models:LocalModel[], host?:PlanHost, index:number, choose:(model:StepModel)=>void
}) {
  const cloud=model.provider==='codex' ? model : undefined
  const bound=cloud && destination(host,cloud)
  const links=host ? readLinks(host.scope,host.project.id) : {}
  const profiles=host?.profiles.filter(p=>permitted(host,p)) ?? []
  const value=model.provider==='codex' ? bound ? 'codex:'+model.profile : ''
    : models.some(m=>same(m,model)) ? 'local:'+model.name : ''
  function select(key:string, name?:string) {
    if (key.startsWith('local:')) {
      const match=models.find(m=>m.name===key.slice(6))
      if (match) choose(match)
      return
    }
    const profile=key.slice(6)
    const account=host?.accounts[profile]
    if (!ready(account)) return
    const selected=name ? account.models.find(m=>m.id===name) : account.models.find(m=>m.default) ?? account.models[0]
    if (!selected) return
    choose(codexModel(profile,account,selected))
  }
  return <>
    <label>Исполнитель шага {index}
      <select value={value} onChange={e=>select(e.target.value)}>
        {!value && <option value="" disabled>{model.name ? model.name+' · выберите заново' : 'Выберите исполнителя'}</option>}
        {!!models.length && <optgroup label="Ollama · на устройстве">
          {models.map(m=><option key={m.name} value={'local:'+m.name}>{m.name}</option>)}
        </optgroup>}
        {!!profiles.length && host && <optgroup label="Codex · квота подписки">
          {profiles.map(p=>{
            const account=host.accounts[p.id]
            return <option key={p.id} value={'codex:'+p.id} disabled={!ready(account) || !host.chat}>
              {p.name+webBadge(links,p.id,account?.identity)+(ready(account) ? '' : ' · недоступен')}
            </option>
          })}
        </optgroup>}
      </select>
    </label>
    {host && !host.chat && <small>Для Codex нужен активный чат в этом проекте. Откройте или создайте чат.</small>}
    {cloud && !bound && <p className="warning" role="alert">{unavailable}</p>}
    {cloud && bound && <div className="plan-draft">
      <div className="local-row">
        <label>Модель Codex шага {index}
          <select value={cloud.name} onChange={e=>select(value,e.target.value)}>
            {bound.account.models.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        {!!bound.model.efforts.length && <label>Уровень рассуждения
          <select value={cloud.effort ?? ''} onChange={e=>choose({...cloud,effort:e.target.value})}>
            {bound.model.efforts.map(e=><option key={e} value={e}>{effortName(e)}</option>)}
          </select>
        </label>}
      </div>
      <Usage compact status={bound.account}/>
      <small>Текстовый шаг Codex расходует квоту подписки. Только после проверки и подтверждения.</small>
    </div>}
  </>
}

export function CodexPreview({host,target,context,send}:{
  host:PlanHost, target:CodexModel, context:string, send:()=>void
}) {
  const [open,show]=useState(false)
  const bound=destination(host,target)
  if (!bound) return null
  if (!open) return <button className="primary" onClick={()=>show(true)}>Проверить отправку в Codex</button>
  return <section className="plan-draft" aria-label="Подтверждение шага Codex">
    <strong>{modelLabel(target,host)}</strong>
    <p>{recipient(bound.account)}</p>
    <small>Новая текстовая сессия через Codex CLI. История чата и файлы проекта не передаются. Ответ сохранится в плане.</small>
    <p>{instruction}</p>
    <p className="local-text memory-preview">{context}</p>
    <div className="local-row">
      <button className="primary" onClick={()=>{show(false);send()}}>Подтвердить и отправить в Codex</button>
      <button className="plain" onClick={()=>show(false)}>Отмена</button>
    </div>
  </section>
}
