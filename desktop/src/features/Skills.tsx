import { recent } from './skillCache'
import { useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { BookOpen, Check, ChevronRight, Folder, FolderOpen, Github, Package, Plus, RefreshCw, Search, UserRound, X } from 'lucide-react'
import { describe, type Profile } from '../ipc/workspace'
import { tr } from '../i18n'
import {
  DiskImport, refreshPacks, RemovePack, RepositoryHeading, RepositoryToggle, SkillBrowser, syncSharedSkills, usePacks, withDescription,
} from './SkillLibrary'
import { LocalSkillMatch } from './LocalSkillMatch'
import { groups, isBuiltIn, isPackage, labelKey, localInventory, profileLabels, readLabels, type Group, type Pack, type Row, type Skill } from './skillGroups'
import './skills.css'

type Catalog = { skills: Skill[], errors: { path: string }[], limited?: boolean }
type Inventory = Omit<Catalog, 'skills'> & { skills: Omit<Skill, 'scope' | 'enabled'>[] }

async function discover(): Promise<Catalog> {
  const local = await invoke<Inventory>('local_skills')
  return { ...local, skills: local.skills.map(s => ({ ...s, scope:'local', enabled:false })) }
}
type Picker = { text: string, insert: (text: string) => void }
type Change = Pick<Skill, 'path' | 'name' | 'enabled'>

function scopeLabel(scope: string) {
  switch (scope) {
    case 'system': return tr('System')
    case 'user': return tr('User skill')
    case 'repo': return tr('Repository skill')
    case 'admin': return tr('Managed skill')
    default: return scope
  }
}

function selectedNames(text: string) {
  const names = new Set<string>()
  for (const word of text.trimStart().split(/\s+/)) {
    if (!/^\$[\p{L}\p{N}_.-]+$/u.test(word)) break
    names.add(word.slice(1))
  }
  return names
}

const catalogs = recent<Catalog>()
window.addEventListener('pult:shared-skills-changed', catalogs.clear)
function load(profile: string, change?: Change, force = false) {
  return catalogs.read(profile, () => invoke<Catalog>('codex_skills', { profile, change: change ?? null }), force || !!change)
}

function InstalledRepository({ pack, matches, searching, children }: {
  pack: Pack, matches: number, searching: boolean, children: () => ReactNode,
}) {
  const [open, setOpen] = useState(searching)
  const description = pack.description || pack.skills.find(s => s.description.trim())?.description
  return <article className="skill-repo" aria-label={pack.repo}>
    <RepositoryHeading repo={pack.repo} description={description} />
    <div className="skill-bar skill-repo-actions">
      <RepositoryToggle open={open} toggle={() => setOpen(!open)} label={tr('Installed skills ({0})', pack.skills.length)} />
      {matches < pack.skills.length && <small>{tr('Matches ({0})', matches)}</small>}
    </div>
    {open && children()}
  </article>
}

// A new component is mounted for each profile. Late replies cannot replace
// the list in another profile or insert items in another chat's draft.
function SkillList({ profile, pending, working, picker, packs = [], removed, local = false }: {
  profile: string, pending?: boolean, working?: (busy: boolean) => void, picker?: Picker,
  packs?: Pack[], removed?: () => void, local?: boolean,
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(!!profile || local)
  const [query, setQuery] = useState('')
  const [labels, setLabels] = useState(() => profile || local ? readLabels(profile) : new Map<string, string>())
  const [editing, edit] = useState(false)
  const [marked, mark] = useState(new Set<string>())
  const [label, setLabel] = useState('')
  function finish() {
    mark(new Set())
    edit(false)
    setLabel('')
  }
  function apply(name: string, paths = marked) {
    const next = new Map(labels)
    for (const path of paths) {
      if (name) next.set(path, name)
      else next.delete(path)
    }
    try {
      localStorage.setItem(labelKey(profile), JSON.stringify([...next]))
      setLabels(next)
      setError('')
      finish()
      return true
    } catch { setError(tr('Could not save skill groups.')); return false }
  }
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!profile && !local) return
    let current = true
    setLoading(true)
    setError('')
    if (local) setCatalog(undefined)
    const request = local ? discover() : load(profile, undefined, revision > 0)
    void request.then(data => {
      if (current) setCatalog(data)
    }, e => {
      if (current) setError(describe(e))
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [profile, revision, local])

  async function toggle({ name, path, enabled }: Skill) {
    working?.(true)
    setError('')
    try {
      setCatalog(await load(profile, { name, path, enabled: !enabled }))
    } catch (e) {
      // A write may have succeeded even if the second list call failed.
      setCatalog(undefined)
      setError(describe(e))
    } finally { working?.(false) }
  }
  const skills = useMemo(() => local ? localInventory(catalog?.skills ?? [], packs) : catalog?.skills ?? [],
    [catalog, local, packs])
  const enabled = skills.filter(s => s.enabled)
  const counts = new Map<string, number>()
  for (const s of enabled) counts.set(s.name, (counts.get(s.name) ?? 0) + 1)
  const q = query.trim().toLowerCase()
  const displayLabels = useMemo(() => profile ? profileLabels(skills, labels, readLabels('')) : labels,
    [profile, skills, labels])
  const shown = groups(skills, displayLabels, q, !!picker, scopeLabel, local ? [] : packs)
  const shared = !profile && !picker && !local
  const packages = shared ? [] : shown.filter(isPackage)
  const singles = shared ? [] : shown.filter(g => !isPackage(g)).flatMap(group => group.rows.map(row => ({ group, row })))
    .sort((a, b) => a.row.name.localeCompare(b.row.name))
  const editable = new Set(shown.filter(g => !g.repo).flatMap(g =>
    g.rows.flatMap(({native}) => native && !isBuiltIn(native) ? [native.path] : [])))
  const selected = selectedNames(picker?.text ?? '')
  const busy = loading || !!pending
  const [expanded, expand] = useState(new Set<string>())
  function setOpen(id: string, open: boolean) {
    expand(prev => {
      if (prev.has(id) === open) return prev
      const next = new Set(prev)
      if (open) next.add(id)
      else next.delete(id)
      return next
    })
  }
  function entry(row: Row, group: Group, single = false) {
    const s = row.native
    const key = s?.path ?? group.id + '/' + row.name
    const heading = <span className="skill-title">
      <strong>{'$' + row.name}</strong>
      {local && s && <small>{s.path.replaceAll('\\', '/').includes('/.agents/skills/') ? '.agents' : '.codex'}</small>}
      {local && s?.sharedCopy && <small>{tr('Same SKILL.md in shared skills')}</small>}
      {!shared && !local && (group.repo ? <small>{single ? group.repo : tr('Shared skill')}</small> : s && <small>{scopeLabel(s.scope)}</small>)}
    </span>
    if (picker && s) {
      const picked = selected.has(s.name)
      const next = '$' + s.name + ' ' + picker.text
      const issue = counts.get(s.name) !== 1 ? tr('Several skills share this name. Keep one enabled in Settings.')
        : !/^[\p{L}\p{N}_.-]+$/u.test(s.name) ? tr('This name cannot be inserted into a message.')
        : next.length > 32000 ? tr('Shorten the message before adding a skill.') : ''
      return <button type="button" key={key} className="plain skill-choice" aria-label={'$' + s.name}
        disabled={picked || !!issue || busy} onClick={() => picker.insert(next)}>
        <span>{heading}<small className={issue ? 'warning' : undefined}>{issue || s.description}</small></span>
        {picked ? <Check /> : <Plus />}
      </button>
    }
    return <div className="skill-entry" key={key}>
      <div>
        {heading}
        {(!shared || group.total > 1 || (group.pack?.description && group.pack.description !== row.description)) &&
          <p>{row.description}</p>}
        {s?.enabled && (counts.get(s.name) ?? 0) > 1 && <small className="warning">{tr('Several skills share this name. Keep one enabled in Settings.')}</small>}
        {!s && catalog && !loading && <small className="warning">{tr('This profile has not detected the shared skill. Refresh the list.')}</small>}
        {(s || group.pack) && <details>
          <summary>{tr('Skill file')}</summary>
          {s && <code>{s.path}</code>}
          {group.pack && <code>{group.pack.repo} · {row.commit ?? group.pack.revision}</code>}
        </details>}
      </div>
      {s && (editing ? editable.has(s.path) && <input type="checkbox" checked={marked.has(s.path)} aria-label={s.name}
        onChange={e => {
          const next = new Set(marked)
          if (e.target.checked) next.add(s.path)
          else next.delete(s.path)
          mark(next)
        }} /> : !local && <input type="checkbox" role="switch" aria-label={s.name} checked={s.enabled} disabled={busy}
        onChange={() => void toggle(s)} />)}
    </div>
  }
  return <div className={local ? 'skill-list local-inventory' : 'skill-list'} aria-busy={busy}>
    <div className="skill-search">
      <Search aria-hidden="true" size={16} />
      <input type="search" autoFocus={!!picker} aria-label={tr('Search skills')} placeholder={tr('Search skills')}
        value={query} onChange={event => setQuery(event.target.value)} />
      <button type="button" className="icon" disabled={busy} title={tr('Refresh list')} aria-label={tr('Refresh list')}
        onClick={() => {finish(); refresh(n => n + 1); if (!picker && !local) refreshPacks()}}><RefreshCw /></button>
    </div>
    {error && <p className="warning" role="alert">{error}</p>}
    {loading && <p role="status">{tr('Loading skills…')}</p>}
    {catalog && !picker && <div className="skill-bar">
      <small role="status">{local ? tr('Local skills found ({0})', skills.length)
        : tr('{0} of {1} skills enabled', enabled.length, skills.length)}</small>
      {!editing && !!editable.size && <button type="button" className="plain" disabled={busy} onClick={() => edit(true)}>
        <Folder />{tr('Group skills')}</button>}
    </div>}
    {local && catalog?.limited && <p className="warning">{tr('Scan limit reached. Some local skills may be missing.')}</p>}
    {local && !!skills.length && !editing && <LocalSkillMatch skills={skills} labels={labels} apply={apply} />}
    {!picker && editing && <div className="skill-organize">
      <p>{tr('Select existing skills and give them a group name. The files stay where they are.')}</p>
      <div className="skill-bar">
        <input value={label} maxLength={140} aria-label={tr('Group name')} placeholder={tr('Group name')}
          onChange={e => setLabel(e.target.value)} />
        <button type="button" disabled={!editable.size} onClick={() =>
          mark(new Set([...marked, ...editable]))}>{tr('Select all')}</button>
        <button type="button" className="primary" disabled={!label.trim() || !marked.size}
          onClick={() => apply(label.trim())}>{tr('Group ({0})', marked.size)}</button>
        <button type="button" disabled={!marked.size} onClick={() => apply('')}>{tr('Reset grouping')}</button>
        <button type="button" className="plain" onClick={finish}>{tr('Cancel')}</button>
      </div>
    </div>}
    {!busy && !shown.length && !error && <p>{q ? tr('No results') : picker
      ? tr('No enabled skills. Check Settings → Skills.') : local
      ? tr('No user-installed skills found in the local folders.') : profile
      ? tr('Codex found no skills for this profile.') : tr('Open GitHub to install your first skill.')}</p>}
    <div className="skill-rows">
      {shared && shown.map(group => {
        const { pack, id, rows } = group
        return pack && <InstalledRepository key={id + ':' + q} pack={pack} matches={rows.length} searching={!!q}>
          {() => <>
            {rows.map(row => entry(row, group))}
            {working && removed && <RemovePack key={pack.revision} pack={pack} working={working} pending={busy} removed={removed} />}
          </>}
        </InstalledRepository>
      })}
      {!!packages.length && <>
        {!picker && <h4 className="skill-section">{tr('Packages')} <span>{packages.length}</span></h4>}
        {packages.map(group => <details className="skill-group" key={group.id + (q ? '-search' : '')} open={!!q || expanded.has(group.id)}
          onToggle={e => {
            if (q) return
            setOpen(group.id, e.currentTarget.open)
          }}>
          <summary>
            <ChevronRight className="skill-arrow" size={15} /><Package size={17} />
            <strong>{group.label}</strong>
            {group.repo && <small>{group.repo}</small>}
            {local && <small>{group.manual ? tr('Manual group') : group.basis === 'prefix' ? tr('By name')
              : group.basis === 'repository' ? tr('Repository') : tr('By folder')}</small>}
            <span>{!picker && group.rows.length < group.total ? group.rows.length + ' / ' + group.total : group.rows.length}</span>
          </summary>
          {(q || expanded.has(group.id)) && <>
            {local && editing && <button type="button" className="plain" onClick={() =>
              mark(new Set([...marked, ...group.rows.flatMap(row => row.native ? [row.native.path] : [])]))}>
              {tr('Select group')}</button>}
            {group.rows.map(row => entry(row, group))}
          </>}
        </details>)}
      </>}
      {local && singles.length > 4 ? <details className="skill-group" key={q ? 'matching' : 'ungrouped'}
        open={!!q || editing || expanded.has('ungrouped')}
        onToggle={e => { if (!q && !editing) setOpen('ungrouped', e.currentTarget.open) }}>
        <summary><ChevronRight className="skill-arrow" /><Folder />
          <strong>{tr('Ungrouped skills')}</strong><span>{singles.length}</span></summary>
        {(q || editing || expanded.has('ungrouped')) && singles.map(({group, row}) => entry(row, group, true))}
      </details> : !!singles.length && <>
        {!picker && <h4 className="skill-section">{tr('Standalone skills')} <span>{singles.length}</span></h4>}
        <div className="skill-singles">{singles.map(({group, row}) => entry(row, group, true))}</div>
      </>}
    </div>
    {!!catalog?.errors.length && <details className="skill-errors">
      <summary>{local ? tr('Skipped files and folders ({0})', catalog.errors.length)
        : tr('Skills that failed to load ({0})', catalog.errors.length)}</summary>
      {catalog.errors.map(issue => <code key={issue.path}>{issue.path}</code>)}
    </details>}
  </div>
}

export function SkillSettings({ profiles, initial, pending, working }: {
  profiles: Profile[], initial: string, pending: boolean, working: (busy: boolean) => void,
}) {
  const [selected, select] = useState(initial)
  const [tab, selectTab] = useState(0)
  const [message, report] = useState('')
  const [failure, warn] = useState('')
  async function repair() {
    working(true)
    report('')
    warn('')
    try {
      const count = await syncSharedSkills()
      report(count ? tr('Restored skills ({0})', count) : tr('All shared skills are available.'))
    } catch (e) { warn(describe(e)) }
    finally { working(false) }
  }
  const id = useId()
  const { packs, loading, error } = usePacks()
  const [revision, descriptionsChanged] = useReducer(n => n + 1, 0)
  const shared = useMemo(() => packs.map(withDescription), [packs, revision])
  const choices = profiles.filter(p => p.enabled && p.provider === 'codex')
  const profile = choices.find(p => p.id === selected) ?? choices[0]
  const tabs = [{ name: tr('Shared skills'), icon: BookOpen }, { name: 'GitHub', icon: Github },
    { name: tr('By account'), icon: UserRound }, { name: tr('Local skills'), icon: FolderOpen }]
  function switchTab(index: number) {
    selectTab(index)
    report('')
    warn('')
  }
  return <div className="skill-settings">
    <div className="skill-tabs" role="tablist" aria-label={tr('Skills')}>
      {tabs.map(({ name, icon: Icon }, index) => {
        const active = tab === index
        return <button type="button" key={index} id={id + '-tab-' + index} role="tab"
          aria-selected={active} aria-controls={id + '-panel-' + index} disabled={pending}
          className="plain" tabIndex={active ? 0 : -1} onClick={() => switchTab(index)}
          onKeyDown={event => {
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
            event.preventDefault()
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
            switchTab(next)
            document.getElementById(id + '-tab-' + next)?.focus()
          }}><Icon size={16} />{name}</button>
      })}
    </div>
    {error && <p className="warning" role="alert">{error}</p>}
    <div id={id + '-panel-0'} role="tabpanel" aria-labelledby={id + '-tab-0'} hidden={tab !== 0}>
      {tab === 0 && <>
        <div className="skill-profile">
          <p>{tr('These skills are available to all current and future accounts. Manage individual switches under By account.')}</p>
          {!!packs.length && <button type="button" onClick={() => void repair()} disabled={pending || loading}>
            <RefreshCw />{tr('Check and repair')}</button>}
        </div>
        {message && <small role="status">{message}</small>}
        {failure && <p className="warning" role="alert">{failure}</p>}
        <DiskImport packs={packs} pending={pending || loading || !!error} working={working} />
        <SkillList profile="" packs={shared} pending={pending || loading} working={working} removed={() => report('')} />
        {!loading && !error && !packs.length && <button className="primary" type="button" onClick={() => switchTab(1)}>
          <Github />{tr('Search GitHub')}</button>}
      </>}
    </div>
    <div id={id + '-panel-1'} role="tabpanel" aria-labelledby={id + '-tab-1'} hidden={tab !== 1}>
      <SkillBrowser descriptionsChanged={descriptionsChanged} visible={tab === 1} pending={pending || loading || !!error} working={working} packs={packs} />
    </div>
    <div id={id + '-panel-2'} role="tabpanel" aria-labelledby={id + '-tab-2'} hidden={tab !== 2}>
      {tab === 2 && (profile ? <>
        <div className="skill-profile">
          <label><span>{tr('Profile')}</span>
            <select value={profile.id} disabled={pending} onChange={e => select(e.target.value)}>
              {choices.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <p>{tr('Switches affect only this profile. Shared skills are installed for every account.')}</p>
        </div>
        <SkillList key={profile.id} profile={profile.id} packs={packs} pending={pending || loading} working={working} />
      </> : <p>{tr('Add a Codex account to see its skills.')}</p>)}
    </div>
    <div id={id + '-panel-3'} role="tabpanel" aria-labelledby={id + '-tab-3'} hidden={tab !== 3}>
      {tab === 3 && <>
        <div className="skill-local-note">
          <p>{tr('Local groups leave files and account settings unchanged. System skills are excluded.')}</p>
          <code>~/.codex/skills</code> · <code>~/.agents/skills</code>
        </div>
        <DiskImport packs={packs} pending={pending || loading || !!error} working={working} />
        <SkillList profile="" local packs={packs} pending={pending} />
      </>}
    </div>
  </div>
}

export function SkillPicker({ profile, text, insert, close }: Picker & { profile: Profile, close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector('input')?.focus()
    return () => node.close()
  }, [])
  return <dialog ref={dialog} className="skill-picker" aria-label={tr('Choose a skill')}
    onCancel={e => { e.preventDefault(); close() }}>
    <div className="skill-heading"><h2>{tr('Skills')}</h2><span>{profile.name}</span>
      <button type="button" className="icon" aria-label={tr('Close')} onClick={close}><X /></button>
    </div>
    <p>{tr('Pick a skill or start your message with $name. Remove the name to undo.')}</p>
    <SkillList key={profile.id} profile={profile.id} picker={{ text, insert }} />
  </dialog>
}
