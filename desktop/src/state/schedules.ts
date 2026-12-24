import { invoke } from '@tauri-apps/api/core'
import type { Snapshot } from '../ipc/workspace'
import { history } from '../ipc/workspace'
import { useAgents } from './agents'
import { transmit, useStreams } from './streams'
import type { Routing } from './routing'
import { useWorkspace } from './workspace'
import type { Accounts } from '../features/Usage'

export type Repeat = 'once' | 'daily' | 'weekly'
export type Plan = {
  id: string, version: string, state: 'active' | 'running' | 'paused' | 'failed' | 'done',
  input: { project: string, chat: string, profile: string, identity: string, policy: number,
    model: string, effort: string | null, text: string, due: number, repeat: Repeat },
  operation: string | null, last: number | null,
}

type Action = { type: 'list' } | { type: 'create', input: Plan['input'], consent: boolean }
  | { type: 'pause' | 'resume' | 'delete' | 'finish', version: string }
  | { type: 'claim', version: string, next: number | null }

export const changeSchedule = (action: Action) => invoke<Plan[]>('schedules', { action })

// Wall-clock dates preserve the chosen local hour across daylight-saving changes.
// A whole interval of missed occurrences produces at most one dispatch.
export function nextDue(due: number, repeat: Repeat, now: number) {
  if (repeat === 'once') return null
  const days = repeat === 'weekly' ? 7 : 1
  const date = new Date(due)
  const periods = Math.max(1, Math.floor((now - due) / (days * 86400000)))
  date.setDate(date.getDate() + periods * days)
  while (date.getTime() <= now) date.setDate(date.getDate() + days)
  return date.getTime()
}

export type ScheduleContext = {
  data: Snapshot, routing: Routing, accounts: Accounts, checking: Set<string>,
  reviewing?: string, background: boolean, refresh: (id: string) => void,
}
function occupied(id: string) {
  return !!useStreams.getState().jobs[id] || useAgents.getState().tasks.some(t => t.chat === id)
}

export async function dueTask(plan: Plan, ctx: ScheduleContext, now: number) {
  const { data, routing, accounts, checking, reviewing, background, refresh } = ctx
  const { input, version } = plan
  if (useWorkspace.getState().busy || occupied(input.chat)) return
  if (plan.state === 'running') {
    // Reconcile after a restart without replaying an ambiguous submission.
    if (plan.last && now - plan.last > 60_000) await changeSchedule({ type: 'finish', version })
    return
  }
  if (plan.state !== 'active' || input.due > now || checking.has(input.profile) ||
      reviewing === input.chat || routing.book.queues.chats.has(input.chat)) return
  const project = data.projects.find(p => p.id === input.project)
  const chat = data.chats.find(c => c.id === input.chat && c.project === input.project)
  const route = project && chat && routing.resolve(project, data.profiles, chat)
  const account = accounts[input.profile]
  // A fresh window can list plans before the first profile check even starts.
  // Wait for that check. A disabled or missing profile still pauses the plan.
  if (!account && data.profiles.some(p => p.id === input.profile && p.enabled)) return
  const model = account?.models.find(m => m.id === input.model)
  const pause = async () => { await changeSchedule({ type: 'pause', version }) }
  if (!project || !chat || chat.archived || !route?.profile || route.changed ||
      project.policy !== input.policy || route.current.id !== input.profile ||
      route.current.identity !== input.identity || account?.identity !== input.identity ||
      !account.ready || !model || (chat.model && (chat.model !== model.id || chat.effort !== input.effort)) ||
      (input.effort ? !model.efforts.includes(input.effort) : model.efforts.length > 0)) {
    await pause()
    return
  }
  const rows = await history(input.chat)
  if (occupied(input.chat) || useWorkspace.getState().data?.revision !== data.revision ||
      useWorkspace.getState().busy || routing.book.queues.chats.has(input.chat)) return
  if (rows.length !== chat.turns || chat.interrupted || (rows.length && rows.at(-1)?.state !== 'done')) {
    await pause()
    return
  }
  // The backend changes the version in the same transaction that reserves the
  // occurrence. Other windows cannot use the old version to claim it.
  const claimed = (await changeSchedule({ type:'claim', version,
    next:nextDue(input.due,input.repeat,now) })).find(p => p.id === plan.id)
  if (!claimed?.operation || claimed.state !== 'running') return
  try {
    if (occupied(input.chat) || useWorkspace.getState().busy ||
        useWorkspace.getState().data?.revision !== data.revision || routing.book.queues.chats.has(input.chat)) return
    await transmit({ project: input.project, chat: input.chat, profile: input.profile,
      identity: input.identity, generation: {model:input.model, effort:input.effort},
      text: input.text, revision: data.revision, version: account.version,
      context: '', approval: null, fresh: false }, rows, () => refresh(input.profile),
      () => {}, undefined, undefined, background, claimed.operation)
  } finally { await changeSchedule({type:'finish', version:claimed.version}) }
}
