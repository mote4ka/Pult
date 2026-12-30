import { agentDuration, duration, stageLabel, tokenCount } from './Activity'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, CircleAlert, Network, Square, UserRound, X } from 'lucide-react'
import type { ToolAction } from '../ipc/workspace'
import type { Team } from '../state/team'
import type { Consultation } from '../state/consultations'
import { tr } from '../i18n'
import { useMenu } from './ContextMenu'
import { saveSubagentLimit, subagentLimits, useSubagentLimit } from '../state/subagentLimit'
import type { MouseEvent } from 'react'
import './subagents.css'

// Keep the choice local to the same workspace, chat and signed-in recipient.
export function useDelegation(scope: string) {
  const key = 'pult.subagents:' + scope
  const [change, setChange] = useState<{ key: string, value: boolean }>()
  const selected = useMemo(() => {
    if (change?.key === key) return change.value
    try { return localStorage.getItem(key) === 'on' } catch { return false }
  }, [key, change])
  function toggle() {
    setChange({ key, value: !selected })
    try {
      if (selected) localStorage.removeItem(key)
      else localStorage.setItem(key, 'on')
    } catch { /* The toggle still works in this view. */ }
  }
  const menu = useMenu()
  const limit = useSubagentLimit()
  function changeLimit(event: MouseEvent) {
    menu(event, tr('Maximum concurrent subagents'), subagentLimits.map(value => ({
      text: String(value), checked: value === limit, run: () => saveSubagentLimit(value),
    })))
  }
  return { selected, toggle, changeLimit, limit, limitHint: tr('Limit {0} · Right-click to change', limit) }
}

export function SubagentToggle({ selected, toggle, disabled, changeLimit, limit, limitHint }: ReturnType<typeof useDelegation> & { disabled: boolean }) {
  const action = selected ? tr('Disable subagents in this chat') : tr('Enable subagents in this chat')
  return <button type="button" className="plain" aria-pressed={selected} disabled={disabled}
    aria-label={tr('Codex subagents')} title={action + '\n' + limitHint}
    onContextMenu={changeLimit} onClick={toggle}>
    <Network aria-hidden />{tr('Subagents')}<small>{selected ? tr('Up to {0}', limit) : tr('Subagents off')}</small>
  </button>
}

const state = { running:'Running', done:'Completed', failed:'Failed', stopping:'Stopping…' } as const
type Indicator = {
  id:string, name:string, source:string, model?:string, status:keyof typeof state,
  durationMs?:number|null, started?:number, task?:string, activity?:string, tokens?:number,
  account?:'team'|'consultation', slot?:number,
}

function childIndicator(item:ToolAction, profile:string, operation?:string):Indicator {
  const [name='',model] = item.detail.split(' · ')
  return {
    id:operation+':'+item.id, status:item.status, model,
    durationMs:item.status==='running' ? undefined : item.durationMs,
    name:name.startsWith('#') ? tr('Subagent {0}', name) : name,
    source:item.id.startsWith('verifier:') ? tr('Assistant') : tr('Codex subagents') + ' · ' + profile,
  }
}

// Only assigned slots represent workers. The leader can skip or reorder pool members.
export function accountIndicators(team:Team|undefined, consultations:Consultation[],
  accountName:(profile:string, identity:string)=>string|undefined) {
  const items:Indicator[] = []
  if (team && team.phase!=='applied' && team.phase!=='applying') {
    for (const {slot,task} of team.tasks) {
      const member = team.input.members[slot-1]
      const name = member && accountName(member.profile, member.identity)
      const progress = team.progress[slot]
      if (!name || (progress?.done == null && team.phase!=='running')) continue
      items.push({
        id:'team:'+team.operation+':'+team.round+':'+slot, account:'team', slot, name, task, source:tr('Orchestrator'),
        model:team.input.generation.model, tokens:progress?.tokens, started:team.assignedAt,
        durationMs:progress?.durationMs, activity:progress?.detail || stageLabel(progress?.stage),
        status:progress?.done != null ? (progress.done ? 'done' : 'failed') : team.stopping ? 'stopping' : 'running',
      })
    }
  }
  for (const job of consultations) {
    if (job.status!=='running' || job.started==null) continue
    const name = accountName(job.profile, job.identity)
    if (name) items.push({
      id:'consultation:'+job.operation, account:'consultation', name, task:job.text,
      source:tr('Independent subagents'), model:job.model, tokens:job.tokens, started:job.started,
      activity:stageLabel(job.stage), status:job.cancelling ? 'stopping' : 'running',
    })
  }
  return items
}

