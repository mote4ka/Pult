import { locale, tr } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe, lastSeen } from '../ipc/workspace'
import { ArrowRight, GitBranch, X } from 'lucide-react'
import type { Conversation, Profile, Project, Revision, Turn } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { COMPACT_CHARS, estimateSharedTokens, MAX_SHARED_CHARS, planContext, sharedSources, type Exchange, type SharedSource } from '../state/contextBudget'
import { Usage } from './Usage'
import { effortName, generation } from './ModelPicker'
import type { Accounts, Status } from './Usage'
import { stillLinked, type WebTransfer } from './webTransfer'

type Props = {
  memory?: WebTransfer,
  chat: Conversation, initial: string, project: Project, target: Profile, status: Status, rows: Turn[], switching: boolean,
  startFresh: boolean, close: () => void,
  initialSources?: SharedSource[], profiles: Profile[], accounts: Accounts,
  localText?: string, recover?: number, unsent?: {text:string,context:string},
  accept: (context: string, fresh: boolean, pin: boolean, stamp: string | null, revision: number, sources: SharedSource[]) => Promise<void>,
}

export const pair = (row: Exchange) => tr("You: {0}\nReply: {1}", row.text, row.answer)
const interruptedPair = (row: Exchange) => tr('Interrupted request: {0}\nPartial reply: {1}', row.text, row.answer)
export function progressText(row?: Turn) {
  const steps = row?.steps?.map(step => {
    if (typeof step === 'string') return step
    const status = step.status === 'running' ? tr('Interrupted') : step.status === 'done' ? tr('Completed') : tr('Failed')
    const counts = step.change ? ' (+' + step.change.added + ' −' + step.change.removed + ')' : ''
    return [status,step.kind,step.detail].filter(Boolean).join(' · ') + counts
  }) ?? []
  return steps.length ? tr('Recorded steps · verify changes before repeating any action') + '\n' + steps.join('\n') : ''
}
const max = MAX_SHARED_CHARS

function sessionMemory(cursor?: Turn) {
  const turns = new Set(cursor?.contextInfo?.turns)
  if (cursor) turns.add(cursor.id) // Older history may only have a cursor.
  const sent = sharedSources(cursor?.contextInfo?.shared)
  for (const id of turns) sent.delete(id)
  return { turns, sent }
}

function SessionHistory({ completed, profiles, accounts, target }: {
  completed: Turn[], profiles: Profile[], accounts: Accounts, target: string,
}) {
  const summaries = useMemo(() => profiles.flatMap(profile => {
    const status = accounts[profile.id]
    if (!status?.ready || !status.identity) return []
    const seen = lastSeen(completed, profile.id, status.identity)
    const { turns, sent } = sessionMemory(completed.find(t => t.id === seen))
    const excerpts = [...sent.values()].filter(Boolean).length
    return [{ profile, own: turns.size, full: sent.size - excerpts, excerpts,
      missing: completed.length - turns.size - sent.size }]
  }), [completed, profiles, accounts])
  if (!summaries.length) return null
  return <details className="session-history">
    <summary>{tr('Session history by account')}</summary>
    {summaries.map(({ profile, own, full, excerpts, missing }) =>
      <div key={profile.id} className="session-counts" data-target={profile.id === target}>
        <strong className="truncate" title={profile.name}>{profile.name}</strong>
        <span>{tr('In the session · {0}', own)}</span>
        <span>{tr('Full · {0}', full)}</span>
        <span>{tr('Excerpts · {0}', excerpts)}</span>
        <span>{tr('Missing · {0}', missing)}</span>
      </div>)}
    <small>{tr('Pult tracks completed exchanges and confirmed transfers. Codex may have compacted the session.')}</small>
  </details>
}

