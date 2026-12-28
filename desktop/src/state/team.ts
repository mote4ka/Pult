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


export type TeamInput = {
  scope: string, chat: string, leader: PoolTarget, members: PoolTarget[],
  generation: {model:string, effort:string|null, serviceTier?:string},
}
type Assignment = {slot:number, task:string}
type Change = {path:string, slot:number, created:boolean, diff:string}
type Outcome = {tasks:Assignment[], token:string|null, reports:string[], edits:Change[], approved:boolean, report:string, conflicts:string[]}
type Phase = 'planning' | 'running' | 'review' | 'ready' | 'applying' | 'applied' | 'failed'
type Activity = {stage?:string, detail?:string, done?:boolean, tokens?:number}
export type Team = {
  input:TeamInput, operation:string, phase:Phase, tasks:Assignment[], result?:Outcome,
  progress:Record<number,Activity>, permission?:Prompt, error?:string, stopping?:boolean,
}
type Update = {slot:number, event:Progress | {kind:'review'} | {kind:'finished',value:boolean} | {kind:'assignments',value:Assignment[]}}
type Refresh = (id:string)=>void

// The pool belongs to this project, chat and signed-in leader. Never replace
// unavailable accounts with another login, even if its display name matches.
export function useOrchestrator(scope:string) {
  const key = 'pult.orchestrator:' + scope
  const [change,setChange] = useState<{key:string, members:PoolTarget[]}>()
  const members = useMemo<PoolTarget[]>(()=>{
    if (change?.key===key) return change.members
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? '[]')
      if (Array.isArray(parsed) && parsed.length<=3 && parsed.every(m=>
        typeof m?.profile==='string' && typeof m.identity==='string' && typeof m.version==='string')) return parsed
    } catch { /* Invalid storage cannot grant access. */ }
    return []
  },[key,change])
  function save(members:PoolTarget[]) {
    setChange({key,members})
    try {
      if (members.length) localStorage.setItem(key,JSON.stringify(members))
      else localStorage.removeItem(key)
    } catch { /* Use the selection for the current view. */ }
  }
  return {members,save,enabled:members.length>0}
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
    if (event.kind==='permission') return update(chat,operation,{permission:event.value ?? undefined})
    if (event.kind==='assignments') return update(chat,operation,{phase:'running',tasks:event.value})
    if (event.kind==='review') return update(chat,operation,{phase:'review'})
    if (event.kind==='accepted') item.stage=undefined
    else if (event.kind==='stage') item.stage=event.value
    else if (event.kind==='action') item.detail=event.value.detail
    else if (event.kind==='tokens') item.tokens=event.value
    else if (event.kind==='finished') item.done=event.value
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
      const result=await invoke<Outcome|null>('orchestrate',{...args,members,updates:streamFor(job)})
      if (result) update(chat,operation,{phase:'ready',result,tasks:result.tasks,permission:undefined})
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
      for (const {slot} of finished?.operation === operation ? finished.tasks : []) {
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
