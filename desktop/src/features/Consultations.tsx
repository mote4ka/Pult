import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { tr } from '../i18n'
import type { Profile, Project } from '../ipc/workspace'
import { consult, forget, stopConsultation, useConsultations } from '../state/consultations'
import { MAX_SHARED_CHARS } from '../state/contextBudget'
import { stageLabel, tokenCount } from './Activity'
import { effortName } from './ModelPicker'
import { Usage, quotaSummary, type Accounts } from './Usage'

type Props = {
  chat:string, scope:string, project:Project, revision:number, profiles:Profile[], accounts:Accounts,
  draft:string, parent:Profile, ready:boolean, refresh:(profile:string)=>void, close:()=>void, share:(text:string)=>void,
}

export function Consultations({ chat,scope,project,revision,profiles,accounts,draft,parent,ready,refresh,close,share }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current!.showModal() }, [])
  const jobs = useConsultations(s => s.jobs).filter(j => j.scope === scope)
  const [recipient,choose] = useState<{id:string,identity:string,version:string}>()
  const [model,pick] = useState('')
  const [effort,reason] = useState<string | null>(null)
  const [text,write] = useState('')
  const [context,attach] = useState('')
  const [review,confirm] = useState(false)
  const choices = profiles.filter(p => !project.blocked.includes(p.id))
  const profile = choices.find(p => p.id === recipient?.id)
  const account = profile && accounts[profile.id]
  const selected = account?.models.find(m => m.id === model)
  const valid = account?.ready && !!account.identity && account.version === recipient?.version &&
    account.identity === recipient.identity && selected && (effort ? selected.efforts.includes(effort) : !selected.efforts.length)
  function select(id:string, modelId?:string) {
    const a = accounts[id]
    const m = modelId ? a?.models.find(m => m.id === modelId) : a?.models.find(m => m.default) ?? a?.models[0]
    choose(a ? {id,identity:a.identity,version:a.version} : undefined)
    pick(m?.id ?? '')
    reason(m?.preferred ?? m?.efforts[0] ?? null)
  }
  function launch() {
    if (!review || !profile || !account || !valid || !text.trim() || context.length > MAX_SHARED_CHARS) return
    void consult({scope,profile:profile.id,name:profile.name,identity:account.identity,version:account.version,
      project:project.id,chat,revision,model,effort,text,context,repository:!!project.folder},refresh)
    confirm(false)
    write('')
    attach('')
  }
  return <dialog ref={ref} className="consultations" aria-label={tr('Independent subagents')} onCancel={close}>
    <header><h2>{tr('Independent subagents')}</h2><button className="icon" aria-label={tr('Close')} onClick={close}><X /></button></header>
    <p>{tr('Each run uses the selected account’s quota. Only the text below is sent. No tools or chat history. Results stay in this window until Pult exits.')}</p>
    <fieldset disabled={review}>
      <div className="consult-options">
        <label>{tr('Recipient')}<select value={recipient?.id ?? ''} onChange={e => select(e.target.value)}>
          <option value="" disabled>{tr('Select profile')}</option>
          {choices.map(p => <option key={p.id} value={p.id} disabled={!accounts[p.id]?.ready}>{p.name} · {quotaSummary(accounts[p.id])}</option>)}
        </select></label>
        <label>{tr('Model')}<select disabled={!account} value={model} onChange={e => select(profile!.id,e.target.value)}>
          {account?.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select></label>
        <label>{tr('Reasoning effort')}<select disabled={!selected?.efforts.length} value={effort ?? ''} onChange={e => reason(e.target.value)}>
          {selected?.efforts.map(e => <option key={e} value={e}>{effortName(e)}</option>)}
        </select></label>
      </div>
      {account && <Usage compact status={account} />}
      <label>{tr('Subagent task')}<textarea value={text} onChange={e => write(e.target.value)} rows={3} maxLength={32000} /></label>
      <label>{tr('Context preview')}<textarea value={context} onChange={e => attach(e.target.value)} rows={3} maxLength={MAX_SHARED_CHARS} /></label>
      {draft && !context && <button className="plain" onClick={() => attach(draft)}>{tr('Include draft text')}</button>}
    </fieldset>
    {recipient && !valid && <p className="warning">{tr('The recipient changed or is unavailable. Close this window and check the account.')}</p>}
    <div className="actions">
      {review && <button className="plain" onClick={() => confirm(false)}>{tr('Edit')}</button>}
      <button className="primary" disabled={!valid || !text.trim() || context.length > MAX_SHARED_CHARS}
        onClick={() => review ? launch() : confirm(true)}>
        {review ? tr('Send to {0}', profile?.name ?? '') : tr('Review task')}
      </button>
    </div>
    {jobs.map(j => {
      const allowed = choices.some(p => p.id === j.profile) && accounts[j.profile]?.identity === j.identity
      return <section key={j.operation} className="consult-result" data-state={j.status}>
        <strong>{j.name} · {j.model}{j.effort && ' · ' + effortName(j.effort)}</strong>
        {allowed && <Usage compact status={accounts[j.profile]} />}
        <small role="status">{j.status === 'running' ? stageLabel(j.stage) ?? tr('Running') :
          j.status === 'failed' ? tr('Failed') : tr('Completed')} {tokenCount(j.tokens)}</small>
        {allowed && <details open={j.status === 'done'}><summary>{j.text}</summary><pre>{j.answer}</pre></details>}
        {j.error && <p role="alert" className="warning">{j.error}</p>}
        {j.status === 'running' ? <button className="plain" onClick={() => void stopConsultation(j.operation)}>{tr('Stop')}</button> :
          <div className="actions">
            {j.status === 'done' && allowed && <button className="plain" disabled={!ready || project.blocked.includes(parent.id)}
              onClick={() => share(tr('Subagent reply · {0}',j.name) + '\n' + j.answer)}>{tr('Review for {0}',parent.name)}</button>}
            <button className="plain" onClick={() => forget(j.operation)}>{tr('Dismiss')}</button>
          </div>}
      </section>
    })}
  </dialog>
}
