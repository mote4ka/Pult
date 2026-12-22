import { invoke } from '@tauri-apps/api/core'
import { locale, stepText, tr } from '../i18n'
import { useEffect, useState } from 'react'
import { ChevronRight, FilePenLine, FileSearch, FolderOpen, Globe, Images, ListChecks, LoaderCircle, Minimize2, Paperclip, Terminal, Wrench, XCircle } from 'lucide-react'
import type { Step, ToolAction } from '../ipc/workspace'
import { Files } from './Attachments'
import type { Running } from '../state/streams'

export function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return [Math.floor(seconds / 3600) || null, Math.floor(seconds / 60) % 60, seconds % 60]
    .filter(n => n !== null).map(n => String(n).padStart(2, '0')).join(':')
}

export function tokenCount(tokens?: number | null) {
  return tokens ? tokens.toLocaleString(locale) + tr(" tokens") : ''
}

function ToolRow({ item, live }: { item: ToolAction, live: boolean }) {
  const labels = {
    read: [FileSearch, tr('Read file')], list: [FolderOpen, tr('List folder')],
    write: [FilePenLine, tr('Write file')], edit: [FilePenLine, tr('File changes')],
    file: [FileSearch, tr('File operation')], command: [Terminal, tr('Command')],
    search: [Globe, tr('Web search')], view: [Images, tr('View image')], compact: [Minimize2, tr('Context compaction')],
    tool: [Wrench, tr('Tool call')], plan: [ListChecks, tr('Task plan')],
  } as const
  const [Icon, title] = Object.hasOwn(labels, item.kind) ? labels[item.kind] : labels.tool
  const running = item.status === 'running' && live
  const failed = item.status === 'failed'
  const state = running ? tr('In progress') : failed ? tr('Failed') : item.status === 'running' ? tr('Interrupted') : tr('Completed')
  return <details className={'tool-row' + (failed ? ' tool-failed' : '')}>
    <summary>
      {running ? <LoaderCircle className="tool-spin" /> : failed ? <XCircle /> : <Icon />}
      <span>{title}</span>
      {item.detail && item.kind !== 'plan' && <span className="tool-path truncate" title={item.detail}>{item.detail.split('\n')[0]}</span>}
      <ChevronRight className="tool-caret" />
    </summary>
    <div className="tool-details">
      {item.detail && (item.kind === 'plan' || item.detail.includes('\n') || item.detail.length > 32) && <div>{item.detail}</div>}
      <small>{[state, item.durationMs != null && item.durationMs + ' ' + tr('ms'),
        item.exitCode != null && tr('Exit code {0}', item.exitCode)].filter(Boolean).join(' · ')}</small>
    </div>
  </details>
}

export function Steps({ steps = [], live = false, additions, preview, offset = 0 }: {
  steps?: Step[], live?: boolean, additions?: Running['additions'], preview?: string, offset?: number,
}) {
  if (!steps.length && !additions?.length && !preview) return null
  const rows = steps.map((step, i) => typeof step === 'string'
    ? <div key={'note:' + (offset + i)} className="step-note">{stepText(step)}</div>
    : <ToolRow key={'tool:' + step.id} item={step} live={live} />)
  if (preview) rows.push(<div key="preview" className="step-note streaming-step">{preview}</div>)
  // A preview can disappear before it becomes a step. Clamp to the original
  // rows, so two follow-ups after that preview stay in submission order.
  const end = rows.length
  for (let i = (additions?.length ?? 0) - 1; i >= 0; i--) {
    const message = additions![i]!
    const position = Math.min(end, Math.max(0, message.after - offset))
    rows.splice(position, 0, <div key={'follow:' + i} className="follow-up" aria-busy={!!message.pending}>
      <Files items={message.attachments} />
      {message.text && <div className="question">{message.text}</div>}
      {message.pending && <small className="follow-up-state" role="status">{tr('Waiting for Codex to confirm…')}</small>}
    </div>)
  }
  const list = <div className="step-list">{rows}</div>
  return live ? list : <details className="work-steps">
    <summary><ChevronRight />{tr("Steps")} · {steps.length}</summary>
    {list}
  </details>
}

type Change = NonNullable<ToolAction['change']>

function Patch({ change }: { change: Change }) {
  const [text, setText] = useState<string | null>()
  useEffect(() => {
    let cancelled = false
    void invoke<string | null>('preview_change', { id: change.id })
      .then(result => { if (!cancelled) setText(result) })
      .catch(() => { if (!cancelled) setText(null) })
    return () => { cancelled = true }
  }, [change.id])
  if (text === undefined) return <small role="status">{tr('Loading changes…')}</small>
  if (!text) return <small>{tr('Preview expired. Only line counts remain.')}</small>
  return <>
    <pre className="file-patch" dir="ltr" tabIndex={0}>{text.replace(/\n$/, '').split('\n').map((line, i) =>
      <span key={i} data-op={line[0]}>{line}{'\n'}</span>)}</pre>
    {change.truncated && <small className="warning">{tr('Showing the beginning of a large change.')}</small>}
  </>
}

export function FileChanges({ steps = [] }: { steps?: Step[] }) {
  const [opened, open] = useState<string>()
  const edits = steps.flatMap(step => typeof step !== 'string' && step.status === 'done' && step.change
    ? [{ file: step.detail, change: step.change }] : [])
  if (!edits.length) return null
  return <details className="work-steps file-changes">
    <summary><ChevronRight />{tr('File edits · {0}', edits.length)}</summary>
    {edits.map(({ file, change }) => <div key={change.id}>
      <button type="button" className="plain" aria-expanded={opened === change.id}
        onClick={() => open(opened === change.id ? undefined : change.id)}>
        <FilePenLine /><span className="truncate" title={file}>{file}</span>
        <span className="patch-add">+{change.added}</span><span className="patch-remove">−{change.removed}</span>
      </button>
      {opened === change.id && <Patch change={change} />}
    </div>)}
  </details>
}

export function Activity({ job }: { job: Running }) {
  const stages = [tr("Figuring it out"), tr("Thinking"), tr("Gathering thoughts"), tr("Checking details")]
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, now - job.started)
  const label = job.queued ? tr('Queued') : job.answer ? tr("Writing a reply") : stages[Math.floor(elapsed / 6000) % stages.length]
  return <div className="work-progress">
    {job.accepted && job.attachments?.length ? <details className="tool-row sent-files">
      <summary><Paperclip /><span>{[
        job.attachments.some(f => f.thumbnail) && tr('Images sent · {0}', job.attachments.filter(f => f.thumbnail).length),
        job.attachments.some(f => !f.thumbnail) && tr('Documents sent · {0}', job.attachments.filter(f => !f.thumbnail).length),
      ].filter(Boolean).join(' · ')}</span><ChevronRight className="tool-caret" /></summary>
      <Files items={job.attachments} />
    </details> : null}
    <Steps steps={job.steps} live additions={job.additions} offset={job.stepOffset} preview={job.preview} />
    <FileChanges steps={job.steps} />
    <div className="work-line">
      <span className="waiting" aria-hidden="true"><i /><i /><i /></span>
      <span role="status">{label}</span>
      <time>{duration(elapsed)}</time>
      {job.tokens && <small>{tokenCount(job.tokens)}</small>}
    </div>
  </div>
}
