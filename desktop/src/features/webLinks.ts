import { useSyncExternalStore, useMemo } from 'react'

// Local UI preferences. A link never authorizes a send or gives access to a project.
// identity is the opaque fingerprint returned by Codex CLI, never browser data.
export type WebLink = { profile: string, identity: string }
export type Links = Partial<Record<number, WebLink>>

function key(scope: string | undefined, project: string) {
  return 'pult.web.links:' + JSON.stringify([scope ?? '', project])
}

const changed = 'pult-web-links'
function subscribe(update: () => void) {
  window.addEventListener(changed, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', update)
  }
}
function snapshot(scope: string | undefined, project: string) {
  try { return localStorage.getItem(key(scope, project)) || '{}' }
  catch { return '{}' }
}
export function useLinks(scope: string | undefined, project: string) {
  const raw = useSyncExternalStore(subscribe, () => snapshot(scope, project))
  return useMemo(() => parseLinks(raw), [raw])
}
export function readLinks(scope: string | undefined, project: string): Links {
  return parseLinks(snapshot(scope, project))
}
function parseLinks(value: string): Links {
  const links: Links = {}
  try {
    const raw = JSON.parse(value)
    for (let slot = 1; slot <= 9; slot++) {
      const item = raw?.[slot]
      if (typeof item?.profile === 'string' && item.profile && typeof item.identity === 'string' && item.identity)
        links[slot] = { profile: item.profile, identity: item.identity }
    }
  } catch { /* Bad preferences must not prevent opening chat. */ }
  return links
}

export function saveLink(scope: string | undefined, project: string, slot: number, link?: WebLink) {
  if (!Number.isInteger(slot) || slot < 1 || slot > 9) return false
  const links = readLinks(scope, project)
  if (link) links[slot] = { profile: link.profile, identity: link.identity }
  else delete links[slot]
  try {
    if (Object.keys(links).length) localStorage.setItem(key(scope, project), JSON.stringify(links))
    else localStorage.removeItem(key(scope, project))
    window.dispatchEvent(new Event(changed))
    return true
  } catch { return false }
}

// Prefer the exact login, including hidden shortcuts. A new profile must not
// silently take another profile's slot.
export function slotForProfile(links: Links, profile: string, identity?: string) {
  const slots = Array.from({length: 9}, (_, i) => i + 1)
  return slots.find(n => links[n]?.profile === profile && links[n]?.identity === identity)
    ?? slots.find(n => links[n]?.profile === profile)
    ?? slots.find(n => !links[n])
}

export function webBadge(links: Links, profile: string, identity?: string) {
  const slots = Object.keys(links).filter(n => {
    const link = links[Number(n)]
    return link?.profile === profile && link.identity === identity
  })
  return slots.length ? ' · Web ' + slots.join(', ') : ''
}

// Project shortcuts contain slot numbers only. Hiding a tab never logs
// the website out or changes an existing verified recipient.
export function webTabs(scope:string | undefined, project:string, links:Links, fallback:number) {
  try {
    const saved:unknown = JSON.parse(localStorage.getItem(key(scope,project)+':tabs') || 'null')
    if (Array.isArray(saved)) {
      const slots = saved.filter((n):n is number => Number.isInteger(n) && n>=1 && n<=9)
      if (slots.length) return [...new Set(slots)]
    }
  } catch { /* Migrate from saved connections below. */ }
  return [...new Set([...Object.keys(links).map(Number),fallback])]
}

export function saveWebTabs(scope:string | undefined, project:string, slots:number[]) {
  try {
    localStorage.setItem(key(scope,project)+':tabs',JSON.stringify(slots))
    return true
  } catch { return false }
}
