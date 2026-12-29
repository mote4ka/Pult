import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Check, FileText, MessageSquare } from 'lucide-react'
import { tr } from '../i18n'
import { useWorkspace } from '../state/workspace'
import { memoryDraft, type FilledDraft, type SummarySource } from './memoryDraft'

type Props = {
  project: string, sourceChat?: string, disabled: boolean, replacing: boolean,
  apply: (value: FilledDraft) => void, cancel: () => void
}

export function MemoryFill({ project, sourceChat, disabled, replacing, apply, cancel }: Props) {
  const data = useWorkspace(s => s.data)
  const [source, choose] = useState(project)
  const [chat, select] = useState(() => {
    const active = sourceChat ?? useWorkspace.getState().chatId
    return data?.chats.find(c => c.project === project && !c.archived && c.id === active &&
      (c.turns || c.task.goal || c.task.decisions || c.task.next))?.id ?? ''
  })
  const destination = data?.projects.find(p => p.id === project)
  const available = data?.projects.some(p => p.id === source)
  const chats = data?.chats.filter(c => c.project === source && !c.archived) ?? []
  const valid = destination && available && (!chat || chats.some(c => c.id === chat))

  return <section className="memory-edit memory-fill" aria-label={tr('Choose a chat or project')}
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); cancel() } }}>
    <label><span><FileText/>{tr('Project')}</span>
      <select autoFocus aria-label={tr('Project')} value={source} disabled={disabled} onChange={e => {
        choose(e.target.value)
        select('')
      }}>
        {data?.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
    <label><span><MessageSquare/>{tr('Chat')}</span>
      <select aria-label={tr('Chat')} value={chat} disabled={disabled} onChange={e => select(e.target.value)}>
        <option value="">{tr('Entire project')}</option>
        {chats.map(c => <option key={c.id} value={c.id}>{c.title || tr('New chat')}</option>)}
      </select>
    </label>
    <small>{chat ? tr('Chat goal, decisions and up to three recent replies saved in Pult.')
      : tr('Project note, recent memory entries and results from up to three recent chats in Pult.')}</small>
    {source !== project && destination && <small className="warning">
      {tr('After saving, this text will be available to Web profiles and agents in “{0}”.', destination.name)}
    </small>}
    {valid ? <Preview key={JSON.stringify([source, chat])} source={source} chat={chat}
      disabled={disabled} replacing={replacing} apply={apply} cancel={cancel}/> : <>
      <small role="alert">{tr('Could not read the source. Check the project and chat.')}</small>
      <button type="button" onClick={cancel}>{tr('Cancel')}</button>
    </>}
  </section>
}

// Remount on each selection so replies from a previous source cannot win a race.
function Preview({ source, chat, disabled, replacing, apply, cancel }: Omit<Props, 'project'> & {
  source: string, chat: string
}) {
  const [result, show] = useState<FilledDraft>()
  const [error, fail] = useState(false)
  const [retry, reload] = useState(0)
  useEffect(() => {
    let active = true
    void invoke<SummarySource>('memory_source', { project: source, chat: chat || null })
      .then(value => { if (active) show(memoryDraft(value, !!chat)) })
      .catch(() => { if (active) fail(true) })
    return () => { active = false }
  }, [source, chat, retry])
  const usable = result && (result.draft.decision || result.next)
  return <>
    {result?.omitted && <small className="warning">{tr('Some text was left out because it may contain secrets.')}</small>}
    {error ? <small role="alert" className="warning">{tr('Could not read the source. Check the project and chat.')}</small>
      : !result ? <small role="status">{tr('Loading memory…')}</small>
      : !usable ? <small role="status">{tr('No saved results here yet. Choose another source or enter a summary yourself.')}</small>
      : <div className="memory-excerpt" tabIndex={0}>
        {result.draft.decision && <><strong>{tr('Work summary')}</strong><p>{result.draft.decision}</p></>}
        {result.next && <><strong>{tr('Next step')}</strong><p>{result.next}</p></>}
      </div>}
    <div className="local-row">
      {error ? <button type="button" disabled={disabled} onClick={() => { fail(false); reload(retry + 1) }}>{tr('Retry')}</button>
        : <button className="primary" type="button" disabled={disabled || !usable} onClick={() => result && apply(result)}>
          <Check/>{replacing ? tr('Replace draft') : tr('Use draft')}
        </button>}
      <button type="button" onClick={cancel}>{tr('Cancel')}</button>
    </div>
  </>
}
