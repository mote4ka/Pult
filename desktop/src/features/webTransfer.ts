import { useState, useSyncExternalStore } from 'react'
import type { Profile } from '../ipc/workspace'
import type { Selection } from '../local/Memory'
import type { Accounts, Status } from './Usage'
import { readLinks, type WebLink } from './webLinks'

export type WebTransfer = WebLink & {
  project:string, slot:number, version:string, text:string, records:Selection['records'], brief?:string
}
export type ChatDestination = {
  profiles:Profile[], accounts:Accounts, open:(transfer:WebTransfer)=>void
}

export function chatReady(status?: Status): status is Status & {ready:true} {
  return !!status?.ready && !!status.identity && !status.stale && !status.inspectionFailed &&
    !status.login && !status.missingCli && !status.windows?.some(w => w.left <= 0 || w.left > 100 || !Number.isFinite(w.left))
}

export function verifiedProfile(link:WebLink | undefined, profiles:Profile[], accounts:Accounts) {
  const profile=link && profiles.find(p=>p.id===link.profile && p.enabled)
  const status=profile && accounts[profile.id]
  return profile && chatReady(status) && status.identity === link.identity ? profile : undefined
}

export function stillLinked(scope:string | undefined, transfer:WebTransfer) {
  const link=readLinks(scope,transfer.project)[transfer.slot]
  return link?.profile===transfer.profile && link.identity===transfer.identity
}

// Preferences never contain text, credentials, or an automatic send destination.
export function switchKey(scope:string | undefined, project:string) {
  return 'pult.web.switch:'+JSON.stringify([scope ?? '',project])
}
export function withMemory(key:string) {
  try { return localStorage.getItem(key)==='on' }
  catch { return false }
}

const preferenceChanged = 'pult-memory-switch'
function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh)
  window.addEventListener(preferenceChanged, refresh)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener(preferenceChanged, refresh)
  }
}

// Split panes share a project preference, never the open preview or its text.
export function useMemorySwitch(scope: string | undefined, project: string) {
  const key = switchKey(scope, project)
  const saved = useSyncExternalStore(subscribe, () => withMemory(key))
  const [temporary, setTemporary] = useState<boolean>()
  const [destination, prepare] = useState<number>()
  const assist = temporary ?? saved
  function toggle() {
    try {
      if (assist) localStorage.removeItem(key)
      else localStorage.setItem(key, 'on')
      setTemporary(undefined)
      window.dispatchEvent(new Event(preferenceChanged))
    } catch { setTemporary(!assist) }
  }
  return { assist, toggle, preferenceError:temporary !== undefined, destination, prepare }
}

// Missing pins mean "latest". Invalid or unavailable pins require a new
// selection, never a silent substitution with another project's last entry.
export function readPins(key:string):Selection['records'] | undefined {
  try {
    const raw=localStorage.getItem(key+':pins')
    if (raw===null) return undefined
    const pins=JSON.parse(raw)
    if (Array.isArray(pins) && pins.length<=12 && pins.every(p=>
      typeof p?.id==='string' && p.id && typeof p.version==='string' && p.version) &&
      new Set(pins.map(p=>p.id)).size===pins.length) return pins
  } catch { /* fail closed */ }
  return []
}
