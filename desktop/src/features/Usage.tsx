import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Profile } from '../ipc/workspace'
import { describe } from '../ipc/workspace'

export interface Model {
  id: string
  label: string
  default: boolean
  efforts: string[]
  preferred: string | null
}
export interface Status {
  models: Model[]
  identity: string
  plan: string
  version: string
  user: string
  space: string
  reason: string
  login: string | null
  ready: boolean
  windows: { label: string, left: number, reset: number | null }[]
  checkedAt: number
}
export type Accounts = Record<string, Status | undefined>

export function useAccounts(profiles: Profile[] | undefined) {
  const [accounts, setAccounts] = useState<Accounts>({})
  const [counter, update] = useState(0)
  const ids = JSON.stringify(profiles?.filter(p => p.enabled).map(p => p.id) ?? [])
  useEffect(() => {
    if (!isTauri()) return
    let current = true
    const enabled: string[] = JSON.parse(ids)
    const queue = [...enabled]
    // A background quota refresh must not clear the active editor or its account.
    setAccounts(prev => Object.fromEntries(enabled.map(id => [id, prev[id]])))
    async function probe() {
      while (current && queue.length) {
        const profile = queue.shift()!
        try {
          const status = await invoke<Status>('inspect_profile', { profile })
          if (current) setAccounts(prev => ({ ...prev, [profile]: status }))
        } catch (e) {
          const offline: Status = {
            models: [], identity: '', user: '', space: '', plan: '', version: '', ready: false, windows: [],
            reason: describe(e), checkedAt: 0, login: null,
          }
          if (current) setAccounts(prev => ({ ...prev, [profile]: offline }))
        }
      }
    }
    void probe()
    void probe()
    return () => { current = false }
  }, [ids, counter])
  return { accounts, update: (id: string, value: Status) => setAccounts(prev => ({ ...prev, [id]: value })), refresh: () => update(n => n + 1) }
}

export function recipient(a: Status) {
  return [a.user, a.space, a.plan.toUpperCase()].filter(Boolean).join(' · ')
}

function clock(seconds: number) {
  return new Date(seconds * 1000).toLocaleString('ru', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

export function Usage({ status: a, compact = false }: { status?: Status | undefined, compact?: boolean }) {
  if (!a) return <small>Проверяю вход и лимиты…</small>
  return <div className="usage">
    {a.user && <small className="recipient">{recipient(a)}</small>}
    {a.windows.map(w => <div key={w.label} className="quota" title={w.reset ? 'Сброс ' + clock(w.reset) : 'Время сброса неизвестно'}>
      <span>{w.label}</span>
      <meter min={0} max={100} value={w.left} aria-label={'Осталось за период ' + w.label} />
      <strong>{w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)}%</strong>
      {!compact && <small>{w.reset ? 'до ' + clock(w.reset) : 'Без даты сброса'}</small>}
    </div>)}
    {a.ready && !a.windows.length && <small>Остаток неизвестен</small>}
    {a.reason && <small className="warning">{a.reason}</small>}
    {a.login && <details>
      <summary>Как войти</summary>
      <p>Выполните команду в терминале, завершите вход в браузере и обновите список.</p>
      <code>{a.login}</code>
    </details>}
    {!compact && a.checkedAt > 0 && <small className="timestamp">CLI {a.version} · Проверено {clock(a.checkedAt)}</small>}
  </div>
}
