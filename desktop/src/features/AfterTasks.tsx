import { GitMerge, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { tr } from '../i18n'
import { useStreams } from '../state/streams'
import { useAgents } from '../state/agents'
import { useWorkspace } from '../state/workspace'
import type { Dependency } from '../state/messageQueue'

export function AfterTasks({ project, chat, disabled, enqueue }: {
  project: string, chat: string, disabled: boolean, enqueue: (after: Dependency[]) => void
}) {
  const jobs = useStreams(s => s.jobs)
  const agents = useAgents(s => s.tasks)
  const data = useWorkspace(s => s.data)
  const dialog = useRef<HTMLDialogElement>(null)
  const [picked, set] = useState<Dependency[]>([])
  const [choices, show] = useState<Dependency[]>([])
  const available: Dependency[] = []
  for (const c of data?.chats ?? []) {
    if (c.project !== project || c.id === chat || c.archived) continue
    const op = jobs[c.id]?.operation ?? agents.find(t => t.chat === c.id && !t.cancelled)?.operation
    if (op) available.push([c.id, op])
  }
  if (!available.length && !choices.length) return null
  return <>
    <button className="icon" disabled={disabled || !available.length} aria-label={tr('Run after tasks')}
      title={tr('Run after tasks')} onClick={() => {
        set([])
        show(available)
        dialog.current?.showModal()
      }}><GitMerge /></button>
    <dialog ref={dialog} className="task-links" aria-label={tr('Run after tasks')} onClose={() => show([])}>
      {!!choices.length && <><header className="flex items-center justify-between"><h3>{tr('Run after tasks')}</h3>
        <button className="icon" aria-label={tr('Close')} onClick={() => dialog.current?.close()}><X /></button>
      </header>
      <p>{tr('Queue this message until every selected task succeeds. Replies stay in their own chats.')}</p>
      {choices.map(pair => {
        const [id, op] = pair
        return <label className="check" key={op}><input type="checkbox" checked={picked.includes(pair)}
          disabled={picked.length >= 16 && !picked.includes(pair)}
          onChange={e => set(e.target.checked ? [...picked,pair] : picked.filter(p => p !== pair))} />
          <span>{data?.chats.find(c => c.id === id)?.title || tr('New chat')} · #{op.slice(0,8)}</span>
        </label>
      })}
      <button className="primary" disabled={!picked.length || disabled}
        onClick={() => { enqueue(picked); dialog.current?.close() }}>{tr('Add to queue')}</button>
      </>}
    </dialog>
  </>
}
