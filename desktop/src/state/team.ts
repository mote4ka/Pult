import { useEffect, useMemo, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { describe, workspace, type ToolAction } from '../ipc/workspace'
import { publishQuota } from './liveQuota'
import type { PoolTarget } from '../features/AccountPool'
import type { Prompt } from './agentPermissions'
import { tr } from '../i18n'
import { useStreams, type Progress } from './streams'
import { publish, useWorkspace } from './workspace'


export type WorkMode = 'isolated' | 'sources' | 'shared'
export type AgentLimits = Record<string, number>

function selectedLimits(value: unknown, profiles: string[]) {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(profiles.flatMap(profile => {
    const n = (value as AgentLimits)[profile]
    return n && Number.isInteger(n) && n >= 1 && n <= 8 ? [[profile, n] as const] : []
  }))
}

export type TeamInput = {
  agentLimits?: AgentLimits,
  mode:WorkMode,
  scope: string, chat: string, leader: PoolTarget, members: PoolTarget[],
  generation: {model:string, effort:string|null, serviceTier?:string},
}
type Assignment = {slot:number, task:string}
type Change = {path:string, slot:number, created:boolean, diff:string}
type Round = {tasks:Assignment[],reports:string[],tokens:(number|null)[],report:string,conflicts:string[]}
export type Verification = {check:string,cwd:string,paths:string[],proof:string,ok:boolean,exit:number|null,summary:string,at:number}
type Outcome = {expires?:number|null,checks?:Verification[],previous?:Round[], written?:string[], tasks:Assignment[], token:string|null, reports:string[], edits:Change[], approved:boolean, report:string, conflicts:string[]}
type Phase = 'planning' | 'running' | 'review' | 'ready' | 'checking' | 'applying' | 'applied' | 'failed'
type Activity = {children?: ToolAction[], stage?:string, detail?:string, done?:boolean, tokens?:number, durationMs?:number}
export type Team = {
  preview?:Change[], selected?:string[], changed?:string[], checks?:Verification[], stale?:boolean, restored?:boolean, discarding?:boolean,
  input:TeamInput, operation:string, phase:Phase, tasks:Assignment[], result?:Outcome,
  round?:number, involved?:number[], permissionSlot?:number, progress:Record<number,Activity>, assignedAt?:number, permission?:Prompt, error?:string, stopping?:boolean,
}
type Update = {slot:number, event:Progress | {kind:'proposalPreview',value:Change[]} | {kind:'conflicts',value:string[]} | {kind:'checks',value:Verification[]} | {kind:'review'} | {kind:'finished',value:boolean} | {kind:'dispatchError',value:string} | {kind:'assignments',value:Assignment[],round?:number}}
type Refresh = (id:string)=>void

// The pool belongs to this project, chat and signed-in leader. Never replace
// unavailable accounts with another login, even if its display name matches.
export function useOrchestrator(scope:string, leader:string) {
  const key = 'pult.orchestrator:' + scope
  type Selection = {members:PoolTarget[], mode:WorkMode, agentLimits:AgentLimits}
  const [change,setChange] = useState<Selection & {key:string}>()
  const {members,mode,agentLimits} = useMemo<Selection>(()=>{
    if (change?.key===key) return change
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? 'null')
      // Older versions saved a bare array. Do not silently expand file access.
      const members = Array.isArray(parsed) ? parsed : parsed?.members
      if (Array.isArray(members) && members.length<=3 && members.every(m=>
        typeof m?.profile==='string' && typeof m.identity==='string' && typeof m.version==='string')) {
        const mode = parsed.mode==='sources' || parsed.mode==='shared' ? parsed.mode : 'isolated'
        return {members,mode,agentLimits:selectedLimits(parsed.agentLimits,[leader,...members.map(m=>m.profile)])}
      }
    } catch { /* Invalid storage cannot grant access. */ }
    return {members:[], mode:'shared', agentLimits:{}}
  },[key,change,leader])
  function save(members:PoolTarget[],mode:WorkMode,limits:AgentLimits) {
    const agentLimits = selectedLimits(limits, members.length ? [leader,...members.map(m=>m.profile)] : [])
    setChange({key,members,agentLimits,mode:members.length ? mode : 'shared'})
    try {
      if (members.length) localStorage.setItem(key,JSON.stringify({members,mode,agentLimits}))
      else localStorage.removeItem(key)
    } catch { /* Use the selection for the current view. */ }
  }
  return {members,mode,agentLimits,save,enabled:members.length>0}
}

