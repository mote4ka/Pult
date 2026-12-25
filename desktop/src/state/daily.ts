import { tr } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import type { Status } from '../features/Usage'

export type TrayAction = 'show' | 'new' | 'search' | 'accounts' | 'refresh'
  | 'chat' | 'web' | 'ollama' | 'drafts' | 'note' | 'sidebar'
export function useTray(handle: (action: TrayAction) => void) {
  const handler = useRef(handle)
  const [available, setAvailable] = useState(false)
  useEffect(() => { handler.current = handle })
  useEffect(() => {
    if (!isTauri()) return
    let current = true
    const channel = new Channel<TrayAction>()
    channel.onmessage = action => { if (current) handler.current(action) }
    void invoke<boolean>('connect_tray', { channel }).then(result => {
      if (current) setAvailable(result)
    }).catch(() => { if (current) setAvailable(false) })
    return () => { current = false }
  }, [])
  return available
}

export function maskAddress(value: string) {
  return value.replace(/[^\s@]+@[^\s@]+/gu, address => Array.from(address)[0] + '•••@•••')
}

export function maskProfile<T extends { name: string }>(profile: T) {
  return { ...profile, name: maskAddress(profile.name) }
}

export function localTime(date = new Date()) {
  return { date, day: date.toDateString(), offset: date.getTimezoneOffset(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }
}

export function clockChanged(previous: ReturnType<typeof localTime>, next: ReturnType<typeof localTime>) {
  const gap = +next.date - +previous.date
  return gap < 0 || gap > 90_000 || next.day !== previous.day
    || next.zone !== previous.zone || previous.offset !== next.offset
}

export const expired = (a: Status, now: number) =>
  a.windows.some(w => w.reset !== null && w.reset <= now)

export function age(checkedAt: number, now: number) {
  const elapsed = Math.max(0, now - checkedAt)
  if (elapsed < 60) return tr("just now")
  if (elapsed < 3600) return Math.floor(elapsed / 60) + tr(" min ago")
  if (elapsed < 86400) return Math.floor(elapsed / 3600) + tr(" h ago")
  return Math.floor(elapsed / 86400) + tr(" d ago")
}
