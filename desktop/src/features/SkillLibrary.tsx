import { recent } from './skillCache'
import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, Check, ChevronRight, Download, LoaderCircle, Search, Star, Trash2 } from 'lucide-react'
import { describe } from '../ipc/workspace'
import { tr } from '../i18n'
import type { Item, Pack } from './skillGroups'
import './skills.css'

type Candidate = Item & { path: string, text: string, files: string[] }
type Preview = { ticket: string, repo: string, revision: string, candidates: Candidate[], skipped: number }
type Hit = { repo: string, description: string, topics: string[], stars: number }
type Page = { hits: Hit[], more: boolean }
type Result = { hit: Hit, preview?: Preview, error?: string }

const library = recent<Pack[]>(1)
const pages = recent<Page>()
export function resetSkillSearch() { pages.clear() }
const updated = 'pult:shared-skills-changed'

function discard(ticket: string) {
  void invoke('discard_skill_preview', { ticket }).catch(() => {})
}

export function refreshPacks() {
  library.clear()
  window.dispatchEvent(new Event(updated))
}

export async function syncSharedSkills(profile?: string) {
  const count = await invoke<number>('sync_shared_skills', { profile: profile ?? null })
  if (count) refreshPacks()
  return count
}

export function usePacks() {
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const reload = () => refresh(v => v + 1)
    window.addEventListener(updated, reload)
    return () => window.removeEventListener(updated, reload)
  }, [])
  const [packs, set] = useState<Pack[]>([])
  const [loading, setLoading] = useState(true)
  const [error, fail] = useState('')
  useEffect(() => {
    let current = true
    setLoading(true)
    fail('')
    void library.read('shared', () => invoke<Pack[]>('shared_skills')).then(result => {
      if (current) set(result ?? [])
    }, e => { if (current) fail(describe(e)) }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [revision])
  return { packs, loading, error }
}

export function LocalSkills({ text, insert, limit = 32000, packs }: {
  text: string, insert: (text: string) => void, limit?: number, packs: Pack[],
}) {
  if (!packs.length) return null
  const prefix = text.match(/^(?:\s*\$[\p{L}\p{N}_.-]+(?=\s|$))+/u)?.[0].trim().split(/\s+/) ?? []
  return <label>{tr('Shared skill')}
    <select value="" onChange={event => {
      if (event.target.value) insert('$' + event.target.value + ' ' + text)
    }}>
      <option value="">{tr('Add a skill to the request')}</option>
      {packs.map(p => <optgroup key={p.repo} label={p.repo}>
        {p.skills.map(s => <option key={s.name} value={s.name} title={s.description}
          disabled={text.length + s.name.length + 2 > limit || prefix.includes('$' + s.name)}>${s.name}</option>)}
      </optgroup>)}
    </select>
    {!!prefix.length && <small>{tr('Long skills may exceed the context window in economy mode.')}</small>}
  </label>
}

type Controls = { pending: boolean, working: (value: boolean) => void }

export function RemovePack({ pack, pending, working, removed }: Controls & { pack: Pack, removed: () => void }) {
  const [confirm, ask] = useState(false)
  const [error, fail] = useState('')
  const single = pack.skills.length === 1
  async function remove() {
    working(true)
    fail('')
    try {
      await invoke('remove_skills', {repo: pack.repo, revision: pack.revision})
      refreshPacks()
      removed()
    } catch (e) { fail(describe(e)) }
    finally { working(false) }
  }
  return <div className="skill-remove">
    {confirm ? <>
      <p>{single ? tr('Remove this skill for all accounts?') : tr('Remove this pack for all agents?')} {tr('Queued steps will lose access to these skills.')}</p>
      {error && <p className="warning" role="alert">{error}</p>}
      <button type="button" className="plain" disabled={pending} onClick={() => ask(false)}>{tr('Cancel')}</button>
      <button type="button" disabled={pending} onClick={() => void remove()}>{single ? tr('Remove skill') : tr('Remove pack')}</button>
    </> : <button type="button" className="plain" aria-label={tr('Remove {0}', pack.repo)} disabled={pending}
      onClick={() => {fail(''); ask(true)}}><Trash2 />{single ? tr('Remove skill') : tr('Remove pack')}</button>}
  </div>
}

function Instructions({item}: {item: Candidate}) {
  const [opened, setOpened] = useState(false)
  return <details onToggle={event => setOpened(event.currentTarget.open)}>
    <summary>{item.path} {item.files.length > 0 && ' + ' + item.files.length}</summary>
    {opened && <>
      {item.files.map(file => <code key={file}>{file}</code>)}
      <pre>{item.text}</pre>
    </>}
  </details>
}

function Choices({ preview, busy, installing, install, back, existing, match, inspect }: {
  preview: Preview, busy: boolean, installing: string, install: (paths: string[]) => void, back?: () => void, existing: Map<string, string>, match?: Candidate[], inspect?: () => void,
}) {
  const { repo, revision, candidates, skipped } = preview
  const [query, search] = useState('')
  const q = query.trim().toLowerCase()
  const shown = match ?? candidates.filter(s => !q || [s.name, s.description, s.path].some(v => v.toLowerCase().includes(q)))
  const available = shown.filter(s => !existing.has(s.name.toLowerCase()))
  const unique = new Set(available.map(s => s.name.toLowerCase())).size === available.length
  return <>
    <div className="skill-bar skill-origin">
      {back && <button type="button" className="plain" disabled={busy} onClick={back}><ArrowLeft />{tr('Back')}</button>}
      <strong>{repo}</strong><code title={revision}>{revision.slice(0, 9)}</code>
      {inspect && <button className="plain" type="button" disabled={busy} onClick={inspect}>{tr('Inspect skills')} ({candidates.length})<ChevronRight /></button>}
    </div>
    {!!skipped && <p className="warning">{tr('Unsupported SKILL.md files skipped ({0})', skipped)}</p>}
    {!match && candidates.length > 1 && <div className="skill-search">
      <Search aria-hidden="true" size={16} />
      <input type="search" value={query} aria-label={tr('Filter skills in this repository')}
        placeholder={tr('Filter skills in this repository')} onChange={e => search(e.target.value)} />
      {available.length > 1 && !q && unique && <button type="button" disabled={busy}
        onClick={() => install(available.map(s => s.path))}><Download />{tr('Install all ({0})', available.length)}</button>}
    </div>}
    {!unique && <p className="warning">{tr('Select just one copy of each name.')}</p>}
    {!match && !shown.length && <p>{tr('No results')}</p>}
    {shown.map(s => {
      const owner = existing.get(s.name.toLowerCase())
      const here = owner?.toLowerCase() === repo.toLowerCase()
      const conflict = owner && !here ? tr('This name is used by {0}.', owner) : ''
      const progress = installing === s.path || (!owner && installing === '*')
      return <article className="pack-item" key={s.path}>
        <div className="skill-bar">
          <strong>{'$' + s.name}</strong>
          <button type="button" className={here ? 'plain installed' : owner ? 'plain' : 'primary'} disabled={busy || !!owner}
            aria-label={conflict || (here ? tr('{0} is installed', s.name) : tr('Install {0}', s.name))}
            onClick={() => install([s.path])}>
            {here ? <><Check />{tr('Already installed')}</> : conflict ? tr('Name taken') : <>
              {progress ? <LoaderCircle className="skill-spinner" /> : <Download />}{tr('Install')}
            </>}
          </button>
        </div>
        {conflict && <small className="warning">{conflict}</small>}
        <p>{s.description}</p>
        <Instructions item={s} />
      </article>
    })}
  </>
}

type Browse = { repo: string } | { term: string, page: number }
const examples = ['openai/skills', 'anthropics/skills', 'blader/humanizer']
const topicKey = 'pult.skills.topics'
function savedTopics() {
  try { return localStorage.getItem(topicKey) ?? 'agent-skill' } catch { return 'agent-skill' }
}

function searchRequest(text: string, topics: string): Browse | undefined {
  const term = text.trim()
  if (term.includes('/')) return { repo: term }
  const tags = topics.trim().split(/[,\s]+/).filter(Boolean).map(t => '#' + t.replace(/^#/, ''))
  const query = [term, ...new Set(tags)].join(' ').trim()
  return query ? { term: query, page: 1 } : undefined
}

function matches(preview: Preview, term: string) {
  const words = term.toLowerCase().split(/\s+/).filter(w => w && !w.startsWith('#'))
  const exact = words.join(' ')
  const items = preview.candidates.filter(s => {
    const haystack = [s.name, s.path, s.description, preview.candidates.length === 1 ? preview.repo : ''].join(' ').toLowerCase()
    return words.every(w => haystack.includes(w))
  })
  return items.sort((a,b) => Number(b.name.toLowerCase() === exact) - Number(a.name.toLowerCase() === exact)).slice(0, 3)
}

export function SkillBrowser({ pending, working, packs, visible }: Controls & { packs: Pack[], visible: boolean }) {
  const [query, setQuery] = useState('')
  const [topics, setTopics] = useState(savedTopics)
  const [request, open] = useState<Browse & { refresh?: boolean }>()
  const [hits, results] = useState<Result[]>([])
  const [more, setMore] = useState(false)
  const [focus, select] = useState<Preview>()
  const [problem, warn] = useState('')
  const [status, report] = useState('')
  const [loading, setLoading] = useState(false)
  const [installing, setInstalling] = useState<{ ticket: string, path: string }>()
  const [started, start] = useState(false)
  useEffect(() => {
    if (!visible) report('')
    else if (!started) {
      start(true)
      open(searchRequest('', topics))
    }
  }, [visible, started, topics])

  useEffect(() => {
    if (!request) return
    let current = true
    const refresh = request.refresh
    const tickets: string[] = []
    const batch = crypto.randomUUID()
    results([])
    select(undefined)
    setMore(false)
    setLoading(true)
    warn('')
    report('')
    async function load(source: Browse) {
      if ('repo' in source) {
        const preview = await invoke<Preview>('preview_skills', {repo:source.repo, batch})
        if (!current) return discard(preview.ticket)
        tickets.push(preview.ticket)
        select(preview)
        return
      }
      const page = await pages.read(JSON.stringify([source.term,source.page]), () =>
        invoke<Page>('search_skill_repos', {query:source.term, page:source.page}))
      if (!current) return
      setMore(page.more)
      const name = source.term.split(' ')[0]!.toLowerCase()
      const exact = (hit: Hit) => Number(hit.repo.split('/')[1]?.toLowerCase() === name)
      const ordered = [...page.hits].sort((a,b) => exact(b) - exact(a))
      results(ordered.map(hit => ({ hit })))
      // Rust bounds concurrent downloads and cancels superseded batches.
      await Promise.all(ordered.map(async (hit, index) => {
        let row: Result
        try {
          const preview = await invoke<Preview>('preview_skills', {repo:hit.repo, slot:index + 1, batch, ...(refresh && {refresh:true})})
          if (!current) return discard(preview.ticket)
          tickets.push(preview.ticket)
          row = { hit, preview }
        } catch (e) {
          if (!current) return
          row = { hit, error:describe(e) }
        }
        results(rows => rows.map((r,i) => i === index ? row : r))
      }))
    }
    void load(request).catch(e => { if (current) warn(describe(e)) }).finally(() => { if (current) setLoading(false) })
    return () => { current = false; discard(batch); tickets.forEach(discard) }
  }, [request])
  if (!visible) return null
  const busy = pending || !!installing
  const existing = new Map<string, string>()
  for (const pack of packs) for (const item of pack.skills) existing.set(item.name.toLowerCase(), pack.repo)
  const search = searchRequest(query, topics)
  function submit() {
    if (!search || busy) return
    try { localStorage.setItem(topicKey, topics.trim()) } catch { /* The filter still works for this view. */ }
    open(search)
  }
  async function install(preview: Preview, paths: string[]) {
    if (busy) return
    setInstalling({ticket:preview.ticket, path:paths.length === 1 ? paths[0]! : '*'})
    working(true)
    warn('')
    report('')
    try {
      await invoke('install_skills', { ticket: preview.ticket, paths })
      refreshPacks()
      report(tr('Installed for all accounts ({0})', paths.length))
    } catch (e) { warn(describe(e)) }
    finally {
      setInstalling(undefined)
      working(false)
    }
  }
  function choices(preview: Preview, match?: Candidate[]) {
    return <Choices key={preview.ticket} preview={preview} existing={existing} busy={busy}
      installing={installing?.ticket === preview.ticket ? installing.path : ''}
      back={!match && hits.length ? () => select(undefined) : undefined}
      match={match} inspect={match ? () => select(preview) : undefined}
      install={paths => void install(preview, paths)} />
  }
  const sources = [...new Set([...examples, ...packs.map(p => p.repo), ...(focus ? [focus.repo] : [])])]
  const active = request && 'repo' in request ? request.repo : ''
  const page = request && 'term' in request ? request : undefined
  const rows = hits.map(r => ({ ...r, items:r.preview && page ? matches(r.preview, page.term) : [] }))
  const hasMatches = rows.some(r => r.items.length)
  const other = rows.filter(r => !r.items.length && (r.error || r.preview))
  return <div className="skill-library" aria-busy={busy || loading}>
    <div className="skill-search">
      <Search aria-hidden="true" size={16} />
      <input type="search" maxLength={120} value={query} disabled={busy}
        aria-label={tr('Search GitHub')} placeholder={tr('Name, #topic, owner/repo or GitHub URL')}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }}
        onChange={e => setQuery(e.target.value)} />
      <button type="button" className="primary" disabled={busy || !search} onClick={submit}>{tr('Search')}</button>
    </div>
    <div className="skill-filters">
      <label>{tr('GitHub topics')}
        <input type="search" value={topics} maxLength={100} disabled={busy} placeholder={tr('All topics')}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }}
          onChange={e => setTopics(e.target.value)} />
      </label>
      <label>{tr('Browse repositories')}
        <select value={focus?.repo ?? active} disabled={busy}
          onChange={e => {setQuery(''); open({repo:e.target.value})}}>
          <option value="" disabled>{tr('Browse repositories')}</option>
          {sources.map(repo => <option key={repo} value={repo}>{repo}</option>)}
        </select>
      </label>
    </div>
    <small>{tr('Separate required topics with spaces. Clear the field to search without tags.')}</small>
    <p className="skill-notice">{tr('Install once for every current and future Codex account in Pult. Local Ollama agents can use the same skills.')}</p>
    <small>{tr('Review the instructions and files. Only install skills from authors you trust. Codex may use them automatically.')}</small>
    {status && <p className="skill-success" role="status"><Check size={14} /> {status}</p>}
    {problem && <p className="warning" role="alert">{problem}
      {request && <button type="button" className="plain" disabled={busy || loading}
        onClick={() => {resetSkillSearch(); open({...request,refresh:true})}}>{tr('Refresh list')}</button>}
    </p>}
    {loading && !hits.length && <p role="status">{tr('Loading skills…')}</p>}
    {focus ? choices(focus) : page && <>
      {!loading && !problem && !hasMatches && (!rows.length || rows.some(r => r.preview)) && <p>{tr('No results')}</p>}
      {rows.map(({hit,preview,items,error}) => !preview && !error ? <article className="pack-item" key={hit.repo} aria-busy="true">
        <div className="skill-bar"><strong>{hit.repo}</strong><LoaderCircle className="skill-spinner" size={15} aria-label={tr('Loading skills…')} /></div>
        <small>{hit.description}</small>
      </article> : preview && items.length > 0 && <section key={preview.ticket}>
        {choices(preview,items)}
        <small className="skill-meta"><Star size={12} /> {hit.stars} · {hit.topics.map(t => '#'+t).join(' ')}</small>
      </section>)}
      {!!other.length && <details className="skill-other" open={!loading && !hasMatches}>
        <summary>{tr('Other repositories ({0})', other.length)}</summary>
        {other.map(({hit,preview,error}) => <article key={hit.repo} className="pack-item">
          <div className="skill-bar"><strong>{hit.repo}</strong>
            <button type="button" disabled={busy} onClick={() => preview ? select(preview) : open({repo:hit.repo})}>
              {tr('Inspect skills')}<ChevronRight />
            </button>
          </div>
          <small>{error || hit.description}</small>
        </article>)}
      </details>}
      {(page.page > 1 || more) && <div className="skill-bar skill-pages">
        <button type="button" disabled={busy || page.page === 1} onClick={() => open({...page,page:page.page-1})}>{tr('Previous page')}</button>
        <span>{page.page}</span>
        <button type="button" disabled={busy || !more} onClick={() => open({...page,page:page.page+1})}>{tr('Next page')}</button>
      </div>}
    </>}
  </div>
}
