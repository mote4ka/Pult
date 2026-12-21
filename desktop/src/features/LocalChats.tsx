import { invoke } from '@tauri-apps/api/core'
import { Eye, Folder, Image, MessagesSquare, RefreshCw, Search, X } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { locale, tr } from '../i18n'
import { Answer } from './Message'
import './local-chats.css'

interface Thread { id: string, title: string, folder: string, updatedAt: number }
interface Message { user: boolean, text: string, images: number, truncated: boolean }
interface Page<T> { data: T[], nextCursor: string | null }

// Each search and each opened chat has its own keyed instance. Discard late
// responses when leaving it, including responses from pagination and retries.
function usePages<T>(load: (cursor: string | null) => Promise<Page<T>>, delay = 0) {
  const [pages, setPages] = useState<Page<T>[]>([])
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null })
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  useEffect(() => {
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

function ThreadList({ archived, query, selected, select }: {
  archived: boolean, query: string, selected?: string, select: (thread: Thread) => void,
}) {
  const load = useCallback((cursor: string | null) =>
    invoke<Page<Thread>>('list_codex_threads', { archived, query, cursor }), [archived, query])
  const { pages, status, next, more } = usePages(load, query ? 280 : 0)
  const rows = new Map(pages.flatMap(page => page.data.map(row => [row.id, row] as const)))
  const format = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' })
  return <div className="local-list" aria-busy={status === 'loading'}>
    {Array.from(rows.values(), row => {
      const name = row.title || tr('Untitled chat')
      const date = new Date(row.updatedAt * 1000)
      return <button key={row.id} type="button" className="plain local-row" title={name}
        aria-current={row.id === selected ? 'true' : undefined} onClick={() => select(row)}>
        <span className="local-title">{name}</span>
        <span className="local-detail">
          {row.folder && <><Folder /><span className="truncate">{row.folder}</span></>}
          {row.updatedAt > 0 && <time title={date.toLocaleString(locale)}>{format.format(date)}</time>}
        </span>
      </button>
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

function Reader({ id }: { id: string }) {
  const load = useCallback((cursor: string | null) =>
    invoke<Page<Message>>('read_codex_thread', { threadId: id, cursor }), [id])
  const { pages, status, next, more } = usePages(load)
  const scroll = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  useLayoutEffect(() => {
    const node = scroll.current!
    if (pages.length) node.scrollTop = node.scrollHeight - offset.current
  }, [pages])
  function earlier() {
    const node = scroll.current!
    offset.current = node.scrollHeight - node.scrollTop
    more()
  }
  return <div className="local-scroll" tabIndex={0} ref={scroll} aria-busy={status === 'loading'}>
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
    </div>
  </div>
}

export function LocalChats({ box, close }: { box: RefObject<HTMLDialogElement | null>, close: () => void }) {
  const [query, search] = useState('')
  const [archived, archive] = useState(false)
  const [selected, select] = useState<Thread>()
  const [revision, refresh] = useState(0)
  const term = query.trim()
  return <dialog className="local-chats" ref={box} aria-labelledby="local-heading"
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="local-library">
      <div className="local-bar">
        <h2 id="local-heading">{tr('Local Codex chats')}</h2>
        <button className="icon ml-auto" onClick={() => refresh(value => value + 1)}
          title={tr('Refresh list')} aria-label={tr('Refresh list')}><RefreshCw /></button>
      </div>
      <div className="local-search">
        <Search /><input type="search" autoFocus maxLength={200} placeholder={tr('Search by title')}
          aria-label={tr('Search by title')} value={query} onChange={event => search(event.target.value)} />
      </div>
      <div className="local-tabs">
        {[false, true].map(value => <button key={String(value)} className="plain" aria-pressed={archived === value}
          onClick={() => { if (value !== archived) { archive(value); select(undefined) } }}>
          {value ? tr('Archive') : tr('Recent')}
        </button>)}
      </div>
      <ThreadList key={`${revision}:${archived}:${term}`} archived={archived} query={term} selected={selected?.id} select={select} />
    </div>
    <section className="local-reader">
      <div className="local-bar">
        {selected && <strong className="truncate" title={selected.title}>{selected.title || tr('Untitled chat')}</strong>}
        <span className="local-mode"><Eye />{tr('Read only')}</span>
        <button className="icon" title={tr('Close')} aria-label={tr('Close')} onClick={close}><X /></button>
      </div>
      {selected ? <Reader key={`${revision}:${selected.id}`} id={selected.id} /> :
        <div className="local-empty">
          <MessagesSquare /><h2>{tr('Select a chat')}</h2>
          <p>{tr('These chats stay in Codex. Opening one does not add it to a Pult project or send anything to a model.')}</p>
        </div>}
    </section>
  </dialog>
}
