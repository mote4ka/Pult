import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { BookOpen, ListPlus, Plus, RefreshCw, Undo2 } from 'lucide-react'
import { locale, statusText, tr } from '../i18n'
import { LocalSummary } from './LocalSummary'
import { MemoryFill } from './MemoryFill'
import { separateNextStep } from './memoryDraft'
import { possibleSecret } from './transfer'

export type MemoryDraft = { decision: string, source: string, author: string }
type Reference = { id: string, version: string }
export type Entry = MemoryDraft & Reference & { created: number, updated: number, visibility: 'project' }
type Change = ({ type: 'save', original?: Reference } & MemoryDraft) | { type: 'delete', original: Reference }
export type Selection = { project: string, model: string, records: Reference[], all?: boolean }

export function reference({ id, version }: Reference) { return { id, version } }
function matches(entry: Entry, query: string) {
  return [entry.decision, entry.author, entry.source].some(v => v.toLowerCase().includes(query.trim().toLowerCase()))
}

function useLibrary(project: string) {
  const [entries, list] = useState<Entry[]>([])
  const [loading, wait] = useState(true)
  const [error, warn] = useState('')
  const request = useRef(0)
  const load = useCallback(async (change: Change | null = null) => {
    const id = ++request.current
    wait(true)
    try {
      const result = await invoke<Entry[]>('project_memory', { project, change })
      if (request.current !== id) return false
      list(result)
      warn('')
      return result
    } catch (e) {
      if (request.current === id) warn(typeof e === 'string' ? statusText(e) : tr('Could not load project memory.'))
      return false
    } finally {
      if (request.current === id) wait(false)
    }
  }, [project])
  useEffect(() => {
    void load()
    return () => { request.current++ }
  }, [load])
  return { project, entries, error, loading, load }
}

const Library = createContext<ReturnType<typeof useLibrary> | null>(null)

export function formatEntries(entries: Entry[]) {
  return entries.map(e => '\n\n[' + e.source + ' · ' + e.author + ']\n' + e.decision).join('')
}

// A shared plan resolves one project snapshot for all recipients. Only the
// mode is persisted. SQLite verifies the entire snapshot again on each send.
export function useStepMemory(shared = false) {
  const { project, entries, loading, error } = useContext(Library)!
  const snapshot = useMemo(() => shared ? {
    suffix: formatEntries(entries), records: entries.map(reference),
  } : undefined, [shared, entries])
  return (records: Reference[] | undefined, model: string) => {
    if (snapshot) return {
      suffix: snapshot.suffix, stale: loading || !!error,
      selection: { project, model, records: snapshot.records, all: true },
    }
    if (!records?.length) return { suffix: '', stale: false }
    const chosen = records.flatMap(ref => entries.filter(e => e.id === ref.id && e.version === ref.version))
    if (loading || error || chosen.length !== records.length) return { suffix: '', stale: true }
    return { suffix: formatEntries(chosen), stale:false, selection: { project, model, records } }
  }
}
export function useProjectMemory(){
  return useContext(Library)!
}
export function MemoryProvider({ project, children }: { project: string, children: ReactNode }) {
  const library = useLibrary(project)
  return <Library.Provider value={library}>{children}</Library.Provider>
}

