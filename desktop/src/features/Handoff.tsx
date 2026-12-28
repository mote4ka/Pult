import { locale, statusText, tr } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe, lastDelivered, lastSeen } from '../ipc/workspace'
import { ArrowRight, GitBranch, X } from 'lucide-react'
import type { Conversation, Profile, Project, Revision, Turn } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { COMPACT_CHARS, estimateSharedTokens, MAX_SHARED_CHARS, planContext, sharedSources, type Exchange, type SharedSource } from '../state/contextBudget'
import { Usage } from './Usage'
import { effortName, generation } from './ModelPicker'
import type { Accounts, Status } from './Usage'
import { stillLinked, type WebTransfer } from './webTransfer'

export type HandoffSelection = { sources: SharedSource[], includeLog: boolean, shorten: boolean }

type Props = {
  memory?: WebTransfer,
  chat: Conversation, initial: string, project: Project, target: Profile, status: Status, rows: Turn[], switching: boolean,
  startFresh: boolean, close: () => void,
  initialSelection?: HandoffSelection, profiles: Profile[], accounts: Accounts,
  localText?: string, recover?: number, unsentContext?: string,
  accept: (context: string, fresh: boolean, pin: boolean, stamp: string | null, revision: number, selection: HandoffSelection) => Promise<void>,
}

export const pair = (row: Exchange) => tr("You: {0}\nReply: {1}", row.text, row.answer)
const interruptedPair = (row: Exchange) => tr('Interrupted request: {0}\nPartial reply: {1}', row.text, row.answer)
export function progressText(row?: Turn) {
  const steps = row?.steps?.map(step => {
    if (typeof step === 'string') return step
    const status = step.status === 'running' ? tr('Interrupted') : step.status === 'done' ? tr('Completed') : tr('Failed')
    const counts = step.change ? ' (+' + step.change.added + ' −' + step.change.removed + ')' : ''
    const exit = step.exitCode != null ? tr('Exit code {0}', step.exitCode) : ''
    return [status, step.kind, step.detail + counts, exit].filter(Boolean).join(' · ')
  }) ?? []
  return steps.length ? tr('Recorded steps · verify changes before repeating any action') + '\n' + steps.join('\n') : ''
}
export function hasInterruptedText(row: Turn, steps = true) {
  return row.state !== 'done' && !!(row.text.trim() || row.answer.trim() || row.error?.trim() || (steps && row.steps?.length))
}

function withProgress(row: Turn, steps: boolean): Exchange {
  if (row.state === 'done') return row
  const reason = row.error?.trim() ? tr('Reason · {0}', statusText(row.error)) : ''
  const details = [reason, steps && progressText(row)].filter(Boolean).join('\n\n')
  const answer = details ? row.answer + '\n\n' + details : row.answer
  return { id: row.id, text: row.text, answer }
}

const max = MAX_SHARED_CHARS

function sessionMemory(cursor?: Turn) {
  const turns = new Set(cursor?.contextInfo?.turns)
  if (cursor) turns.add(cursor.id) // Older history may only have a cursor.
  const sent = sharedSources(cursor?.contextInfo?.shared)
  for (const id of turns) sent.delete(id)
  return { turns, sent }
}

