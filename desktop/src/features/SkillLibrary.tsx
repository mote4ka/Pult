import { recent } from './skillCache'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, FileArchive, FolderOpen, X, BookMarked, Check, ChevronRight, Download, LoaderCircle, Search, Star, Trash2 } from 'lucide-react'
import { describe } from '../ipc/workspace'
import { tr } from '../i18n'
import type { Item, Pack } from './skillGroups'
import './skills.css'

type Candidate = Item & { path: string, text: string, files: string[] }
type Preview = { ticket: string, repo: string, revision: string, candidates: Candidate[], skipped: number }
type Hit = { repo: string, description: string, topics: string[], stars: number }
type Page = { hits: Hit[], pages: number, total: number }
type Result = { repo: string, hit?: Hit, preview?: Preview | null, error?: string }

const library = recent<Pack[]>(1)
const pages = recent<Page>()
const metadata = recent<Hit>()
export function resetSkillSearch() { pages.clear(); metadata.clear() }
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

// Only cache public descriptions for installed repositories. Opening the
// shared library never needs a GitHub request, including for legacy packs.
const descriptionKey = (repo: string) => 'pult.skills.description.' + repo.toLowerCase()

export function withDescription(pack: Pack): Pack {
  try {
    const description = localStorage.getItem(descriptionKey(pack.repo))
    if (description) return { ...pack, description }
  } catch { /* Local storage may be unavailable. */ }
  return pack
}

export function RepositoryHeading({ repo, description, stars, revision }: {
  repo: string, description?: string, stars?: number, revision?: string,
}) {
  return <>
    <div className="skill-bar skill-repo-title">
      <BookMarked aria-hidden="true" size={16} />
      <strong dir="auto">{repo.startsWith('_local/') ? tr('From disk · {0}',repo.slice(7).replace(/-[a-f0-9]{10}$/, '')) : repo}</strong>
      {revision && <code title={revision}>{revision.slice(0, 9)}</code>}
      {stars !== undefined && <span><Star aria-hidden="true" size={14} />{stars}</span>}
    </div>
    {description && <p dir="auto" className="skill-description" title={description}>{description}</p>}
  </>
}

export function RepositoryToggle({ open, toggle, label }: {
  open: boolean, toggle: () => void, label: string,
}) {
  return <button type="button" className="plain skill-expand" aria-expanded={open} onClick={toggle}>
    <ChevronRight className="skill-arrow" aria-hidden="true" />{label}
  </button>
}

