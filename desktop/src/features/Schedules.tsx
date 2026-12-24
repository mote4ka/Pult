import { CalendarClock, Pause, Play, Trash2, X } from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { tr, locale } from '../i18n'
import { describe, type Conversation, type Project } from '../ipc/workspace'
import { changeSchedule, dueTask, type Plan, type Repeat, type ScheduleContext } from '../state/schedules'
import { generation } from './ModelPicker'
import './schedules.css'

const repeatLabels = { once: 'Run once', daily: 'Every day', weekly: 'Every week' } as const
const states = { active: 'Scheduled', running: 'Running', paused: 'Paused', done: 'Completed', failed: 'Failed' } as const
const time = (t: number) => new Date(t).toLocaleString(locale, {dateStyle:'medium',timeStyle:'short'})
function later() {
  const d = new Date(Date.now()+3600_000)
  return new Date(+d-d.getTimezoneOffset()*60_000).toISOString().slice(0,16)
}

export function Schedules(props: ScheduleContext & { chat?: Conversation, project: Project }) {
  const { data, chat, project, routing, accounts } = props
  const [open, show] = useState(false)
  const [list, set] = useState<Plan[]>([])
  const [error, fail] = useState('')
  const [saving, save] = useState(false)
  const [message, type] = useState('')
  const [date, when] = useState(later)
  const [repeat, choose] = useState<Repeat>('once')
  const [consent, agree] = useState(false)
  const modal = useRef<HTMLDialogElement>(null)
  const latest = useRef(props)
  const refresh = useRef<() => void>(() => {})
  const route = routing.resolve(project, data.profiles, chat)
  const account = accounts[route.current.id]
  const selection = chat && generation(chat, account?.models ?? [])
  const valid = chat && route.profile && !route.changed && account?.ready && selection?.allowed &&
    account.identity === route.current.identity && !props.checking.has(route.current.id)
  useEffect(() => { latest.current = props })
  useEffect(() => { agree(false); type('') }, [chat?.id, route.current.id, route.current.identity])
  useEffect(() => { agree(false) }, [project.policy, selection?.model?.id, selection?.effort])
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    let reading = false
    const processing = new Set<string>()
    async function tick() {
      if (reading || disposed) return
      reading = true
      try {
        const plans = await changeSchedule({ type:'list' })
        if (disposed || !Array.isArray(plans)) return
        set(plans)
        const now = Date.now()
        for (const p of plans) {
          if (processing.has(p.input.chat) || (p.state !== 'running' && (p.state !== 'active' || p.input.due > now))) continue
          processing.add(p.input.chat)
          void dueTask(p, latest.current, now).catch(e => fail(describe(e))).finally(() => {
            processing.delete(p.input.chat)
          })
        }
      } catch (e) { fail(describe(e)) }
      finally { reading = false }
    }
    refresh.current = tick
    const timer = setInterval(tick, 10000)
    window.addEventListener('focus', tick)
    void tick()
    return () => { disposed = true; clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [data.draftScope])

  async function apply(action: Parameters<typeof changeSchedule>[0]) {
    if (saving) return
    save(true)
    fail('')
    try {
      set(await changeSchedule(action))
      if (action.type === 'create') { type(''); agree(false); when(later()) }
    } catch (e) { fail(describe(e)); refresh.current() }
    finally { save(false) }
  }
  const count = list.filter(p => p.state === 'active' || p.state === 'running').length
  return <>
    <button className="icon schedule-toggle" aria-label={tr('Scheduled tasks')} title={tr('Scheduled tasks')}
      data-active={count > 0} data-error={!!error || list.some(p => p.state === 'failed')}
      onClick={() => { show(true); refresh.current(); modal.current?.showModal() }}><CalendarClock /></button>
    <dialog ref={modal} className="schedules" aria-labelledby="schedule-heading" onClose={() => { show(false); agree(false) }}>
      {open && <>
      <div className="flex items-center justify-between"><h2 id="schedule-heading">{tr('Scheduled tasks')}</h2>
        <button className="icon" aria-label={tr('Close')} onClick={() => modal.current?.close()}><X /></button></div>
      <p>{tr('Keep Pult open, including in the tray. After sleep or restart, one overdue run can start.')}</p>
      {chat && route.profile ? <form onSubmit={event => {
        event.preventDefault()
        if (!valid || !account || !selection?.model || !consent || !message.trim()) return
        void apply({type:'create',consent,input: { project:project.id, policy:project.policy, chat:chat.id,
          profile:route.current.id, identity:account.identity, model:selection.model.id, effort:selection.effort,
          text:message, repeat, due:new Date(date).getTime() }})
      }}>
        <strong>{project.name} / {chat.title || tr('New chat')}</strong>
        <small>{route.profile.name} · {selection?.model?.label} {selection?.effort}</small>
        <textarea required maxLength={32000} rows={3} value={message} onChange={e => { type(e.target.value); agree(false) }}
          placeholder={tr('Scheduled message')} aria-label={tr('Scheduled message')} />
        <div className="schedule-fields"><input required type="datetime-local" value={date}
          aria-label={tr('Local start time')} onChange={e => { when(e.target.value); agree(false) }} />
          <select aria-label={tr('Repeat schedule')} value={repeat} onChange={e => { choose(e.target.value as Repeat); agree(false) }}>
            {Object.entries(repeatLabels).map(([v,label]) => <option value={v} key={v}>{tr(label)}</option>)}
          </select></div>
        <label className="check"><input type="checkbox" checked={consent} onChange={e => agree(e.target.checked)} />
          {tr('I allow automatic runs with this account and project permissions. The message is saved locally without encryption.')}</label>
        {!valid && <small>{tr('Check the account, quota and model before resuming.')}</small>}
        <button className="primary" disabled={saving || !valid || !consent || !message.trim() || !(+new Date(date)>Date.now())}>
          {tr('Schedule task')}</button>
      </form> : <p>{tr('Choose a project chat to create a schedule.')}</p>}
      {error && <p className="warning" role="alert">{error}</p>}
      {list.map(p => {
        const v = p.input
        const current = accounts[v.profile]?.identity === v.identity
        const target = data.chats.find(c => c.id === v.chat)
        const owner = data.profiles.find(a => a.id === v.profile)
        const enabled = p.state === 'active'
        return <article className="schedule-item" key={p.id}><div>
          <strong>{tr(states[p.state])} · {tr(repeatLabels[v.repeat])}</strong>
          <small>{data.projects.find(item => item.id === v.project)?.name} / {target?.title || tr('New chat')} · {owner?.name}</small>
          {current && <p>{v.text}</p>}
          {p.last && <small>{tr('Last run')} · {time(p.last)}</small>}
          {p.state !== 'done' && (v.repeat !== 'once' || p.state !== 'running') &&
            <small>{tr('Scheduled time')} · {time(v.due)}</small>}
        </div>
          {p.state !== 'done' && p.state !== 'running' &&
            <button className="icon" disabled={saving || (!enabled && !current)}
              title={enabled ? tr('Pause schedule') : tr('Resume schedule')}
              aria-label={enabled ? tr('Pause schedule') : tr('Resume schedule')}
              onClick={() => void apply({ type:enabled?'pause':'resume', version:p.version })}>
              {enabled ? <Pause /> : <Play />}</button>}
          <button className="icon" disabled={saving || p.state === 'running'} title={tr('Delete schedule')} aria-label={tr('Delete schedule')}
            onClick={() => void apply({type:'delete', version:p.version})}><Trash2 /></button>
        </article>
      })}
      </>}
    </dialog>
  </>
}