export function MemoryPanel({ busy, capture, initial, sourceChat, onContinue, pick, children }: {
  initial?: MemoryDraft, sourceChat?: string,
  busy: boolean, capture?: string, onContinue?: (entry: Entry | undefined) => void, pick?: (entry: Entry) => ReactNode, children?: ReactNode
}) {
  const { project, entries, loading, error, load } = useContext(Library)!
  const resultId = useId()
  const [choosing, choose] = useState(false)
  const [split] = useState(() => initial && capture ? separateNextStep(initial.decision) : undefined)
  const [undo, restore] = useState<{ draft: MemoryDraft, next: string } | undefined>(
    initial && split ? {draft: initial, next: ''} : undefined)
  const [query, search] = useState('')
  const [draft, edit] = useState<(MemoryDraft & { original?: Reference }) | undefined>(
    initial && split ? {...initial, decision: split.decision} : initial)
  const [summarizing,hold] = useState(false)
  const [next, setNext] = useState(split?.next ?? '')
  const summary = !!capture && !!draft && !draft.original
  const body = (draft?.decision.trim() ?? '') +
    (summary && next.trim() ? '\n\n' + tr('Next step') + '\n' + next.trim() : '')
  const [removing, remove] = useState<Reference>()
  const locked = busy || loading || summarizing
  const unsafe = summary && possibleSecret.test([body,draft.source,draft.author].join('\n'))
  const cannotSave = locked || unsafe || body.length>8000 || !draft?.decision.trim() || !draft.source.trim() || !draft.author.trim()
  const [unresolved, setUnresolved] = useState(false)
  const items = entries.filter(entry => matches(entry, query))
  return <section className="local-card memory-panel">
    {!(capture && draft) && <div className="local-row">
      <BookOpen /><h2>{tr('Project memory')} · {entries.length}</h2>
      <button className="plain" aria-label={tr('Refresh memory')} disabled={locked} onClick={() => {
        remove(undefined)
        void load()
      }}><RefreshCw /></button>
      <button disabled={locked || !!draft} onClick={() => {
        remove(undefined)
        setUnresolved(false)
        restore(undefined)
        setNext('')
        edit({ decision: '', source: capture ? tr('Work summary') : '', author: capture ?? '' })
      }}><Plus />{capture ? tr('Save summary') : tr('Add decision')}</button>
    </div>}
    {choosing ? <h2>{tr('Choose a chat or project')}</h2> :
      <small>{capture && draft ? tr('This entry will be available to Web accounts and agents in this project.') :
        tr('Entries belong to this project only.')}</small>}
    {error && <p role="alert" className="warning">{error}</p>}
    {unresolved && <small role="alert">{tr('Summary saved. Select the entry manually to continue.')}</small>}
    {draft && (choosing ? <MemoryFill project={project} sourceChat={sourceChat} disabled={locked}
      replacing={!!draft.decision.trim() || !!next.trim()} cancel={() => choose(false)}
      apply={filled => {
        restore({draft, next})
        edit(filled.draft)
        setNext(filled.next)
        choose(false)
      }}/> : <form className="memory-edit" onChange={() => restore(undefined)} onSubmit={async e => {
      e.preventDefault()
      if (cannotSave || !draft) return
      const submitter = (e.nativeEvent as SubmitEvent).submitter
      const continueWork = summary && submitter?.getAttribute('value') === 'continue'
      const saved = await load({ type: 'save', ...draft, decision:body })
      if (!saved) return
      restore(undefined)
      edit(undefined)
      setNext('')
      search('')
      if (continueWork && onContinue) {
        // The store returns the whole project. Never assume the first row is ours.
        const matches = saved.filter(row => row.decision === body && row.source === draft.source.trim() &&
          row.author === draft.author.trim() && !entries.some(old => old.id === row.id))
        onContinue(matches.length === 1 ? matches[0] : undefined)
        setUnresolved(matches.length !== 1)
      }
    }}>
      <div className="memory-result">
        <div className="local-row">
          <label htmlFor={resultId}>{summary ? tr('Work summary') : tr('Decision')}</label>
          {summary && undo && <button type="button" className="plain" disabled={locked} onClick={() => {
            edit(undo.draft)
            setNext(undo.next)
            restore(undefined)
          }}><Undo2/>{tr('Undo autofill')}</button>}
          {summary && <button type="button" className="plain" disabled={locked}
            onClick={() => choose(true)}><ListPlus/>{tr('Fill from…')}</button>}
        </div>
        <textarea id={resultId} autoFocus required maxLength={summary ? undefined : 8000} value={draft.decision}
          placeholder={summary ? tr('Paste the result or describe what is done.') : undefined}
          disabled={locked} onChange={e => edit({ ...draft, decision: e.target.value })} />
      </div>
      {summary && !!draft.decision.trim() && <LocalSummary text={draft.decision} disabled={busy || loading}
        hold={hold} apply={decision=>edit({...draft,decision})}/>}
      {summary && <label className="memory-next">{tr('Next step')}<textarea maxLength={8000} value={next}
        disabled={locked} onChange={e => setNext(e.target.value)}/></label>}
      <label>{tr('Source')}<input required maxLength={300} value={draft.source} disabled={locked}
        onChange={e => edit({ ...draft, source: e.target.value })} /></label>
      <label>{tr('Author')}<input required maxLength={120} value={draft.author} disabled={locked}
        onChange={e => edit({ ...draft, author: e.target.value })} /></label>
      <div className="local-row">
        <button className="primary" disabled={cannotSave}>{tr('Save')}</button>
        {summary && onContinue && <button type="submit" value="continue" disabled={cannotSave}>
          {tr('Save and continue')}
        </button>}
        <button type="button" disabled={locked} onClick={() => edit(undefined)}>{tr('Cancel')}</button>
        {summary && <small className={body.length>8000?'warning':''}>{body.length} / 8000</small>}
      </div>
      {summary && body.length>8000 && <small className="memory-next warning">{tr('Shorten the summary and next step to 8,000 characters before saving.')}</small>}
      {unsafe && <small className="memory-next warning" role="alert">{tr('Remove possible secrets before saving to shared memory.')}</small>}
    </form>)}
    {!!entries.length && !(capture && draft) && <>
      <input type="search" value={query} placeholder={tr('Search decisions, sources and authors')}
        aria-label={tr('Search decisions, sources and authors')} onChange={e => search(e.target.value)} />
      {!items.length && <small>{tr('No matching decisions')}</small>}
      <div className="memory-list">{items.map(entry => <article key={entry.id}>
        {pick ? pick(entry) : <p className="local-text">{entry.decision}</p>}
        <small>{entry.source} · {entry.author} · {new Date(entry.updated * 1000).toLocaleString(locale)}</small>
        <div className="local-row">
          {removing?.id === entry.id ? <>
            <button disabled={locked} onClick={async () => {
              if (await load({ type: 'delete', original: removing })) remove(undefined)
            }}>{tr('Confirm deletion')}</button>
            <button disabled={locked} onClick={() => remove(undefined)}>{tr('Cancel')}</button>
          </> : <>
            <button className="plain" disabled={locked || !!draft} onClick={() => {
              const { decision, source, author } = entry
              edit({ decision, source, author, original: reference(entry) })
              remove(undefined)
            }}>{tr('Edit')}</button>
            <button className="plain" disabled={locked || !!draft} onClick={() => remove(reference(entry))}>{tr('Delete')}</button>
          </>}
        </div>
      </article>)}</div>
    </>}
    {!draft && !removing && children}
  </section>
}