function Elapsed({start}:{start:number}) {
  const [now,tick] = useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return <span className="agent-elapsed">{tr('Active time')} · {duration(Math.max(0,now-start))}</span>
}

type Props = {
  agents:ToolAction[], operation?:string, profile:string, accounts:Indicator[], open:(type:'team'|'consultation')=>void,
}

export function Subagents({ agents, operation, profile, accounts, open }:Props) {
  const items = [...accounts, ...agents.map(item=>childIndicator(item,profile,operation))]
  const root = useRef<HTMLDivElement>(null)
  const [picked, select] = useState('')
  const [hover, preview] = useState('')
  const active = items.find(a => a.id === hover) ?? items.find(a => a.id === picked)
  const visible = active?.id
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)
  function leave() {
    clearTimeout(leaving.current)
    leaving.current = setTimeout(()=>preview(''),300)
  }
  function show(id:string) {
    clearTimeout(leaving.current)
    preview(id)
  }
  function close() { select(''); show('') }
  useEffect(()=>()=>clearTimeout(leaving.current),[])
  useEffect(() => {
    if (!visible) return
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) close() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', key)
    }
  }, [visible])
  if (!items.length) return null
  return <div ref={root} className="subagent-orbit" role="group" aria-label={accounts.length ? tr('Agent activity') : tr('Codex subagents')}>
    <div className="subagent-circles">
      {items.map((a, index) => {
        const name = a.account ? a.source + ' · ' + a.name : a.name
        return <button type="button" key={a.id} className="subagent-circle" data-state={a.status} data-account={a.account}
          aria-label={[name, tr(state[a.status]), a.status !== 'running' && a.durationMs != null && agentDuration(a.durationMs)].filter(Boolean).join(' · ')}
          aria-expanded={active === a}
          onClick={() => { select(picked === a.id ? '' : a.id); show('') }}
          onPointerEnter={e => { if (e.pointerType !== 'touch') show(a.id) }}
          onPointerLeave={leave}>
          <span className="agent-core" aria-hidden="true">
            {a.status === 'done' ? <Check /> : a.status === 'failed' ? <CircleAlert /> : a.status === 'stopping' ? <Square /> :
              <span className="agent-wave">{[0,1,2,3,4].map(i =>
                <i key={i} style={{animationDelay: '-' + (i*117 + index*235) + 'ms'}} />)}</span>}
          </span>
          {a.account ? <span className="agent-badge account-label" aria-hidden="true">{a.name.replace(/^Codex\s+/i,'') || a.name}</span>
            : a.status !== 'running' && a.durationMs != null && <span className="agent-badge" aria-hidden="true">{agentDuration(a.durationMs)}</span>}
          <span className="agent-index" aria-hidden="true">{a.account === 'consultation' ? <UserRound/> : a.slot ?? index+1-accounts.length}</span>
        </button>
      })}
    </div>
    {active && <div className="subagent-info" role={active.account ? 'group' : 'status'}
      onPointerEnter={()=>clearTimeout(leaving.current)} onPointerLeave={leave}>
      <small>{active.source}</small>
      <strong dir="auto">{active.name}</strong>
      {active.model && <span>{active.model}</span>}
      <span className="child-state" role={active.account ? 'status' : undefined} data-state={active.status}>{tr(state[active.status])}</span>
      {active.task && <div dir="auto" className="agent-task">{active.task}</div>}
      {active.status==='running' && active.activity && <span dir="auto" className="agent-action">{active.activity}</span>}
      {active.tokens != null && <span>{tokenCount(active.tokens)}</span>}
      {active.status==='running' && active.started!=null && <Elapsed key={active.id} start={active.started}/>}
      {active.durationMs != null && <span>{tr('Active time')} · {agentDuration(active.durationMs)}</span>}
      {active.account && <button type="button" className="plain agent-details" onClick={()=>{
        close()
        open(active.account!)
      }}>{tr('View details')}</button>}
      <button type="button" className="icon" aria-label={tr('Close')} onClick={close}><X /></button>
    </div>}
  </div>
}
