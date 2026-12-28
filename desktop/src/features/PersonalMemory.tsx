import { invoke } from '@tauri-apps/api/core'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { locale, tr, type MessageKey } from '../i18n'
import { useWorkspace } from '../state/workspace'
import './personal-memory.css'

type Mode = 'manual' | 'review' | 'auto'
type Options = { codex: boolean, ollama: boolean, mode: Mode }
type Entry = { id: string, text: string, pending: boolean, model: string | null, updated: number }
type Book = Options & { version: string, entries: Entry[] }
type Change = ({ kind: 'configure' } & Options)
  | { kind: 'save', id: string | null, text: string }
  | { kind: 'remove', id: string }
  | { kind: 'clear' }
type Draft = { id: string | null, text: string, separate?: boolean }

const problems: Record<string, MessageKey> = {
  memoryChanged: 'Memory changed in another request. Review the latest entries before saving again.',
  duplicateMemory: 'This entry already exists.',
  memoryFull: 'Memory is full. Shorten or delete an entry.',
  invalidMemory: 'Use a single line of up to 240 characters.',
}

export function PersonalMemory({ dirty, pending, working }: {
  dirty: (editing: boolean) => void, pending: boolean, working: (busy: boolean) => void
}) {
  const [book, setBook] = useState<Book>()
  const [draft, setDraft] = useState<Draft>()
  const [confirm, ask] = useState<string>()
  const [error, fail] = useState<MessageKey>()
  const [retry, refresh] = useState(0)
  const revision = useWorkspace(s => s.data?.revision)
  const sequence = useRef(0)
  const editing = !!draft
  useEffect(() => {
    if (pending || editing) return
    const id = ++sequence.current
    invoke<Book>('personal_memory', { change: null }).then(value => {
      if (id === sequence.current) setBook(value)
    }).catch(() => { if (id === sequence.current) fail('Could not read personal memory.') })
    return () => { sequence.current++ }
  }, [retry, revision, pending, editing])

  function edit(value?: Draft) {
    dirty(!!value)
    setDraft(value)
    ask(undefined)
    fail(undefined)
  }
  async function apply(change: Change) {
    if (!book || pending) return
    ++sequence.current
    working(true)
    fail(undefined)
    try {
      const updated = await invoke<Book>('personal_memory', { change: [book.version, change] })
      setBook(updated)
      useWorkspace.setState(s => s.data ? { data: {
        ...s.data, pendingMemories: updated.entries.filter(e => e.pending).length,
      } } : {})
      edit()
    } catch (e) {
      fail(problems[String(e)] ?? 'Could not save personal memory. Try again.')
      if (e === 'memoryChanged') {
        ask(undefined)
        await reloadDraft()
      }
    } finally { working(false) }
  }
  async function reloadDraft() {
    try {
      const latest = await invoke<Book>('personal_memory', { change:null })
      const before = book?.entries.find(e => e.id === draft?.id)
      const now = latest.entries.find(e => e.id === draft?.id)
      if (draft?.id && (!now || now.text !== before?.text || now.pending !== before.pending)) {
        setDraft({id:null, text:draft.text, separate:true})
      }
      setBook(latest)
    } catch { fail('Could not read personal memory.') }
  }
  const alert = error && <div role="alert" className="warning memory-error">{tr(error)}
    {error === 'Could not read personal memory.' &&
      <button onClick={() => { fail(undefined); if (draft) void reloadDraft(); else refresh(n => n + 1) }}>{tr('Retry')}</button>}
  </div>
  if (!book) return alert || <small role="status">{tr('Loading memory…')}</small>

  const saved = book.entries.filter(e => !e.pending).reverse()
  const suggestions = book.entries.filter(e => e.pending).reverse()
  const used = saved.reduce((sum,e) => sum + e.text.length, 0)
  const locked = pending || !!draft
  const configure = (options: Partial<Options>) => void apply({
    kind:'configure', codex:book.codex, ollama:book.ollama, mode:book.mode, ...options,
  })
  const editor = draft && <form className="memory-editor" onSubmit={e => {
    e.preventDefault()
    if (draft.text.trim() && !pending) void apply({kind:'save', id:draft.id, text:draft.text.trim()})
  }}>
    {draft.separate && <small>{tr('The original entry changed or was removed. You can save your text separately.')}</small>}
    <input autoFocus type="text" maxLength={240} disabled={pending} value={draft.text}
      aria-label={tr('Memory text')} placeholder={tr('For example, I prefer short answers in English.')}
      onChange={e => setDraft({...draft,text:e.currentTarget.value})}
      onKeyDown={e => { if (e.nativeEvent.isComposing) return
        if (!pending && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); edit() } }} />
    <div className="memory-actions">
      <small>{draft.text.length} / 240</small>
      <button type="button" className="plain" disabled={pending} onClick={() => edit()}>{tr('Cancel')}</button>
      <button className="primary" type="submit" disabled={pending || !draft.text.trim()}>{draft.separate ? tr('Save separately') : tr('Save')}</button>
    </div>
  </form>
  function confirmDelete(id: string) {
    return <div className="memory-actions">
      <span>{id ? tr('Delete this memory?') : tr('Delete all saved memories and suggestions?')}</span>
      <button className="plain" disabled={pending} onClick={() => ask(undefined)}>{tr('Cancel')}</button>
      <button disabled={pending} onClick={() => void apply(id ? {kind:'remove',id} : {kind:'clear'})}>{tr('Delete')}</button>
    </div>
  }
  function row(entry: Entry) {
    const {id, text, model, updated} = entry
    return <li key={id}>
      {draft?.id === id ? editor : <>
        <div className="memory-copy">
          <div>{text}</div>
          <small>{model || tr('Added by you')} · {new Date(updated).toLocaleDateString(locale)}</small>
        </div>
        {confirm === id ? confirmDelete(id) : <div className="memory-actions">
          {entry.pending && <button disabled={locked} onClick={() => void apply({kind:'save',id,text})}>
            <Check />{tr('Accept suggestion')}</button>}
          <button className="icon" title={tr('Edit')} aria-label={tr('Edit memory {0}', text)} disabled={locked}
            onClick={() => edit({id,text})}><Pencil /></button>
          <button className="icon" disabled={locked} title={entry.pending ? tr('Dismiss suggestion') : tr('Delete')}
            aria-label={entry.pending ? tr('Dismiss suggestion {0}',text) : tr('Delete memory {0}',text)}
            onClick={() => entry.pending ? void apply({kind:'remove',id}) : ask(id)}>
            {entry.pending ? <X /> : <Trash2 />}</button>
        </div>}
      </>}
    </li>
  }
  return <section className="personal-memory">
    {alert}
    <p>{tr('Choose which chats receive all saved entries with each new request. These entries are shared across projects.')}</p>
    <label className="check"><input type="checkbox" checked={book.codex} disabled={locked}
      onChange={e => configure({codex:e.currentTarget.checked})} />
      {tr('Codex project chats · all accounts, including queued and background requests')}</label>
    <label className="check"><input type="checkbox" checked={book.ollama} disabled={locked}
      onChange={e => configure({ollama:e.currentTarget.checked})} />
      {tr('Local Ollama chat · read only')}</label>
    {book.codex && <div className="memory-mode">
      <label className="prefs-language"><span>{tr('Adding memories in Codex')}</span>
        <select value={book.mode} disabled={locked} onChange={e => configure({mode:e.target.value as Mode})}>
          <option value="manual">{tr('Only me')}</option>
          <option value="review">{tr('Review suggestions')}</option>
          <option value="auto">{tr('Automatic with limits')}</option>
        </select>
      </label>
      {book.mode !== 'manual' && <>
        <small>{tr('Codex can suggest a sentence from your message in new sessions. In any session, write “Remember: I prefer concise replies” as a separate message.')}</small>
        <small>{book.mode === 'review'
          ? tr('Suggestions stay private until you accept them.')
          : tr('After a successful reply, Pult saves explicit requests and short preferences the model selects, such as “I prefer dark themes”. Review other suggestions below.')}</small>
      </>}
    </div>}
    {suggestions.length > 0 && <>
      <h4>{tr('Memory suggestions')} <span>{suggestions.length}</span></h4>
      <ul>{suggestions.map(row)}</ul>
    </>}
    <div className="memory-head">
      <h4>{tr('Saved memories')} <span>{saved.length} / 24</span></h4>
      <button disabled={locked || saved.length >= 24 || used >= 3000} onClick={() => edit({id:null,text:''})}>
        <Plus />{tr('Add memory')}</button>
    </div>
    {draft?.id === null && editor}
    {saved.length ? <ul>{saved.map(row)}</ul> : !draft && <p>{tr('No saved memories. Add your preferred language, name or response style.')}</p>}
    <div className="memory-summary">
      <small>{tr('{0} of 3000 characters',used)}</small>
      {!!book.entries.length && (confirm === '' ? confirmDelete('') :
        <button className="plain" disabled={locked} onClick={() => ask('')}>{tr('Clear memory')}</button>)}
    </div>
    <small>{tr('Stored unencrypted in the local database and its backups. Never save secrets. Deleting an entry or disabling memory cannot erase earlier messages or copies. Start a new session to leave previous context behind.')}</small>
  </section>
}
