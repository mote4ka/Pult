import { useState } from 'react'
import { helperName } from '../state/helpers'
import { Bot, Network, ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, GripVertical, ListOrdered, Paperclip, Pause, Pencil, Play, X } from 'lucide-react'
import { useWorkspace } from '../state/workspace'
import { tr } from '../i18n'
import type { ChatQueue, MessageQueues } from '../state/messageQueue'
import './message-queue.css'

const reasons = {
  helper: 'Assistant unavailable. Remove it from the queued message before resuming.',
  dependency: 'A required task did not succeed. Review it before continuing.',
  manual: 'Queue paused',
  interrupted: 'The last request did not finish. Check the chat before resuming.',
  unavailable: 'Check the account, quota and model before resuming.',
  recipient: 'Recipient changed. Review the queue before resuming.',
  restored: 'Restored from this device. Review before resuming.',
} as const

export function MessageQueue({ queues, q, recipient, same, operation, ready, saving }: {
  queues: MessageQueues, q: ChatQueue, recipient: string, same: boolean,
  operation?: string, ready: boolean, saving: boolean,
}) {
  const [collapsed, collapse] = useState(false)
  const [editing, edit] = useState<{ id: string, text: string }>()
  const [drag, dragging] = useState<string>()
  const [over, indicate] = useState<string>()
  const chats = useWorkspace(s => s.data?.chats)
  const items = q.items.filter(i => i.id !== q.sending)
  const title = tr('Message queue ({0})', items.length)
  function endDrag() { dragging(undefined); indicate(undefined) }
  function save() {
    if (!editing) return
    queues.edit(q.chat, editing.id, editing.text)
    edit(undefined)
  }
  if (!items.length) return null
  return <section className="message-queue" aria-label={tr('Message queue')}>
    <header>
      <button className="plain queue-heading" type="button" aria-expanded={!collapsed} disabled={!!editing}
        onClick={() => collapse(!collapsed)}>
        {collapsed ? <ChevronRight /> : <ChevronDown />}<ListOrdered />{title}
      </button>
      <small title={recipient}>{recipient}</small>
      {same && (q.paused ?
        <button type="button" className="plain" disabled={!ready || !!editing || !!q.sending}
          onClick={() => queues.resume(q, operation)}><Play />{tr('Resume queue')}</button> :
        <button type="button" className="plain" onClick={() => queues.pause(q.chat)}><Pause />{tr('Pause queue')}</button>)}
    </header>
    {!same ? <small role="status">{tr('Return to the original account to view this queue.')}</small> : <>
      {q.paused && <small role="status">{tr(reasons[q.paused])}</small>}
      {items.some(i=>i.restoredWithoutHelper) && <small>{tr('Restored messages have no assistant.')}</small>}
      {!collapsed && <ol>
        {items.map((item, index) => {
          const label = index + 1
          const saveAllowed = !!editing?.text.trim() || !!item.files.length
          return <li key={item.id} data-over={over === item.id || undefined}
            onDragOver={e => {
              if (!drag) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              indicate(item.id)
            }}
            onDrop={e => {
              if (!drag) return
              e.preventDefault()
              queues.move(q.chat, drag, item.id)
              endDrag()
            }}>
            {editing?.id === item.id ? <>
              <textarea aria-label={tr('Queued message {0}', label)} autoFocus rows={2} maxLength={32000}
                value={editing.text} onChange={e => edit({ id: item.id, text: e.target.value })}
                onKeyDown={e => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Escape') { e.preventDefault(); edit(undefined) }
                  if (e.key === 'Enter' && !e.shiftKey && saveAllowed) { e.preventDefault(); save() }
                }} />
              <button type="button" className="icon" aria-label={tr('Save')} title={tr('Save')}
                disabled={!saveAllowed} onClick={save}><Check /></button>
              <button type="button" className="icon" aria-label={tr('Cancel')} title={tr('Cancel')}
                onClick={() => edit(undefined)}><X /></button>
            </> : <>
              <span className="queue-grip" title={tr('Drag to reorder')} draggable={!editing}
                onDragStart={e => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('application/x-pult-message', item.id)
                  dragging(item.id)
                }} onDragEnd={endDrag}><GripVertical />{label}</span>
              <span className="queue-preview" title={[item.text, ...item.files.map(f => f.name)].join('\n')}>
                {item.text || item.files[0]?.name}
              </span>
              {item.helper && <button type="button" className="plain unlink-after" disabled={!!editing}
                title={tr('Remove assistant and pause') + ' · ' + helperName(item.helper)}
                aria-label={tr('Remove assistant and pause') + ' · ' + helperName(item.helper)}
                onClick={()=>queues.removeHelper(q.chat,item.id)}><Bot /><X /></button>}
              {item.subagents && <Network aria-label={tr('Codex subagents')} />}
              {!!item.after?.length && <button className="plain unlink-after" disabled={!!editing}
                title={tr('Remove dependencies and pause') + ' · ' + item.after.map(([id,op]) =>
                  (chats?.find(c => c.id === id)?.title || tr('New chat')) + ' #' + op.slice(0,8)).join(', ')}
                onClick={() => queues.unlink(q.chat,item.id)}>{tr('After {0}', item.after.length)} <X /></button>}
              {!!item.files.length && <span className="queue-files"><Paperclip />{item.files.length}</span>}
              <button type="button" className="icon" disabled={!!editing || index === 0} title={tr('Move message {0} up', label)}
                aria-label={tr('Move message {0} up', label)} onClick={() => queues.move(q.chat, item.id, items[index - 1]!.id)}><ArrowUp /></button>
              <button type="button" className="icon" disabled={!!editing || index === items.length - 1} title={tr('Move message {0} down', label)}
                aria-label={tr('Move message {0} down', label)} onClick={() => queues.move(q.chat, item.id, items[index + 1]!.id)}><ArrowDown /></button>
              <button type="button" className="icon" disabled={!!editing} title={tr('Edit message {0}', label)}
                aria-label={tr('Edit message {0}', label)} onClick={() => {
                  queues.pause(q.chat)
                  edit({ id: item.id, text: item.text })
                }}><Pencil /></button>
              <button type="button" className="icon" disabled={!!editing} title={tr('Remove message {0}', label)}
                aria-label={tr('Remove message {0}', label)} onClick={() => queues.remove(q.chat, item.id)}><X /></button>
            </>}
          </li>
        })}
      </ol>}
      {(!saving || items.some(i => i.files.length)) &&
        <small>{saving ? tr('Queued messages with files only stay in memory.') : tr('Queue stays in memory while draft saving is off.')}</small>}
    </>}
  </section>
}
