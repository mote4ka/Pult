import { useMemo, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { describe, workspace } from '../ipc/workspace'
import { publishQuota } from './liveQuota'
import type { PoolTarget } from '../features/AccountPool'
import type { Prompt } from './agentPermissions'
import { tr } from '../i18n'
import { useStreams, type Progress } from './streams'
import { publish, useWorkspace } from './workspace'


export type WorkMode = 'isolated' | 'sources' | 'shared'
export type TeamInput = {
  mode?:WorkMode,
  scope: string, chat: string, leader: PoolTarget, members: PoolTarget[],
  generation: {model:string, effort:string|null, serviceTier?:string},
}
type Assignment = {slot:number, task:string}
type Change = {path:string, slot:number, created:boolean, diff:string}
type Round = {tasks:Assignment[],reports:string[],tokens:(number|null)[],report:string,conflicts:string[]}
type Outcome = {previous?:Round[], written?:string[], tasks:Assignment[], token:string|null, reports:string[], edits:Change[], approved:boolean, report:string, conflicts:string[]}
type Phase = 'planning' | 'running' | 'review' | 'ready' | 'applying' | 'applied' | 'failed'
type Activity = {stage?:string, detail?:string, done?:boolean, tokens?:number, durationMs?:number}
export type Team = {
  input:TeamInput, operation:string, phase:Phase, tasks:Assignment[], result?:Outcome,
  round?:number, involved?:number[], permissionSlot?:number, progress:Record<number,Activity>, assignedAt?:number, permission?:Prompt, error?:string, stopping?:boolean,
}
type Update = {slot:number, event:Progress | {kind:'review'} | {kind:'finished',value:boolean} | {kind:'dispatchError',value:string} | {kind:'assignments',value:Assignment[],round?:number}}
type Refresh = (id:string)=>void

// The pool belongs to this project, chat and signed-in leader. Never replace
// unavailable accounts with another login, even if its display name matches.
export function useOrchestrator(scope:string) {
  const key = 'pult.orchestrator:' + scope
  type Selection = {members:PoolTarget[], mode:WorkMode}
  const [change,setChange] = useState<Selection & {key:string}>()
  const {members,mode} = useMemo<Selection>(()=>{
    if (change?.key===key) return change
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? 'null')
      // Older versions saved a bare array. Do not silently expand file access.
      const members = Array.isArray(parsed) ? parsed : parsed?.members
      if (Array.isArray(members) && members.length<=3 && members.every(m=>
        typeof m?.profile==='string' && typeof m.identity==='string' && typeof m.version==='string')) {
        const mode = parsed.mode==='sources' || parsed.mode==='shared' ? parsed.mode : 'isolated'
        return {members,mode}
      }
    } catch { /* Invalid storage cannot grant access. */ }
    return {members:[], mode:'sources'}
  },[key,change])
  function save(members:PoolTarget[],mode:WorkMode) {
    setChange({key,members,mode:members.length ? mode : 'sources'})
    try {
      if (members.length) localStorage.setItem(key,JSON.stringify({members,mode}))
      else localStorage.removeItem(key)
    } catch { /* Use the selection for the current view. */ }
  }
  return {members,mode,save,enabled:members.length>0}
}

export function sameWorker(a:PoolTarget,b:PoolTarget) {
  return a.profile===b.profile && a.version===b.version && a.identity===b.identity
}

export const useTeams = create<{ jobs: Record<string,Team | undefined> }>(()=>({jobs:{}}))
export const teamBusy = (team?:Team) => !!team && ['planning','running','review','applying'].includes(team.phase)
export const teamPending = (team?:Team) => teamBusy(team) || (team?.phase==='ready' && !!team.result?.token)
export const usePendingTeam = () => useTeams(s => Object.values(s.jobs).some(teamPending))
const current = (id:string)=>useTeams.getState().jobs[id]
function update(chat:string,operation:string,patch:Partial<Team>) {
  const job=current(chat)
  if (job?.operation===operation) useTeams.setState(({jobs})=>({jobs:{...jobs,[chat]:{...job,...patch}}}))
}

