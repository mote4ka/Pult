import { useState } from 'react'
import { tr } from '../i18n'
import type { Profile } from '../ipc/workspace'
import type { Accounts } from './Usage'
import './account-pool.css'

export type PoolTarget = {profile: string, identity: string, version: string}
type Candidate = PoolTarget & {name: string, left: number}
type Plan = {scope: string, selected: PoolTarget[]}

export function eligiblePool(profiles: Profile[], accounts: Accounts, model: string | undefined, effort: string | null, tier?: string) {
  const identities = new Set<string>()
  const options: Candidate[] = []
  for (const profile of profiles) {
    const status = accounts[profile.id]
    const entry = status?.models.find(m=>m.id===model)
    if (!status?.ready || status.stale || !status.version || !status.identity || !entry ||
        !status.windows.length || status.windows.some(w=>!(w.left>0)) || identities.has(status.identity) ||
        (tier && tier!==entry.fastTier) || (effort ? !entry.efforts.includes(effort) : entry.efforts.length>0)) continue
    identities.add(status.identity)
    options.push({profile:profile.id, name:profile.name, identity:status.identity, version:status.version,
      left: Math.floor(Math.min(...status.windows.map(w=>w.left)))})
  }
  return options
}

export function usePool(scope: string, options: Candidate[]) {
  const [plan, setPlan] = useState<Plan>()
  const selected = plan?.selected ?? []
  const stale = !!plan && (plan.scope !== scope || selected.some(target=>!options.some(option=>
    target.profile===option.profile && target.version===option.version && target.identity===option.identity)))
  const reset = () => setPlan(undefined)
  function toggle(option: Candidate) {
    const {profile,identity,version} = option
    const next = selected.some(item=>item.profile===profile) ? selected.filter(item=>item.profile!==profile)
      : [...selected,{profile,identity,version}]
    setPlan({scope,selected:next})
  }
  return {options, enabled: !!plan, ready: !plan || (!stale && !!selected.length), stale, selected, reset, toggle,
    activate: () => setPlan({scope,selected:[]})}
}

export function PoolPicker({pool, first, blocked}: {pool:ReturnType<typeof usePool>, first:string, blocked:boolean}) {
  const {options, enabled, stale, selected, toggle} = pool
  return <section className="night-pool" aria-label={tr('Account pool')}>
    <label className="night-pool-toggle">
      <input type="checkbox" disabled={blocked && !enabled} checked={enabled} onChange={()=> enabled ? pool.reset() : pool.activate()}/>
      {tr('Account pool')}
    </label>
    {blocked ? <small>{tr('Context sharing is blocked for the current account in this project.')}</small>
      : !enabled ? <small>{tr('Wait for a reset on this account or choose other accounts for this task.')}</small>
      : stale ? <div role="alert">{tr('The pool changed. Review the accounts before sending.')}
        <button type="button" className="plain" onClick={pool.activate}>{tr('Choose again')}</button></div>
      : <>
        <strong dir="auto">{[first,...selected.map(t=>options.find(o=>o.profile===t.profile)?.name)].join(' → ')}</strong>
        <small>{tr('Sending confirms the transfer of this task, follow-ups, partial replies and steps when quota runs out. Each account can take over once in 12 h with project permissions. Attachments, prior chats and personal memory are excluded.')}</small>
        <div className="pool-options">
          {options.map(o=>{
            const index=selected.findIndex(t=>t.profile===o.profile)
            return <button key={o.profile} type="button" aria-pressed={index>=0} disabled={index<0 && selected.length>=11}
              aria-label={o.name} onClick={()=>toggle(o)}>
              {index>=0 && <b>{index+2}</b>}<span className="truncate">{o.name}</span> <small>{o.left}%</small>
            </button>
          })}
        </div>
        <small>{options.length ? tr('Select accounts in order. Only use accounts where the provider allows this transfer.') :
          tr('No other account has access, available quota and the same model settings.')}</small>
      </>}
  </section>
}