function InstallAll({ preview, existing, busy, installing, install }: {
  preview: Preview, existing: Map<string, string>, busy: boolean, installing: boolean, install: (paths: string[]) => void,
}) {
  // The card action always covers the repository, even while filtering its rows.
  const available = preview.candidates.filter(s => !existing.has(s.name.toLowerCase()))
  const conflicts = preview.candidates.filter(s => {
    const owner = existing.get(s.name.toLowerCase())
    return owner && owner.toLowerCase() !== preview.repo.toLowerCase()
  }).length
  const duplicate = new Set(available.map(s => s.name.toLowerCase())).size !== available.length
  if (!available.length && !conflicts) return <small className="installed"><Check />{tr('All installed')}</small>
  return <>
    {!!available.length && <button type="button" className="skill-install-all" disabled={busy || duplicate}
      onClick={() => install(available.map(s => s.path))}>
      {installing ? <LoaderCircle aria-hidden="true" className="skill-spinner" /> : <Download aria-hidden="true" />}
      {tr('Install all ({0})', available.length)}
    </button>}
    {duplicate && <small className="warning">{tr('Select just one copy of each name.')}</small>}
    {!!conflicts && <small className="warning">{tr('Names taken by other repositories ({0})', conflicts)}</small>}
  </>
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

function Choices({ preview, busy, installing, install, existing }: {
  preview: Preview, busy: boolean, installing: string, install: (paths: string[]) => void, existing: Map<string, string>,
}) {
  const { repo, candidates, skipped } = preview
  const [query, search] = useState('')
  const q = query.trim().toLowerCase()
  const shown = candidates.filter(s => !q || [s.name, s.description, s.path].some(v => v.toLowerCase().includes(q)))
  return <>
    {!!skipped && <p className="warning">{tr('Unsupported SKILL.md files skipped ({0})', skipped)}</p>}
    {candidates.length > 1 && <div className="skill-search">
      <Search aria-hidden="true" size={16} />
      <input type="search" value={query} aria-label={tr('Filter skills in this repository')}
        placeholder={tr('Filter skills in this repository')} onChange={e => search(e.target.value)} />
    </div>}
    {!shown.length && <p>{tr('No results')}</p>}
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

export function DiskImport({packs, pending, working}: Controls & {packs: Pack[]}) {
  const [preview, show] = useState<Preview>()
  const [installing, mark] = useState('')
  const [error, fail] = useState('')
  const [message, report] = useState('')
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  useEffect(() => () => { if (preview) discard(preview.ticket) }, [preview])
  async function pick(folder: boolean) {
    working(true)
    fail('')
    report('')
    try {
      const result = await invoke<Preview | null>('preview_disk_skills', {folder})
      if (result && live.current) show(result)
      else if (result) discard(result.ticket)
    } catch (e) { show(undefined); fail(describe(e)) }
    finally { working(false) }
  }
  async function install(paths: string[]) {
    if (!preview || pending || installing) return
    mark(paths.length === 1 ? paths[0]! : '*')
    working(true)
    fail('')
    report('')
    try {
      await invoke('install_skills', { ticket: preview.ticket, paths })
      refreshPacks()
      report(tr('Installed for all accounts ({0})', paths.length))
    } catch (e) { fail(describe(e)) }
    finally { mark(''); working(false) }
  }
  const existing = new Map<string,string>()
  for (const p of packs) for (const item of p.skills) existing.set(item.name.toLowerCase(), p.repo)
  return <div className="skill-library">
    <div className="skill-profile">
      <button type="button" disabled={pending} title="ZIP, TAR, TAR.GZ" onClick={()=>void pick(false)}><FileArchive />{tr('From archive')}</button>
      <button type="button" disabled={pending} onClick={()=>void pick(true)}><FolderOpen />{tr('From folder')}</button>
    </div>
    {error && <p role="alert" className="warning">{error}</p>}
    {message && <small className="skill-success" role="status">{message}</small>}
    {preview && <article className="skill-repo" key={preview.ticket}>
      <div className="skill-bar">
        <RepositoryHeading repo={preview.repo} />
        <InstallAll preview={preview} existing={existing} busy={pending} installing={installing==='*'} install={install} />
        <button type="button" className="plain" aria-label={tr('Close preview')} disabled={pending}
          onClick={()=>{ show(undefined); fail('') }}><X size={15}/></button>
      </div>
      <p>{tr('Review the instructions and scripts. Install only trusted skills. Originals stay on disk.')}</p>
      <Choices preview={preview} existing={existing} busy={pending} installing={installing} install={install}/>
    </article>}
  </div>
}

type SearchPage = { term: string, page: number, perPage: number, minStars: number }
type Browse = { repo: string, hit?: Hit, back?: { request: SearchPage, expanded: Set<string> } } | SearchPage
type Load = { request: Browse, refresh?: boolean, expanded?: Set<string> }
const examples = ['openai/skills', 'anthropics/skills', 'blader/humanizer']
const topicKey = 'pult.skills.topics'
function savedTopics() {
  try { return localStorage.getItem(topicKey) ?? 'agent-skill' } catch { return 'agent-skill' }
}

function searchRequest(text: string, topics: string, perPage: number, minStars: number): Browse | undefined {
  const term = text.trim()
  if (term.includes('/')) return { repo: term }
  const tags = topics.trim().split(/[,\s]+/).filter(Boolean).map(t => '#' + t.replace(/^#/, ''))
  const query = [term, ...new Set(tags)].join(' ').trim()
  return query ? { term: query, page: 1, perPage, minStars } : undefined
}

export function SkillBrowser({ pending, working, packs, visible, descriptionsChanged }: Controls & {
  packs: Pack[], visible: boolean, descriptionsChanged: () => void,
}) {
  const [query, setQuery] = useState('')
  const [topics, setTopics] = useState(savedTopics)
  const [job, schedule] = useState<Load>()
  const request = job?.request
  function open(request: Browse | undefined) {
    if (request) schedule({request})
  }
  const [hits, results] = useState<Result[]>([])
  useEffect(() => {
    // Metadata can arrive after a direct-link preview or after installation.
    let changed = false
    for (const {hit} of hits) {
      if (!hit || !packs.some(pack => pack.repo === hit.repo)) continue
      try {
        const key = descriptionKey(hit.repo)
        const description = hit.description?.trim() ?? ''
        if ((localStorage.getItem(key) ?? '') === description) continue
        if (description) localStorage.setItem(key, description)
        else localStorage.removeItem(key)
        changed = true
      } catch { /* Use the skill description. */ }
    }
    if (changed) descriptionsChanged()
  }, [hits, packs, descriptionsChanged])
  const [perPage, setPerPage] = useState(6)
  const [stars, setStars] = useState('')
  const [summary, setSummary] = useState<Pick<Page, 'total' | 'pages'>>()
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [problem, warn] = useState('')
  const [status, report] = useState('')
  const [loading, setLoading] = useState(false)
  const [installing, setInstalling] = useState<{ ticket: string, path: string }>()
  const [started, start] = useState(false)
  useEffect(() => {
    if (!visible) report('')
    else if (!started) {
      start(true)
      open(searchRequest('', topics, perPage, Number(stars)))
    }
  }, [visible, started, topics, perPage, stars])

  useEffect(() => {
    if (!job) return
    let current = true
    const { request, refresh } = job
    const tickets: string[] = []
    const batch = crypto.randomUUID()
    results([])
    if (!refresh) setExpanded(job.expanded ?? new Set('repo' in request ? [request.repo] : []))
    setSummary(undefined)
    setLoading(true)
    warn('')
    report('')
    function update(index: number, patch: Partial<Result>) {
      if (current) results(rows => rows.map((row, i) => i === index ? {...row, ...patch} : row))
    }
    async function load(source: Browse) {
      let rows: Result[]
      const direct = 'repo' in source
      if (direct) {
        rows = [{ repo:source.repo, hit:source.hit }]
        // Search results already have metadata. A direct URL can still show
        // and install skills when the GitHub REST API is rate-limited.
        if (!source.hit) {
          void metadata.read(source.repo, () => invoke<Hit>('skill_repo_info', {repo:source.repo}), refresh)
            .then(hit => update(0, {hit}), () => {})
        }
      } else {
        const args = {query:source.term, page:source.page, minStars:source.minStars, perPage:source.perPage}
        const page = await pages.read(JSON.stringify(args), () => invoke<Page>('search_skill_repos', args))
        if (!current) return
        setSummary({pages: page.pages, total: page.total})
        const name = source.term.split(' ')[0]!.toLowerCase()
        const exact = (hit: Hit) => Number(hit.repo.split('/')[1]?.toLowerCase() === name)
        rows = [...page.hits].sort((a,b) => exact(b) - exact(a)).map(hit => ({ repo:hit.repo, hit }))
      }
      results(rows)
      // Rust bounds concurrent downloads and cancels superseded batches.
      await Promise.all(rows.map(async ({repo}, index) => {
        try {
          const preview = await invoke<Preview | null>('preview_skills', {
            repo, batch, ...(!direct && {slot:index + 1}), ...(refresh && {refresh:true}),
          })
          if (preview) {
            if (!current) return discard(preview.ticket)
            tickets.push(preview.ticket)
          }
          update(index, {preview})
        } catch (e) {
          update(index, {error:describe(e)})
        }
      }))
    }
    void load(request).catch(e => { if (current) warn(describe(e)) }).finally(() => { if (current) setLoading(false) })
    return () => { current = false; discard(batch); tickets.forEach(discard) }
  }, [job])
  if (!visible) return null
  const busy = pending || !!installing
  const existing = new Map<string, string>()
  for (const pack of packs) for (const item of pack.skills) existing.set(item.name.toLowerCase(), pack.repo)
  const search = searchRequest(query, topics, perPage, Number(stars))
  const direct = !!search && 'repo' in search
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
  function toggle(repo: string) {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(repo)) next.delete(repo)
      else next.add(repo)
      return next
    })
  }
  const activeRepo = request && 'repo' in request ? hits[0]?.preview?.repo : undefined
  const sources = [...new Set([...examples, ...packs.filter(p => !p.repo.startsWith('_local/')).map(p => p.repo), ...(activeRepo ? [activeRepo] : [])])]
  const page = request && 'term' in request ? request : undefined
  const back = request && 'repo' in request ? request.back : undefined
  function retry() {
    resetSkillSearch()
    if (request) schedule({request,refresh:true})
  }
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
        <input type="search" value={topics} maxLength={100} disabled={busy || direct} placeholder={tr('All topics')}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }}
          onChange={e => setTopics(e.target.value)} />
      </label>
      <label>{tr('Quick access')}
        <select value="" disabled={busy}
          onChange={e => {setQuery(e.target.value); open({repo:e.target.value})}}>
          <option value="" disabled>{tr('Choose a repository')}</option>
          {sources.map(repo => <option key={repo} value={repo}>{repo}</option>)}
        </select>
      </label>
      <label>{tr('Minimum stars')}
        <input type="number" min={0} max={999999999} placeholder="0" value={stars} disabled={busy || direct}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submit() } }}
          onChange={e => { if (/^\d{0,9}$/.test(e.target.value)) setStars(e.target.value) }} />
      </label>
      <label>{tr('Repositories per page')}
        <select value={perPage} disabled={busy || direct} onChange={e => {
          const size = Number(e.target.value)
          setPerPage(size)
          if (search && 'term' in search) open({...search, perPage:size})
        }}>
          {[3, 6, 10].map(n => <option key={n}>{n}</option>)}
        </select>
      </label>
    </div>
    <small>{direct ? tr('A direct link opens the repository without search filters.') :
      tr('Separate required topics with spaces. Clear the field to search without tags.')}</small>
    <small className="skill-notice">{tr('Install only trusted skills. All accounts can use them automatically.')}</small>
    {back && <button className="plain" type="button" disabled={busy}
      onClick={() => schedule(back)}><ArrowLeft />{tr('Back')}</button>}
    {status && <p className="skill-success" role="status"><Check size={14} /> {status}</p>}
    {problem && <p className="warning" role="alert">{problem}
      {request && <button type="button" className="plain" disabled={busy || loading}
        onClick={retry}>{tr('Refresh list')}</button>}
    </p>}
    {loading && !hits.length && <p role="status">{tr('Loading skills…')}</p>}
    {page && <>
      {summary && <p className="skill-total">{tr('Repositories found · {0}', summary.total)}
        {summary.total > 1000 && <small>{tr('GitHub makes only the first 1,000 results available.')}</small>}
      </p>}
      {summary && summary.pages > 0 && <div className="skill-bar skill-pages">
        <button type="button" disabled={busy || page.page === 1} onClick={() => open({...page,page:page.page-1})}>{tr('Previous page')}</button>
        <span aria-live="polite">{tr('Page {0} of {1}', page.page, summary.pages)}</span>
        <button type="button" disabled={busy || page.page >= summary.pages} onClick={() => open({...page,page:page.page+1})}>{tr('Next page')}</button>
      </div>}
      {!loading && !problem && !hits.length && <p>{tr('No results')}</p>}
    </>}
    {hits.map(({repo,hit,preview,error}) => {
      const title = hit?.repo ?? preview?.repo ?? repo
      const count = preview?.candidates.length ?? 0
      const show = expanded.has(repo)
      const waiting = preview === undefined && !error
      return <article className="skill-repo" key={repo} aria-label={title} aria-busy={waiting}>
        <RepositoryHeading repo={title} description={hit?.description} stars={hit?.stars} revision={show ? preview?.revision : undefined} />
        {!!hit?.topics.length && <small className="skill-topics">{hit.topics.map(t => '#'+t).join(' ')}</small>}
        <div className="skill-bar skill-repo-actions">
          {waiting ? <small><LoaderCircle className="skill-spinner" aria-hidden="true" size={14} />{tr('Loading skills…')}</small>
            : error ? <>
              <small className="warning" role={page ? undefined : 'alert'}>
                {page && error === tr('GitHub response is too large.')
                  ? tr('Too large for automatic preview. Inspect the skills separately.') : error}
              </small>
              <button type="button" className="plain" disabled={busy}
                onClick={page ? () => open({repo,hit,back:{request:page,expanded}}) : retry}>
                {page ? tr('Inspect skills') : tr('Refresh list')}
              </button>
            </> : preview && count ? <>
              <RepositoryToggle open={show} toggle={() => toggle(repo)} label={tr('Skills in this repository ({0})', count)} />
              <InstallAll preview={preview} existing={existing} busy={busy} installing={installing?.ticket === preview.ticket}
                install={paths => void install(preview, paths)} />
            </> : <small>{tr('Skills in this repository ({0})', 0)}</small>}
        </div>
        {show && preview && count > 0 && <Choices key={preview.ticket} preview={preview} existing={existing} busy={busy}
          installing={installing?.ticket === preview.ticket ? installing.path : ''}
          install={paths => void install(preview, paths)} />}
      </article>
    })}
  </div>
}