export function Handoff({ chat, profiles, accounts, initial, initialSources, localText, recover, unsent, project, target, status, rows, switching, startFresh, close, accept, memory }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const { busy: saving, error, data, clearError } = useWorkspace()
  const [revision] = useState(data!.revision)
  const [recipient] = useState({ identity: status.identity, version: status.version })
  const selection = generation(chat, status.models)
  const drift = !status.ready || status.identity !== recipient.identity || status.version !== recipient.version ||
    !!memory && (memory.project!==project.id || memory.profile!==target.id || memory.identity!==status.identity ||
      memory.version!==status.version || status.stale || status.inspectionFailed || status.missingCli ||
      !!status.login || !stillLinked(data?.draftScope,memory))
  const [confirming, setConfirming] = useState(false)
  const [git, setGit] = useState<Revision>()
  const [problem, setProblem] = useState('')
  const [verify, retry] = useState(0)
  const [includeGit, setGitIncluded] = useState(false)
  const interrupted = recover === undefined ? undefined : rows.find(t => t.id === recover && t.state !== 'done')
  const log = useMemo(() => progressText(interrupted),[interrupted])
  const [includeDraft, setDraft] = useState(false)
  const [includePending, setPending] = useState(false)
  const [includeLog, setLog] = useState(false)
  const [includeOriginal, setOriginal] = useState(false)
  const [includeTask, setTask] = useState(false)
  const allowed = !project.blocked.includes(target.id)
  const busy = saving || confirming
  const seen = lastSeen(rows, target.id, status.identity)
  const task = [[tr("Goal"), chat.task.goal], [tr("Decisions and constraints"), chat.task.decisions], [tr("Next step"), chat.task.next]]
    .filter(([, value]) => value?.trim()).map(([label, value]) => label + '\n' + value).join('\n\n')
  const gitText = git && tr("Git · {0} · {1} · Changed files {2}", git.branch, git.head, git.changes)
  useEffect(() => {
    if (!project.folder || !allowed) return
    let cancelled = false
    setGit(undefined)
    setProblem('')
    void invoke<Revision>('repository_status', { project: project.id })
      .then(result => { if (!cancelled) setGit(result) })
      .catch(e => { if (!cancelled) setProblem(describe(e)) })
    return () => { cancelled = true }
  }, [project.id, project.folder, allowed, verify])
  async function confirm(text: string) {
    setConfirming(true)
    // Custom edits cannot be attributed to whole messages with certainty.
    const sources = !text || memory ? [] : edited === null ? plan.sources.filter(source => completedIds.has(source.id))
      : edited === initial ? initialSources ?? [] : []
    try { await accept(text, fresh, pin, git?.stamp ?? null, revision, sources) }
    finally { setConfirming(false) }
  }
  const completed = useMemo(() => rows.filter(t => t.state === 'done'), [rows])
  const completedIds = useMemo(() => new Set(completed.map(t => t.id)), [completed])
  // An interrupted turn may have already performed actions. Its text is
  // always opt-in, including when starting a new session.
  const shareable = useMemo(() => rows.filter(t => t.state === 'done' ||
    (t.state === 'failed' || t.state === 'stopped') && (t.text.trim() || t.answer.trim())), [rows])
  function recent(fresh: boolean) {
    // An intentionally skipped old message stays opt-in, even on a later transfer.
    return new Set(completed.filter(t => fresh || t.id > seen).map(t => t.id))
  }
  // Only the recovery shortcut preselects an incomplete turn.
  const [fresh, setFresh] = useState(recover !== undefined || startFresh)
  const [selected, select] = useState(() => recover === undefined ? recent(startFresh) : new Set([recover]))
  const [note, setNote] = useState(false)
  const [includeLocal, setLocal] = useState(!!localText)
  const [pin, setPin] = useState(false)
  const [edited, edit] = useState<string | null>(initial || null)
  const [shorten, setShorten] = useState(false)
  const cursor = useMemo(() => completed.find(t => t.id === seen), [completed, seen])
  const { turns, sent } = useMemo(() => sessionMemory(cursor), [cursor])
  const usage = !fresh && cursor?.contextInfo?.window

  function selectAll() {
    // Notes, Git details and interrupted requests have no source IDs. Compare
    // whole blocks only against attachments accepted in the recipient's session.
    const previous = fresh ? [] : completed.filter(t => turns.has(t.id) && t.context)
      .map(t => '\n\n' + t.context + '\n\n')
    const missing = (block?: string) => !!block && !previous.some(text => text.includes('\n\n' + block + '\n\n'))
    setNote(missing(project.note))
    setTask(missing(task))
    setGitIncluded(missing(gitText))
    setLocal(missing(localText))
    select(new Set(shareable.filter(t => {
      if (fresh) return true
      if (turns.has(t.id) || sent.has(t.id)) return false
      return t.state === 'done' || missing(interruptedPair(t))
    }).map(t => t.id)))
    edit(null)
  }

  const prefix = [includeDraft ? unsent?.text : '', includePending ? unsent?.context : '', includeOriginal ? interrupted?.context : '', includeLog ? log : '', note ? project.note : '', includeTask ? task : '', includeGit ? gitText : '', includeLocal ? localText : ''].filter(Boolean).join('\n\n')
  const plan = useMemo(() => planContext(shareable.filter(t => selected.has(t.id)), row =>
    completedIds.has(row.id) ? pair(row) : interruptedPair(row),
    COMPACT_CHARS - prefix.length - (prefix ? 2 : 0), shorten), [shareable, completedIds, selected, prefix, shorten])
  const preview = !allowed ? '' : memory?.text ?? edited ?? [prefix, plan.text].filter(Boolean).join('\n\n')
  const over = preview.length > max
  const tokens = useMemo(() => over ? 0 : estimateSharedTokens(preview), [preview, over])
  useEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={box} className="handoff" aria-labelledby="handoff-title"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="truncate" id="handoff-title">{switching ? tr("Switch to ") : tr("Context for ")}{target.name}</h2>
      <button className="icon" aria-label={tr("Close")} onClick={close} disabled={busy}><X /></button>
    </div>
    <Usage compact status={status} />
    {recover !== undefined && <p className="warning">{tr('Check any file changes first. Review the text below, then write your next message. Nothing is sent automatically.')}</p>}
    {switching && !drift && (selection.allowed && selection.model
      ? <small>{tr('Model after switching')} · {selection.model.label}{selection.effort && ' · ' + effortName(selection.effort)}</small>
      : <p className="warning">{tr('Choose another model or reasoning effort after switching.')}</p>)}
    {drift && <p className="warning" role="alert">{tr("The recipient changed or is unavailable. Close this window and check the account.")}</p>}
    <fieldset disabled={busy || drift}>
      {seen > 0 ? <label className="check"><input type="checkbox" checked={fresh}
        onChange={e => { setFresh(e.target.checked); if (recover === undefined) { select(recent(e.target.checked)); edit(null) } }} />
        {tr("Start a new session")}</label> : <p>{tr("A new session will start.")}</p>}
      {seen > 0 && !fresh && <small>{tr("Resume from this account's last reply.")}</small>}
      {switching && project.pinned !== target.id && <label className="check">
        <input type="checkbox" checked={pin} onChange={e => setPin(e.target.checked)} />{tr("Pin to project")}
      </label>}
      {!allowed ? <p>{tr("Context sharing for this profile is disabled under Access. You can continue without an attachment.")}</p> : <>
      {!memory && completed.length > 0 && <SessionHistory completed={completed} profiles={profiles} accounts={accounts} target={target.id} />}
      {project.folder && <div className="git-state">
        <GitBranch />
        {git ? <span className="truncate" title={git.head}>{git.branch} · {git.head.slice(0, 8)} {tr("· Changes")} {git.changes}</span>
          : <span className={problem ? 'warning' : ''}>{problem || tr("Checking working tree…")}</span>}
        {(problem || git) && <button className="plain ml-auto" onClick={() => { setGitIncluded(false); retry(v => v + 1); clearError() }}>{tr("Check")}</button>}
      </div>}
      {memory ? <p>{tr('Shared memory')} · Web {memory.slot} → {target.name} · {selection.model?.label}</p> : <>
      {!!interrupted?.attachments?.length && <p className="warning">{tr('Files from the interrupted request must be attached again.')}</p>}
      {(unsent?.text || unsent?.context || log || interrupted?.context || localText || project.note || task || git || shareable.length > 0) && <>
        <div className="flex flex-wrap items-center">
          <strong className="mr-auto">{tr("What to share")}</strong>
          <button className="plain" onClick={selectAll} title={tr('Skip items already in this session')}>{tr('Select everything')}</button>
          <button className="plain" onClick={() => { select(new Set()); setDraft(false); setPending(false); setLog(false); setOriginal(false); setNote(false); setLocal(false); setTask(false); setGitIncluded(false); edit(null) }}>{tr("Clear selection")}</button>
        </div>
        <div className="checklist">
          {unsent?.text && <label className="check">
            <input type="checkbox" checked={includeDraft} onChange={e => { setDraft(e.target.checked); edit(null) }} />
            {tr('Include draft text')}
          </label>}
          {unsent?.context && <label className="check">
            <input type="checkbox" checked={includePending} onChange={e => { setPending(e.target.checked); edit(null) }} />
            {tr('Include context from the unsent request')}
          </label>}
          {log && <label className="check">
            <input type="checkbox" checked={includeLog} onChange={e => { setLog(e.target.checked); edit(null) }} />
            {tr('Include saved steps and file names')}
          </label>}
          {interrupted?.context && <label className="check">
            <input type="checkbox" checked={includeOriginal} onChange={e => { setOriginal(e.target.checked); edit(null) }} />
            {tr('Include previously shared context')}
          </label>}
          {localText && <label className="check">
            <input type="checkbox" checked={includeLocal} onChange={e => { setLocal(e.target.checked); edit(null) }} />{tr('Loaded Codex messages')}
          </label>}
          {project.note && <label className="check">
            <input type="checkbox" checked={note} onChange={e => { setNote(e.target.checked); edit(null) }} />{tr("Project note")}
          </label>}
          {task && <label className="check"><input type="checkbox" checked={includeTask}
            onChange={e => { setTask(e.target.checked); edit(null) }} />{tr("Task card")}</label>}
          {git && <label className="check"><input type="checkbox" checked={includeGit}
            onChange={e => { setGitIncluded(e.target.checked); edit(null) }} />{tr("Branch, commit and number of changes")}</label>}
          {shareable.slice().reverse().map(t => <label key={t.id} className="check">
            <input type="checkbox" checked={selected.has(t.id)} onChange={e => {
              const next = new Set(selected)
              if (e.target.checked) next.add(t.id)
              else next.delete(t.id)
              select(next)
              edit(null)
            }} />
            <span className="truncate" title={t.text || t.answer}>{t.text || t.answer}</span>
            {t.state !== 'done' ? <small>{selected.has(t.id) ? tr('Incomplete reply') : tr('Incomplete · select to share')}</small> :
              fresh || t.id > seen ? <small>{tr("New")}</small> :
              turns.has(t.id) ? <small>{tr('In this session')}</small> :
              sent.has(t.id) && <small>{sent.get(t.id) ? tr('Shared excerpt') : tr('Shared in full')}</small>}
          </label>)}
        </div>
      </>}
      {edited === null && selected.size > 0 && <>
        {(shorten || (preview.length > COMPACT_CHARS && prefix.length < COMPACT_CHARS)) &&
          <label className="check"><input type="checkbox" checked={shorten} onChange={e => setShorten(e.target.checked)} />
            {tr('Shorten locally to 24,000 characters')}</label>}
        <small className="block" role="status">{plan.shortened || plan.omitted
          ? tr('Shortened {0} · omitted {1}. Review the excerpts before sending.', plan.shortened, plan.omitted)
          : tr('Full text · {0} of {1} exchanges', plan.sources.length, shareable.length)}</small>
      </>}
      </>}
      <textarea aria-label={tr("Context preview")} rows={memory ? 7 : 4} value={preview} readOnly={!!memory}
        placeholder={tr("Add context or leave this blank")} onChange={e => edit(e.target.value)} />
      <small>{preview.length.toLocaleString(locale)} / {max.toLocaleString(locale)} {tokens > 0 && tr('· ≈ {0} input tokens', tokens.toLocaleString(locale))} {tr("· Text will only be sent with your next message.")}</small>
      {over ? <small role="alert" className="warning block">{tr('Over the limit by {0} characters. Shorten the text or select fewer messages.', (preview.length - max).toLocaleString(locale))}</small> :
        usage && tokens > 0 && usage[0] + tokens > usage[1] && <small className="warning block">{tr('This text may exceed the remaining context window.')}</small>}
      {!memory && edited !== null && !!(localText || project.note || task || git || shareable.length) && <small className="block">{tr("Changing the selected messages will replace your edits.")}</small>}
      </>}
    </fieldset>
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="actions flex justify-end items-center gap-2 flex-wrap">
      {switching && preview && <button className="plain" disabled={busy || drift}
        onClick={() => void confirm('')}>{tr("No context")}</button>}
      <button className="primary" disabled={busy || drift || over || (!!preview && !!project.folder && !git) ||
        (!!memory && (!selection.allowed || !allowed))}
        onClick={() => void confirm(preview)}>
        {busy ? tr("Checking…") : switching ? (preview ? tr("Switch with context") : tr("Switch")) : tr("Apply")}<ArrowRight />
      </button>
    </div>
  </dialog>
}
