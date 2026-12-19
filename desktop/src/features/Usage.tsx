import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Profile } from '../ipc/workspace'
import { describe } from '../ipc/workspace'

import { QuotaJournal, levels } from './quotaJournal'
import { ageLabel, currentStatus } from './quota'

export interface Status {
  missingCli?: boolean
  warnings?: string[]
  recovered?: string[]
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
  seen: Record<string, number>
}
export type Accounts = Record<string, Status | undefined>

export function useAccounts(profiles: Profile[] | undefined, now: Date, sending: boolean) {
  const checkDue = useRef<(seconds: number) => void>(() => {})
  const [journal] = useState(() => new QuotaJournal())
  const [accounts, setAccounts] = useState<Accounts>({})
  const [counter, update] = useState(0)
  const ids = profiles && JSON.stringify(profiles.filter(p => p.enabled).map(p => p.id))
  useEffect(() => {
    if (!isTauri() || !ids) return
    let current = true
    const queue: string[] = JSON.parse(ids)
    const deadlines = new Map<string, number>()
    let running = 0
    journal.retain(queue)
    setAccounts({})
    async function probe() {
      running++
      while (current && queue.length) {
        const profile = queue.shift()!
        try {
          const status = await invoke<Status>('inspect_profile', { profile })
          if (!current) return
          // Schedule only a future deadline. A stale response must not start a retry loop.
          const future = status.windows.flatMap(w =>
            w.reset !== null && w.reset > Math.max(status.checkedAt, Date.now() / 1000) ? [w.reset] : [])
          if (future.length) deadlines.set(profile, Math.min(...future))
          const observed = journal.observe(profile, status)
          setAccounts(prev => ({ ...prev, [profile]: observed }))
        } catch (e) {
          const offline: Status = {
            identity: '', user: '', space: '', plan: '', version: '', ready: false, windows: [],
            reason: describe(e), checkedAt: 0, login: null, seen: {},
          }
          if (current) setAccounts(prev => ({ ...prev, [profile]: offline }))
        }
      }
      running--
    }
    function drain() {
      while (running < 2 && queue.length) void probe()
    }
    checkDue.current = seconds => {
      for (const [profile, deadline] of deadlines) {
        if (deadline > seconds) continue
        deadlines.delete(profile)
        queue.push(profile)
      }
      drain()
    }
    drain()
    return () => { current = false; checkDue.current = () => {} }
  }, [ids, counter, journal])
  useEffect(() => {
    if (!sending) checkDue.current(now.getTime() / 1000)
  }, [now, sending])
  const visible: Accounts = {}
  for (const [id, status] of Object.entries(accounts)) {
    if (status) visible[id] = currentStatus(status, now.getTime() / 1000)
  }
  function accept(id: string, value: Status) {
    const observed = journal.observe(id, value)
    setAccounts(prev => ({ ...prev, [id]: observed }))
  }
  return { accounts: visible, journal, update: accept, refresh: () => update(n => n + 1) }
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
    {!!a.warnings?.length && <small className="warning" role="status">{a.warnings.join(' / ')}</small>}
    {!!a.recovered?.length && <small className="recovery" role="status">Лимит восстановлен · {a.recovered.join(' · ')}</small>}
    {a.windows.map(w => <div key={w.label} className="quota" title={w.reset ? 'Сброс ' + clock(w.reset) : 'Время сброса неизвестно'}>
      <span>{w.label}</span>
      <meter min={0} max={100} value={w.left} aria-label={'Осталось за период ' + w.label} />
      <strong>{w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)}%</strong>
      {!compact && <small>{w.reset ? 'до ' + clock(w.reset) : 'Без даты сброса'}</small>}
    </div>)}
    {a.ready && !a.windows.length && <small>Остаток неизвестен</small>}
    {a.reason && <small className="warning">{a.missingCli ? 'Нужна установка клиента. Откройте «Аккаунты» → «Как подключить».' : a.reason}</small>}
    {a.login && <details>
      <summary>Как войти</summary>
      <p>Выполните команду в терминале, завершите вход в браузере и обновите список.</p>
      <code>{a.login}</code>
    </details>}
    {a.version && a.checkedAt > 0 && <small className="timestamp" title={clock(a.checkedAt)}>
      {!compact && 'CLI ' + a.version + ' · '}Проверено {ageLabel(a.checkedAt, Date.now() / 1000)}
    </small>}
  </div>
}

export function QuotaSettings({ journal, accounts, profiles }: {
  journal: QuotaJournal, accounts: Accounts, profiles: Profile[],
}) {
  const [, redraw] = useState(0)
  const [open, setOpen] = useState(false)
  const events = profiles.flatMap(p => {
    const identity = accounts[p.id]?.identity
    if (!p.enabled || !identity) return []
    return journal.history(p.id, identity).map(e => ({ ...e, id: p.id, name: p.name }))
  }).sort((a, b) => b.checkedAt - a.checkedAt)
  return <details className="quota-settings" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Уведомления о лимитах</summary>
    {open && <>
      <fieldset className="flex items-center gap-4 flex-wrap">
        <legend>Предупреждать при остатке до</legend>
        {levels.map(level => <label key={level}>
          <input type="checkbox" checked={journal.enabled.has(level)}
            onChange={() => { journal.toggle(level); redraw(n => n + 1) }} /> {level}%
        </label>)}
      </fieldset>
      <small>При проверке лимитов в Пульте. Восстановление с нуля показывается всегда.</small>
      {!journal.persistent && <p className="warning">Не удалось сохранить журнал на устройстве.</p>}
      <div className="flex items-center justify-between gap-3">
        <strong>История активных профилей</strong>
        {!!events.length && <button className="plain" onClick={() => {
          journal.clearHistory()
          redraw(n => n + 1)
        }}>Очистить всю историю квот</button>}
      </div>
      {events.length ? <ol>{events.map(e => <li key={e.id + ':' + e.checkedAt}>
        <small>{clock(e.checkedAt)}</small> <b>{e.name}</b> · {e.message}
      </li>)}</ol> : <small>Для проверенных профилей событий пока нет.</small>}
    </>}
  </details>
}
