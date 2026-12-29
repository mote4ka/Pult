import { invoke } from '@tauri-apps/api/core'
import { useEffect } from 'react'
import { history, type Snapshot } from '../ipc/workspace'
import { useHelpers } from '../state/helpers'
import { useAgents } from '../state/agents'
import type { ChatQueue } from '../state/messageQueue'
import { draftKey, type Routing } from '../state/routing'
import { transmit, useStreams } from '../state/streams'
import { useWorkspace } from '../state/workspace'
import { generation, useChatSpeed } from './ModelPicker'
import type { Accounts } from './Usage'
import type { ProfileChecks } from './profileChecks'

// One runner per chat lives above both chat panes. A navigation or a remount
// cannot create a new send. Only a specific completed operation or Resume can.
export function QueueRunner({ q, routing, data, accounts, refresh, checking, background, reviewing, queueGuard }: {
  q: ChatQueue, routing: Routing, data: Snapshot, accounts: Accounts, refresh: (id: string) => void,
  queueGuard: ProfileChecks['queueGuard'],
  checking: boolean, background: boolean, reviewing: boolean,
}) {
  const { queues } = routing.book
  const chat = data.chats.find(c => c.id === q.chat)
  const project = data.projects.find(p => p.id === q.project)
  const account = accounts[q.profile]
  const route = project && chat && routing.resolve(project, data.profiles, chat)
  const job = useStreams(s => s.jobs[q.chat]?.operation)
  const completed = useStreams(s => s.completed?.[q.chat])
  const agent = useAgents(s => s.tasks.find(t => t.chat === q.chat))
  const selection = chat && generation(chat, account?.models ?? [])
  const { tier } = useChatSpeed(draftKey(q.chat, q.profile, q.identity), selection?.model)
  const after = q.items[0]?.after
  const waiting = useStreams(s => after?.some(([id, op]) => s.jobs[id]?.operation === op))
  const detached = useAgents(s => after?.some(([, op]) => s.tasks.some(t => t.operation === op)))
  const busy = useWorkspace(s => s.busy)
  const recipientMatches = !!chat && !chat.archived && chat.project === q.project && !!route?.profile
    && !route.changed && route.current.id === q.profile && route.current.identity === q.identity
    && account?.identity === q.identity

  useEffect(() => {
    if (q.paused || queues.chats.get(q.chat) !== q) return
    if (!recipientMatches) {
      queues.pause(q.chat, 'recipient')
      return
    }
    if (q.sending) return
    if (job && job !== q.waitingFor || agent?.cancelled) {
      queues.pause(q.chat, 'interrupted')
      return
    }
    if (job || agent || busy || reviewing || checking) return
    if (q.waitingFor && (completed?.operation !== q.waitingFor || !completed.success)) {
      queues.pause(q.chat, 'interrupted')
      return
    }
    const item = q.items[0]
    const model = selection?.model
    if (!item || !account.ready || !selection?.allowed || !model
        || (model.images === false && item.files.some(f => f.kind === 'image'))) {
      queues.pause(q.chat, 'unavailable')
      return
    }

    if (waiting || detached) return
    let current = true
    const stillVerified = queueGuard(q.profile, account)
    const verified = after?.length
      ? invoke<boolean>('tasks_succeeded', { project: q.project, tasks: after })
      : true
    void Promise.all([history(q.chat), verified]).then(([rows, done]) => {
      if (!current || queues.chats.get(q.chat) !== q || useWorkspace.getState().busy
          || useWorkspace.getState().data?.revision !== data.revision || useStreams.getState().jobs[q.chat]
          || useAgents.getState().tasks.some(t => t.chat === q.chat)) return
      if (!done) {
        queues.pause(q.chat, 'dependency')
        return
      }
      const last = rows.at(-1)
      if (rows.length !== chat.turns || (q.waitingFor &&
        (!last || last.id !== completed?.turn || last.state !== 'done' || last.profile !== q.profile))) {
        queues.pause(q.chat, 'interrupted')
        return
      }
      const helper=item.helper
      if (helper && (!project?.files || project.blocked.includes(q.profile) ||
          (helper.provider==='cloud' && useHelpers.getState().connections[helper.api]?.id !== helper.connection))) {
        queues.pause(q.chat,'helper')
        return
      }
      if (!stillVerified()) return
      const operation = crypto.randomUUID()
      if (!queues.claim(q, operation)) return
      const delivered = () => queues.settle(q.chat, operation, true)
      const restore = () => queues.settle(q.chat, operation, false)
      void transmit({
        personal: true,
        chat: q.chat, project: q.project, profile: q.profile, identity: q.identity, revision: data.revision,
        generation: { model: model.id, effort: selection.effort, serviceTier: tier },
        version: account.version, text: item.text, context: '', fresh: false, approval: null,
        ...(item.helper ? {helper:item.helper} : {}),
        ...(item.subagents ? {subagents:true} : {}),
        ...(item.files.length ? { attachments: item.files } : {}),
      }, rows, () => refresh(q.profile), restore, undefined, delivered, background, operation)
        .finally(restore)
    }).catch(() => {
      if (current && queues.chats.get(q.chat) === q) queues.pause(q.chat, 'interrupted')
    })
    return () => { current = false }
  }, [q, queues, after, waiting, detached, recipientMatches, job, agent, busy, reviewing, checking, completed, queueGuard,
    account, project, selection?.allowed, selection?.model, selection?.effort, tier, chat?.turns, data.revision, background])
  return null
}
