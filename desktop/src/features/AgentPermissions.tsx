import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Check, LockKeyhole, ShieldAlert, ShieldCheck, Shield } from 'lucide-react'
import { workingFolders } from '../ipc/workspace'
import { tr } from '../i18n'
import { describe, type Snapshot } from '../ipc/workspace'
import { publish, useWorkspace } from '../state/workspace'
import { useAgents } from '../state/agents'
import { useStreams } from '../state/streams'
import {
  automatic, choices, effective, modes, permissionLabels, presets, presetOf, rights, same,
  type AgentPermissions, type Level, type Prompt, type Rules,
} from '../state/agentPermissions'
import './agent-permissions.css'

const descriptions = {
  restricted: 'Read files only',
  normal: 'Confirm commands',
  full: 'Run automatically',
} as const
const icons = { restricted: LockKeyhole, normal: ShieldCheck, full: ShieldAlert }
const sections = { read: 'Files and folders', terminal: 'Development', gitRead: 'Git and GitHub', network: 'Connections' } as const

export function AccessBadge({ policy, project, open }: { policy: AgentPermissions, project: string, open: () => void }) {
  const rules = effective(policy, project)
  const preset = presetOf(policy, rules)
  const Icon = preset ? icons[preset] : Shield
  const label = preset ? tr(presets[preset]) : tr('Custom permissions')
  const title = tr('Agent permissions') + ' · ' + label
  return <button type="button" className={'icon permission-access' + (automatic(rules) ? ' elevated' : '')}
    title={title} aria-label={title} onClick={open}><Icon size={15} aria-hidden="true" /></button>
}

