import { tr } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe, lastSeen } from '../ipc/workspace'
import { ArrowRight, GitBranch, X } from 'lucide-react'
import type { Conversation, Profile, Project, Revision, Turn } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { estimateSharedTokens, MAX_SHARED_CHARS, planContext, sharedSources, type Exchange, type SharedSource } from '../state/contextBudget'
import { Usage } from './Usage'
import { effortName, generation } from './ModelPicker'
import type { Status } from './Usage'

type Props = {
  chat: Conversation, initial: string, project: Project, target: Profile, status: Status, rows: Turn[], switching: boolean,
  startFresh: boolean, close: () => void,
  initialSources?: SharedSource[],
  localText?: string, recover?: number,
  accept: (context: string, fresh: boolean, pin: boolean, stamp: string | null, revision: number, sources: SharedSource[]) => Promise<void>,
}

export const pair = (row: Exchange) => tr("You: {0}\nReply: {1}", row.text, row.answer)
const max = MAX_SHARED_CHARS

export function Handoff({ chat, initial, initialSources, localText, recover, project, target, status, rows, switching, startFresh, close, accept }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const { busy: saving, error, data, clearError } = useWorkspace()
  const [revision] = useState(data!.revision)
  const [recipient] = useState({ identity: status.identity, version: status.version })
  const selection = generation(chat, status.models)
  const drift = !status.ready || status.identity !== recipient.identity || status.version !== recipient.version
  const [confirming, setConfirming] = useState(false)
  const [git, setGit] = useState<Revision>()
  const [problem, setProblem] = useState('')
  const [verify, retry] = useState(0)
  const [includeGit, setGitIncluded] = useState(false)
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
    const sources = !text ? [] : edited === null ? plan.sources.filter(source => completedIds.has(source.id))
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
  // Only the explicit recovery shortcut selects an incomplete turn.
  const [fresh, setFresh] = useState(recover !== undefined || startFresh)
  const [selected, select] = useState(() => recover === undefined ? recent(startFresh) : new Set([recover]))
  const [note, setNote] = useState(false)
  const [includeLocal, setLocal] = useState(!!localText)
  const [pin, setPin] = useState(false)
  const [edited, edit] = useState<string | null>(initial || null)
  const [shorten, setShorten] = useState(true)
  const sent = useMemo(() => sharedSources(completed.find(t => t.id === seen)?.contextInfo?.shared), [completed, seen])
  const prefix = [note ? project.note : '', includeTask ? task : '', includeGit ? gitText : '', includeLocal ? localText : ''].filter(Boolean).join('\n\n')
  const plan = useMemo(() => planContext(shareable.filter(t => selected.has(t.id)), row =>
    completedIds.has(row.id) ? pair(row) : tr('Interrupted request: {0}\nPartial reply: {1}', row.text, row.answer),
    max - prefix.length - (prefix ? 2 : 0), shorten), [shareable, completedIds, selected, prefix, shorten])
  const preview = !allowed ? '' : edited ?? [prefix, plan.text].filter(Boolean).join('\n\n')
  const tokens = useMemo(() => estimateSharedTokens(preview), [preview])
  const over = preview.length > max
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
      {project.folder && <div className="git-state">
        <GitBranch />
        {git ? <span className="truncate" title={git.head}>{git.branch} · {git.head.slice(0, 8)} {tr("· Changes")} {git.changes}</span>
          : <span className={problem ? 'warning' : ''}>{problem || tr("Checking working tree…")}</span>}
        {(problem || git) && <button className="plain ml-auto" onClick={() => { setGitIncluded(false); retry(v => v + 1); clearError() }}>{tr("Check")}</button>}
      </div>}
      {(localText || project.note || task || git || shareable.length > 0) && <>
        <div className="flex items-center justify-between">
          <strong>{tr("What to share")}</strong>
          <button className="plain" onClick={() => { select(new Set()); setNote(false); setLocal(false); setTask(false); setGitIncluded(false); edit(null) }}>{tr("Clear selection")}</button>
        </div>
        <div className="checklist">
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
            <span className="truncate">{t.text || t.answer}</span>
            {t.state !== 'done' ? <small>{tr('Incomplete · select to share')}</small> :
              fresh || t.id > seen ? <small>{tr("New")}</small> :
              sent.has(t.id) && <small>{sent.get(t.id) ? tr('Shared excerpt') : tr('Shared in full')}</small>}
          </label>)}
        </div>
      </>}
      {edited === null && selected.size > 0 && (!!plan.shortened || !!plan.omitted || over) && <>
        <label className="check"><input type="checkbox" checked={shorten} onChange={e => setShorten(e.target.checked)} />
          {tr('Shorten older exchanges to fit')}</label>
        {shorten && <small role="status">{tr('Shortened {0} · omitted {1}. Review the excerpts before sending.', plan.shortened, plan.omitted)}</small>}
      </>}
      <textarea aria-label={tr("Context preview")} rows={4} value={preview}
        placeholder={tr("Add context or leave this blank")} onChange={e => edit(e.target.value)} />
      <small className={over ? 'warning' : ''}>{preview.length} / {max} {tokens > 0 && tr('· ≈ {0} input tokens', tokens)} {tr("· Text will only be sent with your next message.")}</small>
      {edited !== null && !!(localText || project.note || task || git || shareable.length) && <small className="block">{tr("Changing the selected messages will replace your edits.")}</small>}
      </>}
    </fieldset>
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="actions flex justify-end items-center gap-2 flex-wrap">
      {switching && preview && <button className="plain" disabled={busy || drift}
        onClick={() => void confirm('')}>{tr("No context")}</button>}
      <button className="primary" disabled={busy || drift || over || (!!preview && !!project.folder && !git)}
        onClick={() => void confirm(preview)}>
        {busy ? tr("Checking…") : switching ? (preview ? tr("Switch with context") : tr("Switch")) : tr("Apply")}<ArrowRight />
      </button>
    </div>
  </dialog>
}
