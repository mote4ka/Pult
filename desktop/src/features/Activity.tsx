import { invoke } from '@tauri-apps/api/core'
import { locale, stepText, statusText, tr } from '../i18n'
import { thinkingMessages } from '../messages'
import { useEffect, useMemo, useState } from 'react'
import { Network, Asterisk, ChevronRight, FilePenLine, FileSearch, FolderOpen, Globe, Images, ListChecks, LoaderCircle, Minimize2, Paperclip, Terminal, Wrench, XCircle } from 'lucide-react'
import type { Step, ToolAction } from '../ipc/workspace'
import { Gallery, hasImage, ImageBrowser } from './AgentImages'
import { Files } from './Attachments'
import type { Running } from '../state/streams'

export function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return [Math.floor(seconds / 3600) || null, Math.floor(seconds / 60) % 60, seconds % 60]
    .filter(n => n !== null).map(n => String(n).padStart(2, '0')).join(':')
}

export function tokenCount(tokens?: number | null) {
  return tokens != null ? tokens.toLocaleString(locale) + tr(" tokens") : ''
}

export function agentDuration(ms: number) {
  return ms < 1000 ? ms + ' ' + tr('ms') : duration(ms)
}

function ToolRow({ item, live }: { item: ToolAction, live: boolean }) {
  const labels = {
    read: [FileSearch, tr('Read file')], list: [FolderOpen, tr('List folder')],
    write: [FilePenLine, tr('Write file')], edit: [FilePenLine, tr('File changes')],
    file: [FileSearch, tr('File operation')], command: [Terminal, tr('Command')],
    search: [Globe, tr('Web search')], view: [Images, tr('View image')], image: [Images, tr('Send image')], compact: [Minimize2, tr('Context compaction')],
    subagent: [Network, tr('Codex subagents')],
    tool: [Wrench, tr('Tool call')], plan: [ListChecks, tr('Task plan')],
  } as const
  const [Icon, title] = Object.hasOwn(labels, item.kind) ? labels[item.kind] : labels.tool
  const running = item.status === 'running' && live
  const detail = item.detail.startsWith('pult-team\n') ? 'pult-team · '+statusText(item.detail.slice(10)) : item.detail
  const failed = item.status === 'failed'
  const state = running ? tr('In progress') : failed ? tr('Failed') : item.status === 'running' ? tr('Interrupted') : tr('Completed')
  return <details className={'tool-row' + (failed ? ' tool-failed' : '')}>
    <summary>
      {running ? <LoaderCircle className="tool-spin" /> : failed ? <XCircle /> : <Icon />}
      <span>{item.id.startsWith('verifier:') ? tr('Assistant') : title}</span>
      {item.detail && item.kind !== 'plan' && <span className="tool-path truncate" title={detail}>{detail.split('\n')[0]}</span>}
      {item.kind === 'subagent' && item.durationMs != null && !running && <small className="agent-elapsed">{agentDuration(item.durationMs)}</small>}
      <ChevronRight className="tool-caret" />
    </summary>
    <div className="tool-details">
      {item.detail && (item.kind === 'plan' || item.detail.includes('\n') || item.detail.length > 32) && <div>{detail}</div>}
      <small>{[state, item.durationMs != null && (item.kind === 'subagent' ? agentDuration(item.durationMs) : item.durationMs + ' ' + tr('ms')),
        item.exitCode != null && tr('Exit code {0}', item.exitCode)].filter(Boolean).join(' · ')}</small>
    </div>
  </details>
}

