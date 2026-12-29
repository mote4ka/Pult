import { publishQuota } from './liveQuota'
import { Channel, invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { describe, type Revision } from '../ipc/workspace'
import type { Progress } from './streams'

export type Consultation = {
  scope: string, operation: string, name: string, profile: string, identity: string,
  model: string, effort: string | null, text: string, answer: string, status: 'running' | 'done' | 'failed',
  started?: number, cancelling?: boolean, error?: string, tokens?: number, stage?: string,
}

export const useConsultations = create<{ jobs: Consultation[] }>(() => ({ jobs:[] }))

function update(operation: string, patch: Partial<Consultation>) {
  useConsultations.setState(({jobs}) => ({jobs:jobs.map(job => job.operation === operation && job.status === 'running'
    ? {...job,...patch} : job)}))
}

export function forget(operation: string) {
  useConsultations.setState(({jobs}) => ({jobs:jobs.filter(job => job.operation !== operation || job.status === 'running')}))
}

export async function stopConsultation(operation: string) {
  update(operation,{cancelling:true})
  try { await invoke('cancel_turn', { operation }) }
  catch (error) { update(operation,{error:describe(error)}) }
}

type Input = Pick<Consultation,'scope'|'name'|'profile'|'identity'|'model'|'effort'|'text'> & {
  project:string, chat:string, revision:number, version:string, context:string, repository:boolean,
}

// Keep temporary results separate from the chat, draft, queue and session cursor.
export async function consult(input: Input, refresh: (id:string) => void) {
  const { scope,name,profile,identity,model,effort,text,chat,project,version,revision,context } = input
  const operation = crypto.randomUUID()
  const job: Consultation = { scope,operation,name,profile,identity,model,effort,text,status:'running',answer:'' }
  useConsultations.setState(({jobs}) => ({jobs:[job,...jobs]}))
  try {
    const recipient = { chat,project,profile,identity,version,revision,context,fresh:true }
    let approval: string | null = null
    if (context) {
      const stamp = input.repository ? (await invoke<Revision>('repository_status',{project})).stamp : null
      approval = await invoke<string>('approve_consultation', { review:{ ...recipient, stamp } })
    }
    if (useConsultations.getState().jobs.some(j => j.operation === operation && j.cancelling)) {
      update(operation,{status:'failed',error:describe('Запрос остановлен.')})
      return
    }
    update(operation,{started:Date.now()})
    const stream = new Channel<Progress>()
    stream.onmessage = event => {
      if (event.kind === 'quota') publishQuota(profile, identity, event.value)
      if (event.kind === 'stage') update(operation,{stage:event.value})
      if (event.kind === 'accepted') update(operation,{stage:undefined})
      if (event.kind === 'tokens') update(operation,{tokens:event.value})
    }
    const answer = await invoke<string>('consult',{ stream,request:{
      ...recipient, text, approval, operation, generation:{model,effort},
    } })
    update(operation,{ answer,status:'done' })
  } catch (error) { update(operation,{status:'failed',error:describe(error)}) }
  finally { refresh(profile) }
}
