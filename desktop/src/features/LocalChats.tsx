import { invoke } from '@tauri-apps/api/core'
import { ArrowUp, ChevronDown, ChevronRight, Image, RefreshCw, Search, Square } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { locale, statusText, tr } from '../i18n'
import { describe, type Snapshot } from '../ipc/workspace'
import { localDraftKey, type DraftBook } from '../state/drafts'
import { canSteer, steer, transmit, useStreams, useVisibleChat } from '../state/streams'
import type { Themes } from '../state/themes'
import { Activity } from './Activity'
import { DraftIndicator, DraftMark } from './Drafts'
import { Glass } from './Glass'
import { Answer } from './Message'
import { useVoiceInput } from './VoiceInput'
import { LocalTransfer, type Transfer } from './LocalTransfer'
import { generation, ModelPicker, useChatSpeed } from './ModelPicker'
import { recipient, type Status } from './Usage'
import './local-chats.css'

interface Thread { id: string, title: string, folder: string, updatedAt: number, model?: string | null, effort?: string | null }
type Selected = Thread & { archived: boolean, source?: string, first?: Page<Message> }
interface Message { user: boolean, text: string, images: number, truncated: boolean }
interface Page<T> { data: T[], nextCursor: string | null, head?: string, metadata?: Thread & { archived: boolean } }
const keyOf = (id: string, source?: string) => source ? 'history:' + source + ':' + id : 'local:' + id
const historyArgs = (source?: string) => source ? { sourceProfile: source } : {}

export function useLocalChats(book: DraftBook, account: Status | undefined, data: Snapshot | null) {
  // The machine's catalog is still available without a signed-in Pult account.
  const [source, setSource] = useState('')
  const profiles = data?.profiles ?? []
  const custom = !!data?.customCodexHome
  const nativeName = custom ? 'CODEX_HOME' : profiles.find(p => p.id === 'codex')?.name || 'Codex'
  const sources = [{ id: '', name: nativeName }, ...profiles.filter(p => p.enabled && (custom || p.id !== 'codex'))]
  const currentSource = sources.find(p => p.id === source)
  const sourceName = currentSource?.name ?? nativeName
  const [selected, select] = useState<(Selected & { version: number })>()
  const [expanded, expand] = useState(false)
  const interacted = useRef(false)
  function changeSource(id: string) {
    interacted.current = true
    if (selected) open()
    setSource(id)
  }
  useEffect(() => {
    if (!currentSource) {
      select(undefined)
      setSource('')
    }
  }, [currentSource?.id])
  const current = useRef(account)
  useLayoutEffect(() => { current.current = account }, [account])
  // Never replace a chat the user has started working in while Codex was loading.
  useEffect(() => {
    const stop = () => { interacted.current = true }
    window.addEventListener('keydown', stop, true)
    window.addEventListener('pointerdown', stop, true)
    window.addEventListener('input', stop, true)
    return () => {
      window.removeEventListener('keydown', stop, true)
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('input', stop, true)
    }
  }, [])
  useEffect(() => {
    if (custom || interacted.current || !account?.identity || account.inspectionFailed || account.stale) return
    const threadId = book.lastThread(account.identity)
    if (!threadId) return
    let cancelled = false
    void invoke<Page<Message>>('read_codex_thread', { threadId, cursor: null }).then(first => {
      const row = first.metadata
      if (cancelled || interacted.current || !row || row.id !== threadId || row.archived) return
      interacted.current = true
      select({ ...row, version: 0, first })
    }).catch(() => { /* Keep the last project open if local history is unavailable. */ })
    return () => { cancelled = true }
  }, [book, custom, account?.identity, account?.inspectionFailed, account?.stale])
  const [revision, bump] = useState(0)
  const [choices, setChoices] = useState<Record<string, { model: string, effort: string | null }>>({})
  function pick(id: string, model: string, effort: string | null) {
    setChoices(prev => ({ ...prev, [id]: { model, effort } }))
  }
  function refresh(id?: string) {
    bump(n => n + 1)
    if (!id && selected) useStreams.setState(s => ({ errors: { ...s.errors, [keyOf(selected.id, selected.source)]: '' } }))
    select(prev => prev && (!id || (!prev.source && prev.id === id)) ? { ...prev, version: prev.version + 1, first: undefined } : prev)
  }
  function open(row?: Selected) {
    interacted.current = true
    if (row) setSource(row.source ?? '')
    book.rememberThread(row && !row.archived && !row.source && !custom ? row.id : undefined, account?.identity)
    select(prev => row && { ...row, version: prev?.id === row.id ? prev.version + 1 : 0 })
  }
  async function openDraft(threadId: string, identity: string) {
    if (custom || !identity || account?.identity !== identity) return false
    const first = await invoke<Page<Message>>('read_codex_thread', { threadId, cursor: null })
    const row = first.metadata
    const latest = current.current
    if (!row || row.id !== threadId || row.archived || !latest || latest.identity !== identity ||
        latest.stale || latest.inspectionFailed) return false
    open({ ...row, first })
    return true
  }
  return { selected: currentSource && selected, open, openDraft, expanded, expand, refresh, revision, choices, pick, book,
    source, sources, sourceName, changeSource, custom }
}
export type LocalLibrary = ReturnType<typeof useLocalChats>