export function PermissionsPanel({ dirty, pending, working }: {
  dirty: (value: boolean) => void, pending: boolean, working: (value: boolean) => void,
}) {
  const { data, projectId, busy } = useWorkspace()
  const localJob = useStreams(s => Object.keys(s.jobs).some(id => !id.startsWith('local:') && s.jobs[id]))
  const backgroundJob = useAgents(s => s.tasks.length > 0)
  const [scope, setScope] = useState(() => data?.projects.some(p => p.id === projectId && p.files) ? projectId : '')
  const [draft, setDraft] = useState<{ rules: Rules | null, revision: number }>()
  const [filter, setFilter] = useState<Level | 'all'>('all')
  const [error, fail] = useState('')
  const [saved, markSaved] = useState<boolean>(false)
  const policy = data?.permissions
  if (!policy || !data) return <p role="alert">{tr('Reload Pult to read agent permissions.')}</p>
  const own = scope ? policy.projects[scope] : policy.defaults
  const proposed = draft ? draft.rules : own
  const rules = proposed ?? policy.defaults
  const preset = presetOf(policy, rules)
  const project = data.projects.find(p => p.id === scope)
  const locked = pending || busy
  const revision = data.revision
  const previous = own ?? policy.defaults
  const changed = rights.filter(key => rules[key] !== previous[key])
  const visible = rights.filter(key => filter === 'all' || rules[key] === filter)

  function clear() {
    setDraft(undefined)
    fail('')
    markSaved(false)
    dirty(false)
  }
  function change(next: Rules | null) {
    if (next && own ? same(next, own) : !next && !own) {
      clear()
      return
    }
    fail('')
    markSaved(false)
    setDraft({ rules: next, revision: draft?.revision ?? revision })
    dirty(true)
  }
  async function save() {
    if (!draft || locked) return
    working(true)
    fail('')
    try {
      const next = await invoke<Snapshot>('save_permissions', {
        revision: draft.revision, project: scope || null, rules: draft.rules,
      })
      publish(next)
      clear()
      markSaved(true)
    } catch (e) {
      fail(describe(e))
    } finally { working(false) }
  }
  return <div className="agent-policy">
    <label className="policy-scope">
      <span>{tr('Applies to')}</span>
      <select value={scope} disabled={pending || !!draft} onChange={event => {
        clear()
        setFilter('all')
        setScope(event.currentTarget.value)
      }}>
        <option value="">{tr('All projects by default')}</option>
        {data.projects.filter(p => p.files).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
    {project && workingFolders(project).map((path, i) =>
      <div key={path} className="policy-location" title={path}>{i + 1} · {path}</div>)}
    <p>{scope ? proposed ? tr('This project has its own rules.') : tr('Using the default rules. Edit any setting to override them.')
      : tr('Defaults apply to current and future linked folders unless the project has its own rules.')}</p>
    <div className="policy-choices" role="group" aria-label={tr('Permission presets')}>
      {choices.map(key => {
        const Icon = icons[key]
        return <button type="button" className={'policy-choice ' + key} key={key} aria-pressed={preset === key}
          disabled={locked} onClick={() => change(policy.presets[key])}>
          <Icon size={18} />
          <strong>{tr(presets[key])}</strong>
          <small>{tr(descriptions[key])}</small>
        </button>
      })}
    </div>
    <div className="policy-reset">
      <span>{preset ? tr(presets[preset]) : tr('Custom permissions')}</span>
      <button className="plain" disabled={locked || (scope ? !proposed : preset === 'normal')}
        onClick={() => change(scope ? null : policy.presets.normal)}>
        {scope ? tr('Use default rules') : tr('Reset permissions')}
      </button>
    </div>
    {preset === 'full' && <p className="policy-warning">{tr('Full access includes local paths outside the project. Only use it with trusted projects and accounts.')}</p>}
    {automatic(rules) && <p role="alert" className="policy-warning"><ShieldAlert size={18} />
      {tr('Automatic programs run with your system privileges. They can change other files, access the network and publish data without asking.')}</p>}
    <small>{tr('Rules control tool calls. Programs you allow can perform other actions outside these rules. Use trusted folders only.')}</small>
    <div role="group" aria-label={tr('Filter permissions')} className="policy-filters">
      {(['all', 'allow', 'ask', 'deny'] as const).map(mode => <button key={mode} type="button" className="plain"
        aria-pressed={filter === mode} onClick={() => setFilter(mode)}>
        {mode === 'all' ? tr('All permissions') : tr(modes[mode])}{' '}
        <span>{mode === 'all' ? rights.length : rights.filter(key => rules[key] === mode).length}</span>
      </button>)}
    </div>
    {visible.map(key => <div key={key}>
      {filter === 'all' && key in sections && <h4>{tr(sections[key as keyof typeof sections])}</h4>}
      <label className="policy-row">
        <span>{tr(permissionLabels[key])}</span>
        <select data-mode={rules[key]} disabled={locked} value={rules[key]}
          onChange={e => change({ ...rules, [key]: e.currentTarget.value as Level })}>
          {(Object.keys(modes) as Level[]).map(mode => <option key={mode} value={mode}>{tr(modes[mode])}</option>)}
        </select>
      </label>
    </div>)}
    <p>{tr('For operations requiring several permissions, the most restrictive rule applies. Local Codex chats stay separate.')}</p>
    {(localJob || backgroundJob) && <p className="warning">{tr('Changes apply to subsequent tool calls. New tools become available on the next request. Running programs continue.')}</p>}
    {saved && <p role="status" className="policy-saved"><Check size={16} />{tr('Permissions saved')}</p>}
    {draft && <div className="policy-actions">
      {changed.length > 0 && <details className="policy-changes">
        <summary>{tr('Changes to save · {0}', changed.length)}</summary>
        {changed.map(key => <div key={key}>
          <span>{tr(permissionLabels[key])}</span>
          <span>{tr(modes[previous[key]])} → {tr(modes[rules[key]])}</span>
        </div>)}
      </details>}
      {error && <span className="warning" role="alert">{error}</span>}
      <small>{tr('Saving starts fresh Codex sessions in affected projects. Chat history stays here.')}</small>
      <button type="button" className="plain" disabled={pending} onClick={clear}>{tr('Cancel')}</button>
      <button type="button" className="primary" disabled={locked} onClick={save}>{tr('Save')}</button>
    </div>}
  </div>
}

export function PermissionCard({ prompt, operation, project, profile, local }: {
  local?: boolean,
  prompt: Prompt, operation: string, project: string, profile: string,
}) {
  const [working, setWorking] = useState(false)
  const [error, fail] = useState('')
  const jobs = useStreams(s => s.jobs)
  const tasks = useAgents(s => s.tasks)
  const chats = useWorkspace(s => s.data?.chats)
  function taskName(id: string) {
    const chat = tasks.find(t => t.operation === id)?.chat ?? Object.keys(jobs).find(k => jobs[k]?.operation === id)
    return [chats?.find(c => c.id === chat)?.title, id.slice(0, 8)].filter(Boolean).join(' · ')
  }
  async function answer(decision: 'once' | 'always' | 'deny') {
    if (working) return
    fail('')
    setWorking(true)
    try {
      await invoke('answer_permission', { operation, id: prompt.id, decision })
    } catch (e) {
      fail(describe(e))
      setWorking(false)
    }
  }
  return <section className="permission-card" aria-label={tr('Permission requested')}>
    <header><Shield size={18} /><strong>{prompt.onceOnly ? tr('Approve local model consultation') : prompt.conflict ? tr('File in use by another task') : tr(permissionLabels[prompt.right])}</strong></header>
    <small>{project} · {profile} · {tr('Expires in 3 minutes')}</small>
    <pre dir="ltr" tabIndex={0}>{prompt.detail}</pre>
    {prompt.host && <p className="warning">{local ? tr('This program can access files outside the project and the network. Output stays in Pult.') : tr('This program can access files outside the project and the network. Its output goes to Codex.')}</p>}
    {prompt.conflict ? <p className="warning">{tr('Writing now: {0}', taskName(prompt.conflict))}<br />
      {tr('Waiting: {0}', taskName(operation))}<br />{tr('Wait up to a minute. Changed files must be read again.')}</p>
      : prompt.onceOnly ? <small>{tr('Only the text shown above is sent to local Ollama. This approval cannot be reused.')}</small> : <small>{tr('Always allow saves this category for all profiles in this project.')}</small>}
    {prompt.once.length > 0 && <div className="permission-extra">
      {tr('Additional permissions for this run only')} · {prompt.once.map(key => tr(permissionLabels[key])).join(' · ')}
    </div>}
    {error && <p className="warning" role="alert">{error}</p>}
    <div className="permission-buttons">
      <button disabled={working} onClick={() => answer('deny')}>{tr('Decline')}</button>
      {!prompt.conflict && !prompt.onceOnly && <button className="plain" disabled={working} onClick={() => answer('always')}>{tr('Always allow')}</button>}
      <button className="primary" disabled={working} onClick={() => answer('once')}>{prompt.conflict ? tr('Wait for file') : tr('Allow once')}</button>
    </div>
  </section>
}