export function sameWorker(a:PoolTarget,b:PoolTarget) {
  return a.profile===b.profile && a.version===b.version && a.identity===b.identity
}

export const useTeams = create<{ jobs: Record<string,Team | undefined> }>(()=>({jobs:{}}))
export const teamBusy = (team?:Team) => !!team && ['planning','running','review','checking','applying'].includes(team.phase)
export const teamPending = (team?:Team) => teamBusy(team) || (team?.phase==='ready' && !!team.result?.token)
export const usePendingTeam = () => useTeams(s => Object.values(s.jobs).some(teamBusy))
const current = (id:string)=>useTeams.getState().jobs[id]
function update(chat:string,operation:string,patch:Partial<Team>) {
  const job=current(chat)
  if (job?.operation===operation) useTeams.setState(({jobs})=>({jobs:{...jobs,[chat]:{...job,...patch}}}))
}

// A worker can exit before Codex sends a final event for each child.
function finishActivity(item:Activity):Activity {
  if (!item.children?.some(child=>child.status==='running')) return item
  return {...item,children:item.children.map(child=>child.status==='running' ? {...child,status:'failed'} : child)}
}

function finishProgress(chat:string) {
  return Object.fromEntries(Object.entries(current(chat)?.progress ?? {})
    .map(([slot,item])=>[slot,finishActivity(item)]))
}

function streamFor(job:Team) {
  const channel=new Channel<Update>()
  const {input:{chat},operation}=job
  // Calls on one CLI pipe are sequential. Other slots can ask concurrently.
  const prompts = new Map<number,Prompt>()
  channel.onmessage=({slot,event})=>{
    const active=current(chat)
    if (active?.operation!==operation || !teamBusy(active)) return
    const account=slot===0 ? active.input.leader : active.input.members[slot-1]
    if (!account) return
    const item={...active.progress[slot]}
    if (event.kind==='quota') return publishQuota(account.profile,account.identity,event.value)
    if (event.kind==='permission') {
      if (event.value) prompts.set(slot,event.value)
      else prompts.delete(slot)
      const next = prompts.entries().next().value
      return update(chat,operation,{permission:next?.[1],permissionSlot:next?.[0]})
    }
    if(event.kind==='proposalPreview') return update(chat,operation,{preview:event.value})
    if(event.kind==='checks') return update(chat,operation,{checks:event.value,error:undefined})
    if(event.kind==='conflicts') return update(chat,operation,{changed:event.value,stale:true})
    if (event.kind==='dispatchError') return update(chat,operation,{error:describe(event.value)})
    if (event.kind==='assignments') return update(chat,operation,{
      phase:'running',checks:[],preview:undefined,tasks:event.value,round:event.round ?? (active.round ?? 0)+1,
      involved:[...new Set([...(active.involved ?? []),...event.value.map(t=>t.slot)])],
      progress:{},assignedAt:Date.now(),error:undefined,
    })
    if (event.kind==='review') return update(chat,operation,{phase:'review'})
    if (event.kind==='accepted') item.stage=undefined
    else if (event.kind==='stage') { item.stage=event.value; item.detail=undefined }
    else if (event.kind==='action') {
      const action=event.value
      item.detail=action.detail
      if (action.kind==='subagent') item.children=[...(item.children ?? []).filter(a=>a.id!==action.id),action]
    }
    else if (event.kind==='tokens') item.tokens=event.value
    else if (event.kind==='finished') {
      item.done=event.value
      if (active.assignedAt!=null) item.durationMs=Math.max(0,Date.now()-active.assignedAt)
    }
    else return
    update(chat,operation,{progress:{...active.progress,[slot]:item.done==null ? item : finishActivity(item)}})
  }
  return channel
}


