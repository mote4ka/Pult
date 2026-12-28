import { useSyncExternalStore } from 'react'

export const subagentLimits = [1, 2, 3, 4, 5, 6, 7, 8]
const listeners = new Set<() => void>()
const key = 'pult.subagents.max'
let fallback = 4
let sessionOnly = false

function subscribe(notify: () => void) {
  function storage(event: StorageEvent) {
    if (event.key === key || event.key === null) notify()
  }
  listeners.add(notify)
  window.addEventListener('storage', storage)
  return () => {
    listeners.delete(notify)
    window.removeEventListener('storage', storage)
  }
}

export function useSubagentLimit() {
  return useSyncExternalStore(subscribe, subagentLimit)
}

export function subagentLimit() {
  if (sessionOnly) return fallback
  try {
    const value = Number(localStorage.getItem(key))
    return subagentLimits.includes(value) ? value : 4
  } catch { return fallback }
}

export function saveSubagentLimit(value: number) {
  if (!subagentLimits.includes(value)) return
  fallback = value
  try {
    localStorage.setItem(key, String(value))
    sessionOnly = false
  } catch { sessionOnly = true }
  listeners.forEach(notify => notify())
}