// Each search and each opened chat has its own keyed instance. Discard late
// responses when leaving it, including responses from pagination and retries.
function usePages<T>(load: (cursor: string | null) => Promise<Page<T>>, delay = 0, first?: Page<T>) {
  const [pages, setPages] = useState<Page<T>[]>(first ? [first] : [])
  const [request, setRequest] = useState<{ cursor: string | null } | undefined>(first ? undefined : { cursor: null })
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(first ? 'ready' : 'loading')
  useEffect(() => {
    if (!request) return
    let active = true
    const timer = window.setTimeout(async () => {
      try {
        const page = await load(request.cursor)
        if (active) {
          setPages(previous => [...previous, page])
          setStatus('ready')
        }
      } catch {
        if (active) setStatus('error')
      }
    }, request.cursor ? 0 : delay)
    return () => { active = false; window.clearTimeout(timer) }
  }, [request, load, delay])

  const next = pages.at(-1)?.nextCursor
  function more() {
    setStatus('loading')
    setRequest({ cursor: next ?? null })
  }
  return { pages, status, next, more }
}

function ThreadList({ archived, query, selected, select, draftIds, source, custom }: {
  source: string, custom: boolean,
  draftIds: Set<string>,
  archived: boolean, query: string, selected?: string, select: (thread: Selected) => void,
}) {
  const load = useCallback((cursor: string | null) =>
    invoke<Page<Thread>>('list_codex_threads', { ...historyArgs(source), archived, query, cursor }), [source, archived, query])
  const { pages, status, next, more } = usePages(load, query ? 280 : 0)
  const rows = new Map(pages.flatMap(page => page.data.map(row => [row.id, row] as const)))
  const states = useStreams(s => s.status)
  return <div className="local-list" aria-busy={status === 'loading'}>
    {Array.from(rows.values(), row => {
      const name = row.title || tr('Untitled chat')
      const detail = [row.folder, row.updatedAt && new Date(row.updatedAt * 1000).toLocaleString(locale)].filter(Boolean).join(' · ')
      const state = !custom && states[keyOf(row.id, source)]
      return <div key={row.id} className={`nav-row thread${row.id === selected ? ' current' : ''}`}>
        <button type="button" className="plain entry" title={name + '\n' + detail}
          aria-current={row.id === selected ? 'page' : undefined} onClick={() => select({ ...row, archived, source })}>
          <span className="truncate">{name}</span>
          {!custom && draftIds.has(keyOf(row.id, source)) && <DraftMark />}
          {state && <span className={'thread-dot ' + state} aria-label={state === 'running' ? tr('Reply in progress') : state === 'failed' ? tr('Reply interrupted') : tr('New reply')} />}
        </button>
      </div>
    })}
    <div className="local-status" role="status">
      {status === 'loading' ? tr('Loading chats…') : status === 'error' ?
        <>{tr('Could not load local chats. Check that Codex CLI is installed and up to date.')}<button onClick={more}>{tr('Retry')}</button></> :
        next ? <button className="plain" onClick={more}>{tr('More chats')}</button> :
          !rows.size && (query ? tr('No results') : archived ? tr('Archive is empty') : tr('No local Codex chats yet'))}
    </div>
  </div>
}

const Entry = memo(function Entry({ item }: { item: Message }) {
  return <article>
    {item.user ? <div className="question">
      {item.images > 0 && <span className="local-images"><Image />{tr('Images · {0}', String(item.images))}</span>}
      {item.text}
    </div> : <Answer text={item.text} />}
    {item.truncated && <small>{tr('Long message shortened for preview')}</small>}
  </article>
})

