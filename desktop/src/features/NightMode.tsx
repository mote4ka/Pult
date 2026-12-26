import { useEffect } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { describe } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { tr, locale } from '../i18n'

type Entry = { chat: string, profile: string, operation: string, due: number, state: 'waiting' | 'claimed' | 'paused' }
type View = { enabled: boolean, online: boolean, entries: Entry[] }
export const useNight = create<View & {error: string}>(() => ({enabled:false, online:false, entries:[], error:''}))

let sequence = 0
let changing = false
export async function nightStatus(options: { enable?: boolean, cancel?: string } = {}) {
  if (changing) return
  const mutation = options.enable !== undefined || !!options.cancel
  if (mutation) changing = true
  const request = ++sequence
  try {
    const view = await invoke<View>('night_status', options)
    if (request === sequence && view && typeof view.enabled === 'boolean') useNight.setState({...view, error:''})
  } catch (e) {
    if (request === sequence) useNight.setState({online:false,error:describe(e)})
  } finally {
    if (mutation) changing = false
  }
}

export function useNightStatus() {
  useEffect(() => {
    if (!isTauri()) return
    void nightStatus()
    const timer = window.setInterval(() => {
      if (useNight.getState().enabled) void nightStatus()
    }, 4000)
    return () => clearInterval(timer)
  }, [])
}

export function PendingNight({entry}: {entry:Entry}) {
  const when = new Date(entry.due*1000).toLocaleString(locale, {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
  return <div className="pending-night">
    <span role="status">{entry.state==='waiting' ? tr('Continue after {0}',when)
      : entry.state==='claimed' ? tr('Checking continuation…') : tr('Automatic continuation paused. Review the chat.')}</span>
    <button className="plain" type="button" onClick={()=>void nightStatus({cancel:entry.operation})}>
      {entry.state==='paused' ? tr('Close') : tr('Stop waiting')}
    </button>
  </div>
}

export function NightPreferences() {
  const {enabled,online,entries,error}=useNight()
  const data=useWorkspace(s=>s.data)
  return <>
    <h4>{tr('Night mode')}</h4>
    <label className="check"><input type="checkbox" checked={enabled}
      onChange={e=>void nightStatus({enable:e.currentTarget.checked})}/>{tr('Enable night mode')}</label>
    <small>{tr('Select the moon for one background request. Pult Service can continue it once on the same account after a verified quota reset within 12 hours. You can close Pult. Keep the computer awake. Turning off night mode cancels pending continuations.')}</small>
    {enabled && (online ? <small>{tr('Ready for night tasks')}</small> :
      <button className="plain" type="button" onClick={()=>void nightStatus({enable:true})}>{tr('Start dispatcher')}</button>)}
    {error && <small role="alert">{error}</small>}
    {entries.map(entry=><div key={entry.operation}>
      <strong>{data?.chats.find(c=>c.id===entry.chat)?.title} · {data?.profiles.find(p=>p.id===entry.profile)?.name}</strong>
      <PendingNight entry={entry} />
    </div>)}
  </>
}
