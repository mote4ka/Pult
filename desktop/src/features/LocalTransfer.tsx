import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRightLeft, X } from 'lucide-react'
import { locale, tr } from '../i18n'
import type { Snapshot } from '../ipc/workspace'
import { COMPACT_CHARS, localExchanges, MAX_SHARED_CHARS, planContext } from '../state/contextBudget'
import { available, useWorkspace } from '../state/workspace'
import { pair } from './Handoff'
import { quotaSummary, type Accounts } from './Usage'

export type Transfer = {
  data: Snapshot
  project: string
  accounts: Accounts
  prepare: (project: string, profile: string, text: string) => Promise<boolean>
}

type Props = {
  sourceName: string
  transfer: Transfer
  loaded: { text: string, user: boolean, truncated: boolean }[]
  hasOlder: boolean
  disabled: boolean
}

export function LocalTransfer(props: Props) {
  const { loaded, disabled } = props
  const [open, show] = useState(false)
  return <>
    <button className="plain local-continue" disabled={disabled || !loaded.some(m => m.text.trim())}
      title={tr('Continue in Pult')} onClick={() => show(true)}>
      <ArrowRightLeft />{tr('Continue in Pult')}
    </button>
    {open && createPortal(<Destination {...props} close={() => show(false)} />, document.body)}
  </>
}

function Destination({ sourceName, transfer, loaded, hasOlder, disabled, close }: Props & { close: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const { data, accounts, prepare } = transfer
  const { busy, error } = useWorkspace()
  const [projectId, chooseProject] = useState(transfer.project)
  const [recipient, chooseRecipient] = useState<{ id: string, identity: string }>()
  const project = data.projects.find(p => p.id === projectId)
  const profiles = project ? data.profiles.filter(p => {
    const account = accounts[p.id]
    return account?.ready && !!account.identity && !account.stale && !account.inspectionFailed &&
      available(project, p) && !project.blocked.includes(p.id)
  }) : []
  const target = recipient && profiles.find(p => p.id === recipient.id && accounts[p.id]?.identity === recipient.identity)
  const [shorten, setShorten] = useState(false)
  const plan = useMemo(() => planContext(localExchanges(loaded), pair, COMPACT_CHARS, shorten), [loaded, shorten])
  const over = plan.text.length - MAX_SHARED_CHARS
  useEffect(() => {
    const element = box.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={box} aria-labelledby="local-transfer-title" onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <div className="flex items-center justify-between">
      <h2 id="local-transfer-title">{tr('Continue in Pult')}</h2>
      <button className="icon" aria-label={tr('Close')} disabled={busy} onClick={close}><X /></button>
    </div>
    <small className="block truncate" title={sourceName}>{tr('History source')} · {sourceName}</small>
    <p>{tr('Review the loaded text in a new Pult chat. The original stays in Codex. Nothing is sent until you send your next message.')}</p>
    {hasOlder && <p className="warning">{tr('Older messages are not loaded. To include them, close this window and load them first.')}</p>}
    {(shorten || plan.text.length > COMPACT_CHARS) && <label className="check">
      <input type="checkbox" checked={shorten} disabled={busy} onChange={event => setShorten(event.target.checked)} />
      {tr('Shorten locally to 24,000 characters')}
    </label>}
    {over > 0 && <p className="warning" role="alert">{tr('Over the limit by {0} characters. Shorten the text or select fewer messages.', over.toLocaleString(locale))}</p>}
    {(plan.shortened > 0 || plan.omitted > 0) &&
      <small>{tr('Shortened {0} · omitted {1}. Review the excerpts before sending.', plan.shortened, plan.omitted)}</small>}
    {loaded.some(row => row.truncated) && <small className="block">{tr('Long message shortened for preview')}</small>}
    <label>{tr('Destination project')}
      <select value={projectId} disabled={busy} onChange={event => {
        chooseProject(event.target.value)
        chooseRecipient(undefined)
      }}>
        {data.projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
      </select>
    </label>
    <label>{tr('Recipient')}
      <select value={target?.id ?? ''} disabled={busy || !profiles.length} onChange={event => {
        const id = event.target.value
        const identity = accounts[id]?.identity
        chooseRecipient(identity ? { id, identity } : undefined)
      }}>
        <option value="" disabled>{tr('Select profile')}</option>
        {profiles.map(p => <option key={p.id} value={p.id}>{p.name} · {quotaSummary(accounts[p.id])}</option>)}
      </select>
    </label>
    {!profiles.length && <p className="warning">{tr('No signed-in account can receive context in this project.')}</p>}
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="actions flex justify-end">
      <button className="primary" disabled={disabled || busy || !target || !plan.text || over > 0}
        onClick={() => { if (target) void prepare(projectId, target.id, plan.text) }}>
        {tr('Create chat and review')}
      </button>
    </div>
  </dialog>
}
