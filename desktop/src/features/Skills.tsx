import { recent } from './skillCache'
import { useEffect, useId, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { BookOpen, Check, ChevronRight, Folder, Github, Package, Plus, RefreshCw, Search, UserRound, X } from 'lucide-react'
import { describe, type Profile } from '../ipc/workspace'
import { tr } from '../i18n'
import { refreshPacks, RemovePack, SkillBrowser, syncSharedSkills, usePacks } from './SkillLibrary'
import { groups, isBuiltIn, isPackage, readLabels, type Group, type Pack, type Row, type Skill } from './skillGroups'
import './skills.css'

type Catalog = { skills: Skill[], errors: { path: string }[] }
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

// A new component is mounted for each profile. Late replies cannot replace
// the list in another profile or insert items in another chat's draft.
function SkillList({ profile, pending, working, picker, packs = [], removed }: {
  profile: string, pending?: boolean, working?: (busy: boolean) => void, picker?: Picker,
  packs?: Pack[], removed?: () => void,
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(!!profile)
  const [query, setQuery] = useState('')
  const [labels, setLabels] = useState(() => readLabels(profile))
  const [editing, edit] = useState(false)
  const [marked, mark] = useState(new Set<string>())
  const [label, setLabel] = useState('')
  function finish() {
    mark(new Set())
    edit(false)
    setLabel('')
  }
  function apply(name: string) {
    const next = new Map(labels)
    for (const path of marked) {
      if (name) next.set(path, name)
      else next.delete(path)
    }
    try {
      localStorage.setItem('pult.skillGroups.' + profile, JSON.stringify([...next]))
      setLabels(next)
      finish()
    } catch { setError(tr('Could not save skill groups.')) }
  }
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!profile) return
    let current = true
    setLoading(true)
    setError('')
    void load(profile, undefined, revision > 0).then(data => {
      if (current) setCatalog(data)
    }, e => {
      if (current) setError(describe(e))
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [profile, revision])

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
  const skills = catalog?.skills ?? []
  const enabled = skills.filter(s => s.enabled)
  const counts = new Map<string, number>()
  for (const s of enabled) counts.set(s.name, (counts.get(s.name) ?? 0) + 1)
  const q = query.trim().toLowerCase()
  const shown = groups(skills, labels, q, !!picker, scopeLabel, packs)
  const packages = shown.filter(isPackage)
  const singles = shown.filter(g => !isPackage(g)).flatMap(group => group.rows.map(row => ({ group, row })))
    .sort((a, b) => a.row.name.localeCompare(b.row.name))
  const editable = new Set(shown.filter(g => !g.repo).flatMap(g =>
    g.rows.flatMap(({native}) => native && !isBuiltIn(native) ? [native.path] : [])))
  const selected = selectedNames(picker?.text ?? '')
  const busy = loading || !!pending
  function removal(group: Group) {
    return group.pack && working && removed && !editing && <RemovePack key={group.pack.revision} pack={group.pack}
      working={working} pending={busy} removed={removed} />
  }

  const [expanded, expand] = useState(new Set<string>())
  function entry(row: Row, group: Group, single = false) {
    const s = row.native
    const key = s?.path ?? group.id + '/' + row.name
    const heading = <span className="skill-title">
      <strong>{'$' + row.name}</strong>
      {group.repo ? <small>{single ? group.repo : tr('Shared skill')}</small> : s && <small>{scopeLabel(s.scope)}</small>}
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
        <p>{row.description}</p>
        {s?.enabled && (counts.get(s.name) ?? 0) > 1 && <small className="warning">{tr('Several skills share this name. Keep one enabled in Settings.')}</small>}
        {!s && catalog && !loading && <small className="warning">{tr('This profile has not detected the shared skill. Refresh the list.')}</small>}
        {(s || group.pack) && <details>
          <summary>{tr('Skill file')}</summary>
          {s && <code>{s.path}</code>}
          {group.pack && <code>{group.pack.repo} · {row.commit ?? group.pack.revision}</code>}
          {single && removal(group)}
        </details>}
      </div>
      {s && (editing ? editable.has(s.path) && <input type="checkbox" checked={marked.has(s.path)} aria-label={s.name}
        onChange={e => {
          const next = new Set(marked)
          if (e.target.checked) next.add(s.path)
          else next.delete(s.path)
          mark(next)
        }} /> : <input type="checkbox" role="switch" aria-label={s.name} checked={s.enabled} disabled={busy}
        onChange={() => void toggle(s)} />)}
    </div>
  }
  return <div className="skill-list" aria-busy={busy}>
    <div className="skill-search">
      <Search aria-hidden="true" size={16} />
      <input type="search" autoFocus={!!picker} aria-label={tr('Search skills')} placeholder={tr('Search skills')}
        value={query} onChange={event => setQuery(event.target.value)} />
      <button type="button" className="icon" disabled={busy} title={tr('Refresh list')} aria-label={tr('Refresh list')}
        onClick={() => {finish(); refresh(n => n + 1); if (!picker) refreshPacks()}}><RefreshCw /></button>
    </div>
    {error && <p className="warning" role="alert">{error}</p>}
    {loading && <p role="status">{tr('Loading skills…')}</p>}
    {catalog && !picker && <div className="skill-bar">
      <small role="status">{tr('{0} of {1} skills enabled', enabled.length, skills.length)}</small>
      {!editing && !!editable.size && <button type="button" className="plain" disabled={busy} onClick={() => edit(true)}>
        <Folder />{tr('Group skills')}</button>}
    </div>}
    {!picker && editing && <div className="skill-organize">
      <p>{tr('Select existing skills and give them a group name. The files stay where they are.')}</p>
      <div className="skill-bar">
        <input value={label} maxLength={80} aria-label={tr('Group name')} placeholder={tr('Group name')}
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
      ? tr('No enabled skills. Check Settings → Skills.') : profile
      ? tr('Codex found no skills for this profile.') : tr('Open GitHub to install your first skill.')}</p>}
    <div className="skill-rows">
      {!!packages.length && <>
        {!picker && <h4 className="skill-section">{tr('Packages')} <span>{packages.length}</span></h4>}
        {packages.map(group => <details className="skill-group" key={group.id + (q ? '-search' : '')} open={!!q || expanded.has(group.id)}
          onToggle={e => {
            if (q) return
            const open = e.currentTarget.open
            expand(prev => {
              if (prev.has(group.id) === open) return prev
              const next = new Set(prev)
              if (open) next.add(group.id)
              else next.delete(group.id)
              return next
            })
          }}>
          <summary>
            <ChevronRight className="skill-arrow" size={15} /><Package size={17} />
            <strong>{group.label}</strong>
            {group.repo && <small>{group.repo}</small>}
            <span>{!picker && group.rows.length < group.total ? group.rows.length + ' / ' + group.total : group.rows.length}</span>
          </summary>
          {(q || expanded.has(group.id)) && <>
            {group.rows.map(row => entry(row, group))}
            {removal(group)}
          </>}
        </details>)}
      </>}
      {!!singles.length && <>
        {!picker && <h4 className="skill-section">{tr('Standalone skills')} <span>{singles.length}</span></h4>}
        <div className="skill-singles">{singles.map(({group, row}) => entry(row, group, true))}</div>
      </>}
    </div>
    {!!catalog?.errors.length && <details className="skill-errors">
      <summary>{tr('Skills that failed to load ({0})', catalog.errors.length)}</summary>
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
  const choices = profiles.filter(p => p.enabled && p.provider === 'codex')
  const profile = choices.find(p => p.id === selected) ?? choices[0]
  const tabs = [{ name: tr('Shared skills'), icon: BookOpen }, { name: 'GitHub', icon: Github },
    { name: tr('By account'), icon: UserRound }]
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
        <SkillList profile="" packs={packs} pending={pending || loading} working={working} removed={() => report('')} />
        {!loading && !error && !packs.length && <button className="primary" type="button" onClick={() => switchTab(1)}>
          <Github />{tr('Search GitHub')}</button>}
      </>}
    </div>
    <div id={id + '-panel-1'} role="tabpanel" aria-labelledby={id + '-tab-1'} hidden={tab !== 1}>
      <SkillBrowser visible={tab === 1} pending={pending || loading || !!error} working={working} packs={packs} />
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