export function LocalSection({ library, select, draftIds }: { draftIds: Set<string>, library: LocalLibrary, select: (thread: Selected) => void }) {
  const [query, search] = useState('')
  const [archived, archive] = useState(false)
  const { expanded, expand, selected, revision, source, sources } = library
  const term = query.trim()
  return <div className="local-library">
    <div className="side-heading">
      <button className="plain local-toggle" aria-expanded={expanded} title={tr('Local Codex chats')}
        aria-label={tr('Local Codex chats')} onClick={() => expand(!expanded)}>
        {expanded ? <ChevronDown /> : <ChevronRight />}
        <span className="local-long">{tr('Local Codex chats')}</span><span className="local-short">{tr('Codex chats')}</span>
      </button>
      {expanded && <button className="icon" title={tr('Refresh list')} aria-label={tr('Refresh list')} onClick={() => library.refresh()}><RefreshCw /></button>}
    </div>
    {expanded && <>
      {sources.length > 1 && <label className="local-source">{tr('History source')}
        <select value={source} title={library.sourceName} onChange={event => {
          search('')
          library.changeSource(event.target.value)
        }}>
          {sources.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </select>
      </label>}
      <div className="local-search"><Search /><input type="search" maxLength={200} placeholder={tr('Search by title')}
        aria-label={tr('Search by title')} value={query} onChange={event => search(event.target.value)} /></div>
      <div className="local-tabs">
        {[false, true].map(value => <button key={String(value)} className="plain" aria-pressed={archived === value}
          onClick={() => archive(value)}>{value ? tr('Archive') : tr('Recent')}</button>)}
      </div>
      <ThreadList custom={library.custom} source={source} draftIds={draftIds} key={`${source}:${revision}:${archived}:${term}`} archived={archived} query={term} selected={selected?.id} select={select} />
    </>}
  </div>
}

export function LocalChat({ thread, library, account, refresh, themes, transfer, manageDrafts }: {
  manageDrafts: () => void,
  transfer: Transfer,
  thread: Selected, library: LocalLibrary, account?: Status, refresh: (id: string) => void, themes: Themes,
}) {
  const id = keyOf(thread.id, thread.source)
  const readOnly = thread.archived || !!thread.source || library.custom
  const load = useCallback((cursor: string | null) =>
    invoke<Page<Message>>('read_codex_thread', { ...historyArgs(thread.source), threadId: thread.id, cursor }), [thread.source, thread.id])
  const { pages, status, next, more } = usePages(load, 0, thread.first)
  const head = pages[0]?.head
  const loaded = useMemo(() => pages.slice().reverse().flatMap(page => page.data), [pages])
  const job = useStreams(s => s.jobs[id])
  const error = useStreams(s => s.errors[id])
  const scroll = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const offset = useRef(0)
  const follow = useRef(true)
  const draftKey = localDraftKey(id, account?.identity)
  const [, redraw] = useState(0)
  const draft = library.book.entries.get(draftKey)
  const text = draft?.text ?? ''
  function change(value: string) {
    library.book.put(draftKey, value ? { text: value, files: [] } : undefined)
    redraw(n => n + 1)
  }
  const models = account?.models ?? []
  const original = models.find(m => m.id === thread.model)
  const choice = library.choices[id] ?? {
    model: original?.id ?? null,
    effort: thread.effort && original?.efforts.includes(thread.effort) ? thread.effort : original?.preferred ?? null,
  }
  const selection = generation({ id, ...choice }, models)
  const speed = useChatSpeed(draftKey, selection.model)
  const voice = useVoiceInput(field, draftKey, readOnly || !account?.identity || !!job, change)
  const canSend = !voice.locked && !readOnly && !!text.trim() && (job
    ? canSteer(job, 'codex', account?.identity)
    : status === 'ready' && !!head && account?.ready && selection.allowed)
  useVisibleChat(id)
  useEffect(() => {
    if (account?.identity && !document.querySelector('dialog[open], .popup, .local-search input:focus')) {
      field.current?.focus({ preventScroll: true })
    }
  }, [account?.identity])
  useLayoutEffect(() => {
    const node = scroll.current!
    if (pages.length) node.scrollTop = node.scrollHeight - offset.current
  }, [pages])
  useLayoutEffect(() => {
    const node = scroll.current!
    if (job && follow.current) node.scrollTop = node.scrollHeight
  }, [job])
  useLayoutEffect(() => {
    if (!field.current) return
    field.current.style.height = 'auto'
    field.current.style.height = field.current.scrollHeight + 'px'
  }, [text])
  function earlier() {
    const node = scroll.current!
    offset.current = node.scrollHeight - node.scrollTop
    more()
  }
  function stop() {
    if (job) void invoke('cancel_turn', { operation: job.operation }).catch(e =>
      useStreams.setState(s => ({ errors: { ...s.errors, [id]: describe(e) } })))
  }
  function send() {
    if (!canSend || !account) return
    follow.current = true
    if (job) {
      steer(id, job, text, [], () => {
        if (library.book.entries.get(draftKey) === draft) change('')
      })
      field.current?.focus()
      return
    }
    if (!selection.model || !head || useStreams.getState().jobs[id]) return
    const delivered = library.book.take(draftKey)
    void transmit({
      chat: id, project: '', revision: 0, profile: 'codex', identity: account.identity, version: account.version,
      text, generation: { model: selection.model.id, effort: selection.effort, serviceTier: speed.tier }, context: '', approval: null, fresh: false,
    }, [], () => { library.refresh(thread.id); refresh('codex') }, () => {
      if (!library.book.entries.has(draftKey)) change(text)
    }, head, delivered)
  }
  return <div className="chat local-chat">
    <div className="route">
      <span className="truncate" title={readOnly ? library.sourceName : tr('Replies use the local Codex account and appear in the original chat.')}>
        {readOnly ? library.sourceName + ' · ' + tr('Read only') : account?.identity ? recipient(account) : tr('Enable the default Codex profile and sign in to reply.')}
      </span>
      <LocalTransfer sourceName={library.sourceName} transfer={transfer} loaded={loaded} hasOlder={!!next} disabled={!!job || status !== 'ready'} />
    </div>
    <div className="archive local-scroll" tabIndex={0} ref={scroll} aria-busy={status === 'loading'} onScroll={event => {
      const node = event.currentTarget
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 72
    }}>
      <div className="feed">
        <div className="local-status" role="status">
          {status === 'loading' ? tr('Loading messages…') : status === 'error' ?
            <>{tr('Could not read this chat. Refresh the list or update Codex CLI.')}<button onClick={earlier}>{tr('Retry')}</button></> :
            next ? <button className="plain" onClick={earlier}>{tr('Earlier messages')}</button> :
              !pages.some(page => page.data.length) && tr('No saved messages')}
        </div>
        {pages.slice().reverse().map((page, i) => <div key={pages.length - i}>
          {page.data.map((item, index) => <Entry key={index} item={item} />)}
        </div>)}
        {job && <article>
          <div className="question">{job.text}</div>
          <div className="answer streaming"><Activity job={job} />
            {job.answer && <Answer text={job.answer} animate={themes.effect !== 'none' && themes.effect !== 'classic'} />}
          </div>
        </article>}
      </div>
    </div>
    {!readOnly && <div className="dock">
      {(job?.steerError || error) && <p className="warning" role="alert">{job?.steerError || error}</p>}
      {!job && status === 'ready' && !head && <p className="warning">{tr('This Codex chat changed or is busy. Refresh the conversation.')}</p>}
      {account && !account.ready && <p className="warning">{statusText(account.reason) || tr('Enable the default Codex profile and sign in to reply.')}</p>}
      <div className="compose">
        {themes.glass && themes.theme === themes.active && <Glass theme={themes.theme} placement="dock" />}
        {draft?.restored && <small className="file-notice">{tr('Draft text restored.')}</small>}
        {voice.panel}
        <textarea aria-label={tr('Message')} rows={1} maxLength={32000} value={text} ref={field}
          disabled={!account?.identity} readOnly={voice.locked || !!job?.steering} placeholder={job ? tr('Write a follow-up') : tr('Ask anything')}
          onChange={event => change(event.target.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.repeat) return
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
            if (event.key === 'Escape' && job && !document.querySelector('.popup, dialog[open]')) stop()
          }} />
        <div className="editor-actions">
          <small className="truncate" title={tr('Replies use the local Codex account and appear in the original chat.')}>Codex</small>
          {draft && <DraftIndicator book={library.book} draftKey={draftKey} draft={draft} open={manageDrafts} />}
          <ModelPicker speed={speed} chat={{ id, ...choice }} models={models} disabled={readOnly} nextRequest={!!job} onPick={(model, effort) => library.pick(id, model, effort)} />
          {voice.button}
          {job && <button className="send" aria-label={tr('Stop')} onClick={stop}><Square fill="currentColor" /></button>}
          {(!job || !!text.trim()) && <button className="send" aria-label={tr('Send')} aria-busy={!!job?.steering}
            title={job ? tr('Send a follow-up now') : tr('Send')} disabled={!canSend} onClick={send}><ArrowUp /></button>}
        </div>
      </div>
    </div>}
  </div>
}
