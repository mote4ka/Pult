import { useEffect, useState } from 'react'
import { useWorkspace } from './workspace'

export type Pane = { tabs: string[], active: string }
export type Layout = { panes: Pane[], closed: string[], focus: string }
export type Placement = number | 'left' | 'right'

function restore(key: string): Layout | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(saved?.panes) && saved.panes.every((p: Pane) => Array.isArray(p?.tabs)) &&
        Array.isArray(saved.closed)) return saved
  } catch { /* Start with one pane if preferences aren't available. */ }
}

// Only keep IDs belonging to this project. A sidebar selection reopens a
// previously closed tab. Unseen chats join the last focused pane.
export function reconcile(saved: Layout | undefined, ids: string[], focus: string): Layout {
  const available = new Set(ids)
  const closed = (saved?.closed ?? []).filter(id => id !== focus && available.delete(id))
  const panes: Pane[] = []
  let previous: Pane | undefined
  for (const pane of saved?.panes ?? []) {
    const tabs = pane.tabs.filter(id => available.delete(id))
    if (!tabs.length) continue
    const kept = { tabs, active: tabs.includes(pane.active) ? pane.active : tabs[0]! }
    if (pane.active === saved?.focus) previous = kept
    panes.push(kept)
  }
  if (available.size) {
    const target = previous ?? panes[0]
    if (target) target.tabs.push(...available)
    else panes.push({ tabs: [...available], active: focus })
  }
  const owner = panes.find(p => p.tabs.includes(focus))
  if (owner) owner.active = focus
  return { panes, closed, focus }
}

function without(pane: Pane, id: string): Pane {
  const index = pane.tabs.indexOf(id)
  if (index < 0) return pane
  const tabs = pane.tabs.filter(t => t !== id)
  const active = pane.active === id ? tabs[index] ?? tabs[index - 1] ?? '' : pane.active
  return { tabs, active }
}

export function closeTab(layout: Layout, id: string): Layout {
  const index = layout.panes.findIndex(p => p.tabs.includes(id))
  if (index < 0) return layout
  const panes = layout.panes.map(p => without(p, id)).filter(p => p.tabs.length)
  if (!panes.length) return layout
  const focus = layout.focus === id ? (panes[index] ?? panes[index - 1]!).active : layout.focus
  return { panes, focus, closed: [...layout.closed, id] }
}

// A numeric position is the gap before that tab, measured before removing
// the source. Keep a split drop relative to its original target pane.
export function moveTab(layout: Layout, id: string, index: number, position: Placement): Layout {
  const target = layout.panes[index]
  if (!target || !layout.panes.some(p => p.tabs.includes(id))) return layout
  const panes = layout.panes.map(p => without(p, id))
  if (typeof position === 'number') {
    const offset = target.tabs.indexOf(id)
    const at = position - Number(offset !== -1 && offset < position)
    const tabs = [...panes[index]!.tabs]
    tabs.splice(at, 0, id)
    panes[index] = { tabs, active: id }
  } else {
    panes.splice(index + Number(position === 'right'), 0, { tabs: [id], active: id })
  }
  return { ...layout, panes: panes.filter(p => p.tabs.length), focus: id }
}

export function useChatTabs(scope: string | undefined, project: string, ids: string[], focus: string, onSplit: (count: number) => void) {
  const key = 'pult.tabs:' + JSON.stringify([scope, project])
  const signature = JSON.stringify([key, ids, focus])
  const [state, set] = useState(() => ({ key, signature, layout: reconcile(restore(key), ids, focus) }))
  const layout = state.signature === signature ? state.layout
    : reconcile(key === state.key ? state.layout : restore(key), ids, focus)
  if (state.layout !== layout) set({ key, signature, layout })
  useEffect(() => {
    if (!project) return
    try { localStorage.setItem(key, JSON.stringify(layout)) } catch { /* Session only. */ }
  }, [key, project, layout])

  const select = (id: string) => {
    if (id !== focus) useWorkspace.getState().select(project, id)
  }
  function apply(next: Layout) {
    if (next === layout) return
    if (next.panes.length > layout.panes.length) onSplit(next.panes.length)
    set({ key, signature, layout: next })
    select(next.focus)
  }
  function split(index: number) {
    const pane = layout.panes[index]
    if (!pane) return
    const other = pane.tabs.find(id => id !== pane.active)
    if (other) apply({ ...moveTab(layout, other, index, 'right'), focus: pane.active })
  }
  function merge() {
    const tabs = layout.panes.flatMap(p => p.tabs)
    apply({ ...layout, panes: [{ tabs, active: focus }] })
  }
  return {
    ...layout, select, split, merge,
    close: (id: string) => apply(closeTab(layout, id)),
    move: (id: string, index: number, placement: Placement) => apply(moveTab(layout, id, index, placement)),
  }
}

export type ChatTabs = ReturnType<typeof useChatTabs>
