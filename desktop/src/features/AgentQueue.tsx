import { ListChecks, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { tr } from '../i18n'
import type { Snapshot } from '../ipc/workspace'
import { stopAgent, useAgents } from '../state/agents'
import { useStreams } from '../state/streams'
import './agent-queue.css'

export function AgentQueue({ data, enabled, show, settings }: {
  data: Snapshot, enabled: boolean, show: (project: string, chat: string) => void, settings: () => void,
}) {
  const { tasks, error, capacity } = useAgents()
  const jobs = useStreams(s => s.jobs)
  const [open, toggle] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!open || !dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [open])
  const active = tasks.filter(t => t.running).length
  const waiting = tasks.length - active
  const permission = tasks.some(t => jobs[t.chat]?.permission)
  if (!enabled && !tasks.length && !open && !error) return null
  return <>
    <button className="plain agent-count" aria-label={tr('Background agents')} title={tr('Background agents')}
      data-alert={permission || !!error || undefined} onClick={() => toggle(true)}>
      <ListChecks />{tasks.length > 0 && <span>{tasks.length}</span>}
    </button>
    {open && <dialog className="agent-queue" ref={ref} aria-labelledby="queue-title"
      onCancel={e => { e.preventDefault(); toggle(false) }}>
      <div className="flex items-center justify-between">
        <h2 id="queue-title">{tr('Background agents')}</h2>
        <button className="icon" aria-label={tr('Close')} onClick={() => toggle(false)}><X /></button>
      </div>
      <p>{tr('Running {0} of {1} · Queued {2}', active, capacity, waiting)}</p>
      {error && <p className="warning" role="alert">{error}</p>}
      {!tasks.length && <small>{tr('Send messages in different project chats to run tasks in parallel.')}</small>}
      {tasks.map(task => {
        const c = data.chats.find(chat => chat.id === task.chat && chat.project === task.project)
        const p = data.projects.find(project => project.id === task.project)
        const profile = data.profiles.find(a => a.id === task.profile)
        const job = jobs[task.chat]
        const connected = job?.operation === task.operation
        return <div key={task.operation} className="agent-row">
          <button className="plain" disabled={!p || !c || c.archived} onClick={() => {
            toggle(false)
            show(task.project, task.chat)
          }}>
            <strong>{p?.name} / {c?.title || tr('New chat')}</strong>
            <small>{profile?.name} · {task.cancelled ? tr('Stopping…') : !task.running ? tr('Queued')
              : connected && job.permission ? tr('Waiting for permission') : connected ? tr('Running') : tr('Running separately')}</small>
            {connected && job.tokens != null && <small>{tr('{0} tokens', job.tokens.toLocaleString())}</small>}
          </button>
          <button className="icon" disabled={task.cancelled} title={tr('Stop')} aria-label={tr('Stop')}
            onClick={() => void stopAgent(task.operation)}><Square /></button>
        </div>
      })}
      <p>{tr('Reopen Pult to follow progress, send a message or approve an action.')}</p>
      <button onClick={() => { toggle(false); settings() }}>{tr('Settings')}</button>
    </dialog>}
  </>
}