function SessionHistory({ rows, profiles, accounts, target }: {
  rows: Turn[], profiles: Profile[], accounts: Accounts, target: string,
}) {
  const summaries = useMemo(() => profiles.flatMap(profile => {
    const status = accounts[profile.id]
    if (!status?.ready || !status.identity) return []
    const seen = lastSeen(rows, profile.id, status.identity)
    const { turns, sent } = sessionMemory(rows.find(t => t.id === seen))
    const counts = { profile, own: 0, full: 0, excerpts: 0, missing: 0 }
    for (const { id } of rows) {
      if (turns.has(id)) counts.own++
      else if (!sent.has(id)) counts.missing++
      else if (sent.get(id)) counts.excerpts++
      else counts.full++
    }
    return [counts]
  }), [rows, profiles, accounts])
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

export function Handoff({ chat, profiles, accounts, initial, initialSelection, localText, recover, unsentContext, project, target, status, rows, switching, startFresh, close, accept, memory }: Props) {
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
  const candidate = recover === undefined ? rows.at(-1) : rows.find(t => t.id === recover)
  const interrupted = candidate?.state !== 'done' ? candidate : undefined
  const [includePending, setPending] = useState(false)
  const [includeLog, setLog] = useState(initialSelection?.includeLog ?? true)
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
    const sources = !text || memory ? [] : edited === null ? plan.sources
      : edited === initial ? initialSelection?.sources ?? [] : []
    try { await accept(text, fresh, pin, git?.stamp ?? null, revision, { sources, includeLog, shorten }) }
    finally { setConfirming(false) }
  }
  const shareable = useMemo(() => rows.filter(t => t.state === 'done' || hasInterruptedText(t)), [rows])
  const completedIds = useMemo(() => new Set(rows.filter(t => t.state === 'done').map(t => t.id)), [rows])
  const cursor = useMemo(() => rows.find(t => t.id === seen), [rows, seen])
  const { turns, sent } = useMemo(() => sessionMemory(cursor), [cursor])
  const delivered = lastDelivered(rows, target.id, status.identity)
  const earlier = useMemo(() => {
    const receipts = rows.filter(t => t.state === 'done' && t.profile === target.id &&
      status.identity && t.deliveredTo === status.identity)
    const previousTurns = new Set([...turns, ...receipts.map(t => t.id)])
    const shared = sharedSources(receipts.flatMap(t => t.timeline?.shared ?? []))
    for (const [id, excerpt] of sent) shared.set(id, excerpt && shared.get(id) !== false)
    return { previousTurns, shared }
  }, [rows, target.id, status.identity, turns, sent])
  function recent(fresh: boolean) {
    // Older interruptions may have been resolved. Only preselect the last unfinished task.
    return new Set(shareable.filter(t => (t.state === 'done' || t.id === interrupted?.id) &&
      (fresh || (t.id > seen && !turns.has(t.id) && !sent.has(t.id)))).map(t => t.id))
  }
  const [fresh, setFresh] = useState(startFresh || (recover !== undefined && !seen))
  const [selected, select] = useState(() => {
    if (initialSelection) return new Set(initialSelection.sources.map(source => source.id))
    return recover === undefined ? recent(startFresh) : new Set([recover])
  })
  const [note, setNote] = useState(false)
  const [includeLocal, setLocal] = useState(!!localText)
  const [pin, setPin] = useState(false)
  const [edited, edit] = useState<string | null>(initial || null)
  const [shorten, setShorten] = useState(initialSelection?.shorten ?? false)
  const hasSteps = shareable.some(t => t.state !== 'done' && t.steps?.length && selected.has(t.id))
  const usage = !fresh && cursor?.contextInfo?.window

  function selectAll() {
    // Notes, Git details and legacy interruptions have no source IDs.
    const previous = fresh ? [] : rows.filter(t => turns.has(t.id) && t.context)
      .map(t => '\n\n' + t.context + '\n\n')
    const missing = (block?: string) => !!block && !previous.some(text => text.includes('\n\n' + block + '\n\n'))
    setLog(true)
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

  const prefix = [includePending ? unsentContext : '', includeOriginal ? interrupted?.context : '', note ? project.note : '', includeTask ? task : '', includeGit ? gitText : '', includeLocal ? localText : ''].filter(Boolean).join('\n\n')
  const plan = useMemo(() => {
    const chosen = shareable.filter(t => selected.has(t.id) && (t.state === 'done' || hasInterruptedText(t, includeLog)))
    const result = planContext(chosen.map(t => withProgress(t, includeLog)),
      row => completedIds.has(row.id) ? pair(row) : interruptedPair(row),
      COMPACT_CHARS - prefix.length - (prefix ? 2 : 0), shorten)
    if (!includeLog && hasSteps) {
      const partial = new Set(chosen.filter(t => t.state !== 'done' && t.steps?.length).map(t => t.id))
      for (const source of result.sources) {
        if (partial.has(source.id) && !source.shortened) {
          source.shortened = true
          result.shortened++
        }
      }
    }
    return result
  }, [shareable, completedIds, selected, includeLog, hasSteps, prefix, shorten])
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
        onChange={e => { setFresh(e.target.checked); if (recover === undefined && edited === null) select(recent(e.target.checked)) }} />
        {tr("Start a new session")}</label> : <p>{tr("A new session will start.")}</p>}
      {seen > 0 && !fresh && <small>{tr("Resume from this account's last reply.")}</small>}
      {switching && project.pinned !== target.id && <label className="check">
        <input type="checkbox" checked={pin} onChange={e => setPin(e.target.checked)} />{tr("Pin to project")}
      </label>}
      {!allowed ? <p>{tr("Context sharing for this profile is disabled under Access. You can continue without an attachment.")}</p> : <>
      {!memory && shareable.length > 0 && <SessionHistory rows={shareable} profiles={profiles} accounts={accounts} target={target.id} />}
      {project.folder && <div className="git-state">
        <GitBranch />
        {git ? <span className="truncate" title={git.head}>{git.branch} · {git.head.slice(0, 8)} {tr("· Changes")} {git.changes}</span>
          : <span className={problem ? 'warning' : ''}>{problem || tr("Checking working tree…")}</span>}
        {(problem || git) && <button className="plain ml-auto" onClick={() => { setGitIncluded(false); retry(v => v + 1); clearError() }}>{tr("Check")}</button>}
      </div>}
      {memory ? <p>{tr('Shared memory')} · Web {memory.slot} → {target.name} · {selection.model?.label}</p> : <>
      {!!interrupted?.attachments?.length && <p className="warning">{tr('Files from the interrupted request must be attached again.')}</p>}
      {(unsentContext || interrupted?.context || localText || project.note || task || git || shareable.length > 0) && <>
        <div className="flex flex-wrap items-center">
          <strong className="mr-auto">{tr("What to share")}</strong>
          <button className="plain" onClick={selectAll} title={tr('Skip items already in this session')}>{tr('Select everything')}</button>
          <button className="plain" onClick={() => { select(new Set()); setPending(false); setLog(true); setOriginal(false); setNote(false); setLocal(false); setTask(false); setGitIncluded(false); edit(null) }}>{tr("Clear selection")}</button>
        </div>
        <div className="checklist">
          {unsentContext && <label className="check">
            <input type="checkbox" checked={includePending} onChange={e => { setPending(e.target.checked); edit(null) }} />
            {tr('Include context from the unsent request')}
          </label>}
          {hasSteps && <label className="check">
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
            <span className="truncate" title={t.text || t.answer || t.error}>{t.text || t.answer || (t.error && statusText(t.error)) || tr('Recorded steps · verify changes before repeating any action')}</span>
            {!fresh && turns.has(t.id) ? <small>{tr('In this session')}</small> :
              !fresh && sent.has(t.id) ? <small>{sent.get(t.id) ? tr('Shared excerpt') : tr('Shared in full')}</small> :
              earlier.previousTurns.has(t.id) ? <small>{tr('In a previous session')}</small> :
              earlier.shared.has(t.id) ? <small>{earlier.shared.get(t.id) ? tr('Excerpt shared earlier') : tr('Shared earlier')}</small> :
              t.state !== 'done' ? <small>{selected.has(t.id) ? tr('Incomplete reply') : tr('Incomplete · select to share')}</small> :
              t.id > delivered && <small>{tr("New")}</small>}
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