function streamFor(job:Team) {
  const channel=new Channel<Update>()
  const {input:{chat},operation}=job
  channel.onmessage=({slot,event})=>{
    const active=current(chat)
    if (active?.operation!==operation || !teamBusy(active)) return
    const account=slot===0 ? active.input.leader : active.input.members[slot-1]
    if (!account) return
    const item={...active.progress[slot]}
    if (event.kind==='quota') return publishQuota(account.profile,account.identity,event.value)
    if (event.kind==='permission') return update(chat,operation,{permission:event.value ?? undefined,permissionSlot:event.value ? slot : undefined})
    if (event.kind==='dispatchError') return update(chat,operation,{error:describe(event.value)})
    if (event.kind==='assignments') return update(chat,operation,{
      phase:'running',tasks:event.value,round:event.round ?? (active.round ?? 0)+1,
      involved:[...new Set([...(active.involved ?? []),...event.value.map(t=>t.slot)])],
      progress:{},assignedAt:Date.now(),error:undefined,
    })
    if (event.kind==='review') return update(chat,operation,{phase:'review'})
    if (event.kind==='accepted') item.stage=undefined
    else if (event.kind==='stage') { item.stage=event.value; item.detail=undefined }
    else if (event.kind==='action') item.detail=event.value.detail
    else if (event.kind==='tokens') item.tokens=event.value
    else if (event.kind==='finished') {
      item.done=event.value
      if (active.assignedAt!=null) item.durationMs=Math.max(0,Date.now()-active.assignedAt)
    }
    else return
    update(chat,operation,{progress:{...active.progress,[slot]:item}})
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
      const result=await invoke<Outcome|null>('orchestrate',{...args,members,mode:input.mode ?? 'isolated',updates:streamFor(job)})
      if (result) {
        const tasks=[...(result.previous ?? []).flatMap(r=>r.tasks),...result.tasks]
        update(chat,operation,{phase:'ready',result,tasks:result.tasks,permission:undefined,
          involved:[...new Set(tasks.map(t=>t.slot))],round:(result.previous?.length ?? 0)+1})
      }
      else useTeams.setState(({jobs})=>jobs[chat]?.operation===operation ? {jobs:{...jobs,[chat]:undefined}} : {})
    } catch(e) {
      update(chat,operation,{phase:'failed',error:describe(e),permission:undefined})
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

export async function applyTeam(job:Team) {
  const {input:{chat},result}=job
  if (current(chat)!==job || job.phase!=='ready' || !result?.token || !result.approved || result.conflicts.length) return
  const operation=crypto.randomUUID()
  update(chat,job.operation,{phase:'applying',operation})
  try {
    const recorded=await invoke<boolean>('apply_team',{operation,token:result.token,stream:streamFor(current(chat)!)})
    update(chat,operation,{phase:'applied',permission:undefined,
      error:recorded ? undefined : tr('Files were applied, but history could not be updated.')})
    if (recorded) {
      useStreams.setState(s => s.views[chat] ? {views:{...s.views,[chat]:{rows:s.views[chat].rows,invalidate:operation}}} : s)
      try { publish(await workspace()) }
      catch (e) { useWorkspace.setState({error:describe(e)}) }
    }
  } catch(e) {update(chat,operation,{phase:'failed',error:describe(e),permission:undefined})}
}

export async function stopTeam(job:Team) {
  if (!teamBusy(job)||job.phase==='applying'||job.stopping) return
  update(job.input.chat,job.operation,{stopping:true})
  try {await invoke('cancel_turn',{operation:job.operation})}
  catch(e) {update(job.input.chat,job.operation,{stopping:false,error:describe(e)})}
}

export function resetTeam(job:Team) {
  const chat=job.input.chat
  if (teamBusy(job)||current(chat)!==job) return
  const pending=teamPending(job)
  const token=job.result?.token
  if (pending && token) void invoke('discard_team',{token}).catch(()=>{})
  useTeams.setState(({jobs})=>({jobs:{...jobs,[chat]:undefined}}))
}