// Choices are transient unless the user explicitly pins them on a local step.
export function MemoryPicker({ model, recipient, base, local, disabled, children }: {
  model: string, recipient: string, base: string, local?: boolean, disabled: boolean,
  children: (text: string, memory?: Selection) => ReactNode
}) {
  const { project, entries, loading, error } = useContext(Library)!
  const [refs, select] = useState<Reference[]>([])
  const chosen = refs.flatMap(ref => entries.filter(e => e.id === ref.id && e.version === ref.version))
  const stale = chosen.length !== refs.length || (!!refs.length && !!error)
  const text = base + formatEntries(chosen)
  if (local && !entries.length && !refs.length) return null
  return <div className="memory-picker">
    {!!entries.length && <details onToggle={e => { if (!e.currentTarget.open) select([]) }}>
      <summary>{tr('Choose decisions')} · {refs.length} / 12</summary>
      <div className="memory-list">{entries.map(entry => {
        const checked = refs.some(ref => ref.id === entry.id)
        return <label key={entry.id}>
          <input type="checkbox" checked={checked} disabled={disabled || loading || stale || (!checked && refs.length >= 12)}
            onChange={() => select(checked ? refs.filter(r => r.id !== entry.id) : [...refs, reference(entry)])} />
          {entry.decision} <small>· {entry.source} · {entry.author}</small>
        </label>
      })}</div>
    </details>}
    {stale ? <div role="alert" className="warning">
      {tr('Selection changed. Review the entries again.')}
      <button disabled={disabled} onClick={() => select([])}>{tr('Reset selection')}</button>
    </div> : !!refs.length ? <>
      <strong>{recipient} · {model}</strong>
      <p className="local-text memory-preview">{text}</p>
      {text.length > (local ? 32000 : 24000) ? <small className="warning">{tr('Shorten the text or select fewer entries.')}</small>
        : !loading && children(text, { project, model, records: refs })}
    </> : !local && children(base)}
  </div>
}
