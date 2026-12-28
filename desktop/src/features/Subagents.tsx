import { agentDuration } from './Activity'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, CircleAlert, Network, X } from 'lucide-react'
import type { ToolAction } from '../ipc/workspace'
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
  return { selected, toggle, changeLimit, limitHint: tr('Limit {0} · Right-click to change', limit) }
}

export function SubagentToggle({ selected, toggle, disabled, changeLimit, limitHint }: ReturnType<typeof useDelegation> & { disabled: boolean }) {
  const action = selected ? tr('Disable subagents in this chat') : tr('Enable subagents in this chat')
  return <button type="button" className="icon subagent-toggle" aria-pressed={selected} disabled={disabled}
    aria-label={tr('Codex subagents')} title={action + '\n' + limitHint}
    onContextMenu={changeLimit} onClick={toggle}>
    <Network />
  </button>
}

const state = { running:'Running', done:'Completed', failed:'Failed' } as const
function nameOf(item: ToolAction) {
  const name = item.detail.split(' · ')[0]!
  return name.startsWith('#') ? tr('Subagent {0}', name) : name
}

// A circle represents a real child thread. Never infer one from a generic tool call.
export function Subagents({ agents, profile }: { agents: ToolAction[], profile: string }) {
  const root = useRef<HTMLDivElement>(null)
  const [picked, select] = useState('')
  const [hover, preview] = useState('')
  const visible = hover || picked
  const active = agents.find(a => a.id === visible)
  function close() { select(''); preview('') }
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
  if (!agents.length) return null
  return <div ref={root} className="subagent-orbit" role="group" aria-label={tr('Codex subagents')}>
    <div className="subagent-circles">
      {agents.map((a, index) => {
        const name = nameOf(a)
        return <button type="button" key={a.id} className="subagent-circle" data-state={a.status}
          aria-label={[name, tr(state[a.status]), a.status !== 'running' && a.durationMs != null && agentDuration(a.durationMs)].filter(Boolean).join(' · ')}
          aria-expanded={active === a}
          onClick={() => { select(picked === a.id ? '' : a.id); preview('') }}
          onPointerEnter={e => { if (e.pointerType !== 'touch') preview(a.id) }}
          onPointerLeave={() => preview('')}>
          <span className="agent-core" aria-hidden="true">
            {a.status === 'done' ? <Check /> : a.status === 'failed' ? <CircleAlert /> :
              <span className="agent-wave">{[0,1,2,3,4].map(i =>
                <i key={i} style={{animationDelay: '-' + (i*117 + index*235) + 'ms'}} />)}</span>}
          </span>
          {a.status !== 'running' && a.durationMs != null && <span className="agent-badge" aria-hidden="true">{agentDuration(a.durationMs)}</span>}
          <span className="agent-index" aria-hidden="true">{index+1}</span>
        </button>
      })}
    </div>
    {active && <div className="subagent-info" role="status">
      <small>{active.id.startsWith('verifier:') ? tr('Assistant') : tr('Codex subagents') + ' · ' + profile}</small>
      <strong>{nameOf(active)}</strong>
      {active.detail.includes(' · ') && <span>{active.detail.split(' · ')[1]}</span>}
      {active.status !== 'running' && active.durationMs != null && <span>{tr('Active time')} · {agentDuration(active.durationMs)}</span>}
      <span className="child-state" data-state={active.status}>{tr(state[active.status])}</span>
      <button type="button" className="icon" aria-label={tr('Close')} onClick={close}><X /></button>
    </div>}
  </div>
}