export function Steps({ steps = [], live = false, additions, preview, offset = 0 }: {
  steps?: Step[], live?: boolean, additions?: Running['additions'], preview?: string, offset?: number,
}) {
  if (!steps.length && !additions?.length && !preview) return null
  // Keep the original indices for follow-ups. A message, note or failed call
  // ends the group even when the next step is another image.
  const breaks = new Set(additions?.map(a => a.after - offset))
  let groupedUntil = 0
  const rows = steps.map((step, i) => {
    if (i < groupedUntil) return null
    if (typeof step === 'string') return <div key={'note:' + (offset + i)} className="step-note">{stepText(step)}</div>
    if (hasImage(step) && (step.kind === 'view' || live)) {
      const items = [step]
      groupedUntil = i + 1
      while (!breaks.has(groupedUntil)) {
        const next = steps[groupedUntil]
        if (!hasImage(next) || next.kind !== step.kind) break
        items.push(next)
        groupedUntil++
      }
      return <Gallery key={'gallery:' + step.id} items={items} />
    }
    return <ToolRow key={'tool:' + step.id} item={step} live={live} />
  })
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
  return <ImageBrowser steps={steps}>{live ? list : <details className="work-steps">
    <summary><ChevronRight />{tr("Steps")} · {steps.length}</summary>
    {list}
  </details>}</ImageBrowser>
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

// Shuffle once per operation so reconnecting or switching chats keeps the same sequence.
function thinkingOrder(operation: string) {
  const keys = Object.keys(thinkingMessages) as (keyof typeof thinkingMessages)[]
  let seed = 0
  for (const char of operation) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0
  for (let i = keys.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const j = Math.floor((seed / 2 ** 32) * (i + 1))
    const key = keys[i]!
    keys[i] = keys[j]!
    keys[j] = key
  }
  return keys
}

const connectionStages = {
  version:'Checking the CLI version', proxy:'Checking the profile proxy', startup:'Starting Codex CLI',
  config:'Checking CLI settings', account:'Verifying sign-in', quota:'Checking subscription limits',
  models:'Loading available models', thread:'Opening a session', resume:'Resuming the Codex session',
  confirm:'Waiting for Codex to accept the request',
} as const

export function stageLabel(stage?: string) {
  return stage && Object.hasOwn(connectionStages,stage) ? tr(connectionStages[stage as keyof typeof connectionStages]) : undefined
}

function WorkLine({ job }: { job: Running }) {
  const stages = useMemo(() => thinkingOrder(job.operation), [job.operation])
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, now - job.started)
  const state = job.queued ? tr('Queued') : job.permission ? tr('Waiting for permission')
    : job.answer ? tr('Writing a reply') : job.accepted ? undefined : stageLabel(job.stage)
  const idle = now - (job.lastActivity ?? job.started)
  const quiet = idle >= 30000 && !job.permission && !job.queued && !job.ending &&
    !job.steps.some(s => typeof s !== 'string' && s.status === 'running' && s.id.startsWith('project:'))
  const label = state ?? tr(stages[Math.floor(elapsed / 5000) % stages.length]!)
  return <><div className="work-line">
    <Asterisk aria-hidden="true" />
    <span role="status" aria-label={state ?? tr('Thinking')}>
      <span aria-hidden="true">{label}…</span>
    </span>
    <span className="work-stats">(<time>{duration(elapsed)}</time>{job.tokens != null && ' · ' + tokenCount(job.tokens)})</span>
  </div>
    {job.proxyPing !== undefined && <small className={job.proxyPing === null ? 'warning' : 'work-stats'}>
      {job.proxyPing === null ? tr('Proxy port did not respond') : tr('Proxy TCP · {0} ms', job.proxyPing)}
    </small>}
    {quiet && <div role="status" className="warning">{job.proxyPing === undefined
      ? tr('No Codex events for {0}.', duration(idle))
      : tr('No Codex events for {0}. Check the connection and profile proxy.', duration(idle))}</div>}
  </>
}

export function Activity({ job }: { job: Running }) {
  return <div className="work-progress">
    {job.accepted && job.attachments?.length ? <details className="tool-row sent-files">
      <summary><Paperclip /><span>{[
        job.attachments.some(f => f.thumbnail) && tr('Images sent · {0}', job.attachments.filter(f => f.thumbnail).length),
        job.attachments.some(f => !f.thumbnail) && tr('Documents sent · {0}', job.attachments.filter(f => !f.thumbnail).length),
      ].filter(Boolean).join(' · ')}</span><ChevronRight className="tool-caret" /></summary>
      <Files items={job.attachments} />
    </details> : null}
    <ImageBrowser steps={job.earlierImages ? [...job.earlierImages, ...job.steps] : job.steps}>
      <Steps steps={job.earlierImages} live />
      <Steps steps={job.steps} live additions={job.additions} offset={job.stepOffset} preview={job.preview} />
    </ImageBrowser>
    <FileChanges steps={job.steps} />
    {job.checkpointFailed && <small className="warning" role="alert">{tr('Could not save progress. Retrying locally.')}</small>}
    <WorkLine job={job} />
  </div>
}
