import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRightLeft, X } from 'lucide-react'
import { tr } from '../i18n'
import type { Snapshot } from '../ipc/workspace'
import { localExchanges, MAX_SHARED_CHARS, planContext } from '../state/contextBudget'
import { available, useWorkspace } from '../state/workspace'
import { pair } from './Handoff'
import type { Accounts } from './Usage'

export type Transfer = {
  data: Snapshot
  project: string
  accounts: Accounts
  prepare: (project: string, profile: string, text: string) => Promise<boolean>
}

type Props = {
  transfer: Transfer
  loaded: { text: string, user: boolean, truncated: boolean }[]
  hasOlder: boolean
  disabled: boolean
}

export function LocalTransfer({ transfer, loaded, hasOlder, disabled }: Props) {
  const [open, show] = useState(false)
  return <>
    <button className="plain local-continue" disabled={disabled || !loaded.some(m => m.text.trim())}
      title={tr('Continue with another account')} onClick={() => show(true)}>
      <ArrowRightLeft />{tr('Continue in Pult')}
    </button>
    {open && createPortal(<Destination transfer={transfer} loaded={loaded} hasOlder={hasOlder} disabled={disabled} close={() => show(false)} />, document.body)}
  </>
}

function Destination({ transfer, loaded, hasOlder, disabled, close }: Props & { close: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const { data, accounts, prepare } = transfer
  const { busy, error } = useWorkspace()
  const [projectId, chooseProject] = useState(transfer.project)
  const [recipient, chooseRecipient] = useState('')
  const project = data.projects.find(p => p.id === projectId)
  const profiles = project ? data.profiles.filter(p => {
    const account = accounts[p.id]
    return p.id !== 'codex' && account?.ready && !!account.identity &&
      account.identity !== accounts.codex?.identity && available(project, p) && !project.blocked.includes(p.id)
  }) : []
  const target = profiles.find(p => p.id === recipient)
  const plan = useMemo(() => planContext(localExchanges(loaded), pair, MAX_SHARED_CHARS, true), [loaded])
  useEffect(() => {
    const element = box.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={box} aria-labelledby="local-transfer-title" onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <div className="flex items-center justify-between">
      <h2 id="local-transfer-title">{tr('Continue with another account')}</h2>
      <button className="icon" aria-label={tr('Close')} disabled={busy} onClick={close}><X /></button>
    </div>
    <p>{tr('Review the loaded text in a new Pult chat. The original stays in Codex. Nothing is sent until you send your next message.')}</p>
    {hasOlder && <p className="warning">{tr('Older messages are not loaded. To include them, close this window and load them first.')}</p>}
    {(plan.shortened > 0 || plan.omitted > 0) &&
      <small>{tr('Shortened {0} · omitted {1}. Review the excerpts before sending.', plan.shortened, plan.omitted)}</small>}
    {loaded.some(row => row.truncated) && <small className="block">{tr('Long message shortened for preview')}</small>}
    <label>{tr('Destination project')}
      <select value={projectId} disabled={busy} onChange={event => {
        chooseProject(event.target.value)
        chooseRecipient('')
      }}>
        {data.projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
      </select>
    </label>
    <label>{tr('Recipient')}
      <select value={target?.id ?? ''} disabled={busy || !profiles.length} onChange={event => chooseRecipient(event.target.value)}>
        <option value="" disabled>{tr('Select profile')}</option>
        {profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
    {!profiles.length && <p className="warning">{tr('No other signed-in account can receive context in this project.')}</p>}
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="actions flex justify-end">
      <button className="primary" disabled={disabled || busy || !target || !plan.text}
        onClick={() => { if (target) void prepare(projectId, target.id, plan.text) }}>
        {tr('Create chat and review')}
      </button>
    </div>
  </dialog>
}