// Called by the normal chat transport so the draft, live answer, history,
// follow-ups and cancellation use the same operation as a solo request.
export function orchestratedSend(input:TeamInput,refresh:Refresh) {
  return async (args:{request:{operation:string},stream:Channel<Progress|string>})=>{
    const {chat,members}=input
    const {operation}=args.request
    if (teamPending(current(chat))) throw new Error(tr('Review pending changes before sending.'))
    const job:Team={input,operation,phase:'planning',tasks:[],progress:{}}
    useTeams.setState(({jobs})=>({jobs:{...jobs,[chat]:job}}))
    try {
      const result=await invoke<Outcome|null>('orchestrate',{...args,members,mode:input.mode,agentLimits:input.agentLimits,updates:streamFor(job)})
      if (result) {
        const tasks=[...(result.previous ?? []).flatMap(r=>r.tasks),...result.tasks]
        update(chat,operation,{phase:'ready',result,tasks:result.tasks,progress:finishProgress(chat),permission:undefined,
          involved:[...new Set(tasks.map(t=>t.slot))],round:(result.previous?.length ?? 0)+1})
      }
      else useTeams.setState(({jobs})=>jobs[chat]?.operation===operation ? {jobs:{...jobs,[chat]:undefined}} : {})
    } catch(e) {
      update(chat,operation,{phase:'failed',progress:finishProgress(chat),error:describe(e),permission:undefined})
      throw e
    } finally {
      const finished = current(chat)
      if (finished?.operation === operation && finished.phase === 'failed' && !finished.tasks.length) {
        // A preflight check may invalidate a worker before assignments arrive.
        for (const member of members) refresh(member.profile)
      }
      for (const slot of finished?.operation === operation ? finished.involved ?? [] : []) {
        const account=members[slot-1]
        if (account) refresh(account.profile)
      }
    }
  }
}

type Recovery = { saved: {
  leader: PoolTarget & {chat:string,project:string,operation:string,generation:TeamInput['generation']},
  members:PoolTarget[], mode:WorkMode, result:Outcome,
}, status:{stale:boolean,changed?:string[]}|null }

export function useRestoreTeam(chat:string,project:string,workspaceId:string|undefined,draftKey:(chat:string,profile:string,identity:string)=>string){
  const [loaded,setLoaded]=useState('')
  const key=JSON.stringify([workspaceId,project,chat])
  useEffect(()=>{
    if (!workspaceId) return
    if (current(chat)) { setLoaded(key); return }
    let cancelled=false
    void invoke<Recovery|null>('pending_team',{chat}).then(data=>{
      if(cancelled || current(chat) || !data?.saved) return
      const {leader,members,mode,result}=data.saved
      if(leader.project!==project || leader.chat!==chat || !result.token) return
      const scope=JSON.stringify([workspaceId,project,draftKey(chat,leader.profile,leader.identity)])
      const tasks=[...(result.previous ?? []).flatMap(r=>r.tasks),...result.tasks]
      const job:Team={
        input:{chat,scope,members,mode,leader,generation:leader.generation},operation:leader.operation,
        phase:'ready',progress:{},tasks:result.tasks,result,involved:[...new Set(tasks.map(t=>t.slot))],
        round:(result.previous?.length ?? 0)+1,restored:true,stale:data.status?.stale ?? true,changed:data.status?.changed,
        selected:result.checks?.at(-1)?.paths,
      }
      useTeams.setState(s=>({jobs:{...s.jobs,[chat]:job}}))
    }).catch(e=>{if(!cancelled) useWorkspace.setState({error:describe(e)})})
      .finally(()=>{if(!cancelled) setLoaded(key)})
    return ()=>{cancelled=true}
  },[chat,project,workspaceId,draftKey,key])
  const active=useTeams(s=>s.jobs[chat])
  useEffect(()=>{
    const expires=active?.result?.expires
    if(!expires || !active?.result?.token || active.phase!=='ready' || active.discarding) return
    const delay=Math.max(0,expires*1000-Date.now()+500)
    const timer=setTimeout(()=>{
      if(current(chat)===active) useTeams.setState(s=>({jobs:{...s.jobs,[chat]:undefined}}))
    },delay)
    return ()=>clearTimeout(timer)
  },[active,chat])
  return !!workspaceId && !active && loaded!==key
}

export function selection(job:Team){
  const paths=job.result?.edits.map(e=>e.path) ?? []
  return job.selected ? paths.filter(path=>job.selected!.includes(path)) : paths
}
export function checkMatches(report:Verification,paths:string[]){
  return paths.length===report.paths.length && paths.every((p,i)=>report.paths[i]===p)
}
export function checked(job:Team){
  const paths=selection(job)
  const checks=job.result?.checks ?? []
  return paths.length>0 && !job.stale && checks.length>0 && checks.every(r=>r.ok && r.proof===checks.at(-1)?.proof && checkMatches(r,paths))
}

export function selectFiles(job:Team,selected:string[]){
  if(job.phase==='ready' && job===current(job.input.chat)) update(job.input.chat,job.operation,{selected,error:undefined})
}

export async function checkTeam(job:Team,check:string,cwd:string) {
  const {input:{chat},result}=job
  const paths=selection(job)
  if(current(chat)!==job || job.phase!=='ready' || job.discarding || !result?.token || !paths.length) return
  const operation=crypto.randomUUID()
  update(chat,job.operation,{phase:'checking',operation,error:undefined,stopping:false,changed:[]})
  try {
    const checks=await invoke<Verification[]>('check_team',{
      operation,token:result.token,selection:{paths,check,cwd},stream:streamFor(current(chat)!),
    })
    update(chat,operation,{phase:'ready',result:{...result,checks},permission:undefined,stale:false,stopping:false})
  } catch(e) {
    update(chat,operation,{phase:'ready',error:describe(e),permission:undefined,stopping:false})
  }
}

export async function applyTeam(job:Team) {
  const {input:{chat},result}=job
  if (current(chat)!==job || job.phase!=='ready' || !result?.token || !result.approved || !checked(job) || job.discarding || result.conflicts.length) return
  const operation=crypto.randomUUID()
  update(chat,job.operation,{phase:'applying',operation,error:undefined,changed:[]})
  try {
    const recorded=await invoke<boolean>('apply_team',{operation,token:result.token,paths:selection(job),stream:streamFor(current(chat)!)})
    update(chat,operation,{phase:'applied',permission:undefined,
      result:{...result,token:null,edits:result.edits.filter(e=>selection(job).includes(e.path))},
      error:recorded ? undefined : tr('Files were applied, but history could not be updated.')})
    if (recorded) {
      useStreams.setState(s => s.views[chat] ? {views:{...s.views,[chat]:{rows:s.views[chat].rows,invalidate:operation}}} : s)
      try { publish(await workspace()) }
      catch (e) { useWorkspace.setState({error:describe(e)}) }
    }
  } catch(e) {update(chat,operation,{phase:'ready',error:describe(e),permission:undefined,stale:true})}
}

export async function stopTeam(job:Team) {
  if (!teamBusy(job)||job.phase==='applying'||job.stopping) return
  update(job.input.chat,job.operation,{stopping:true})
  try {await invoke('cancel_turn',{operation:job.operation})}
  catch(e) {update(job.input.chat,job.operation,{stopping:false,error:describe(e)})}
}

export async function resetTeam(job:Team) {
  const chat=job.input.chat
  if (teamBusy(job)||current(chat)!==job) return
  const pending=teamPending(job)
  const token=job.result?.token
  if (pending && token) {
    if(job.discarding) return
    update(chat,job.operation,{discarding:true})
    try { await invoke('discard_team',{token}) }
    catch (e) {update(chat,job.operation,{discarding:false,error:describe(e)}); return}
    if(current(chat)?.operation!==job.operation) return
  }
  useTeams.setState(({jobs})=>({jobs:{...jobs,[chat]:undefined}}))
}
