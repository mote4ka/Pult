import { useEffect, useMemo, useState } from 'react'
import type { Snapshot } from '../ipc/workspace'
import { useWorkspace } from './workspace'

export type Pane = { tabs: string[], active: string, weight?: number }
export const defaultWeight = 1000

// Use proportions, not saved pixels. Keep the mean at the default for new panes.
export function resizeLayout(layout: Layout, widths: number[]): Layout {
  if (widths.length !== layout.panes.length || widths.length < 2 ||
      widths.some(w => !Number.isFinite(w) || w <= 0)) return layout
  const mean = widths.reduce((sum,w) => sum + w,0) / widths.length
  const panes = layout.panes.map((pane,i) => ({...pane,weight:defaultWeight * widths[i]! / mean}))
  return { ...layout, panes }
}
export type Layout = { panes: Pane[], closed: string[], focus: string }
export type Placement = number | 'left' | 'right'

function restore(key: string): Layout | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(saved?.panes) && saved.panes.every((p: Pane) => Array.isArray(p?.tabs)) &&
        Array.isArray(saved.closed)) return saved
  } catch { /* Start with one pane if preferences aren't available. */ }
}

// The old keys describe the visible tabs in each project. Combine matching
// columns, keeping each project's order without creating a pane per project.
function restoreTabs(data: Snapshot, key: string, focus: string): Layout {
  const saved = restore(key)
  if (saved) return saved
  const panes: Pane[] = []
  const closed: string[] = []
  const owner = new Map(data.chats.map(c => [c.id, c.project]))
  const projects = [...data.projects].sort((a, b) =>
    Number(b.id === owner.get(focus)) - Number(a.id === owner.get(focus)))
  for (const project of projects) {
    const previous = restore('pult.tabs:' + JSON.stringify([data.draftScope, project.id]))
    if (!previous) continue
    const belongs = (id: string) => owner.get(id) === project.id
    closed.push(...previous.closed.filter(belongs))
    previous.panes.forEach((pane, index) => {
      const tabs = pane.tabs.filter(belongs)
      const target = panes[index]
      if (target) target.tabs.push(...tabs)
      else panes.push({ tabs, active: pane.active })
    })
  }
  return { panes, closed, focus }
}

// Workspace chat IDs are unique. Only an explicit selection adds a tab.
// Refreshes, background tasks and visiting a project must not open its history.
export function reconcile(saved: Layout | undefined, ids: string[], focus: string): Layout {
  const available = new Set(ids)
  if (!available.has(focus)) focus = ''
  const closed = (saved?.closed ?? []).filter(id => id !== focus && available.delete(id))
  const panes: Pane[] = []
  let previous: Pane | undefined
  for (const pane of saved?.panes ?? []) {
    const tabs = pane.tabs.filter(id => available.delete(id))
    if (!tabs.length) continue
    const active = tabs.includes(focus) ? focus : tabs.includes(pane.active) ? pane.active : tabs[0]!
    const kept: Pane = { tabs, active }
    const weight = pane.weight
    if (typeof weight === 'number' && weight >= 1 && weight <= 100000) kept.weight = weight
    if (pane.active === saved?.focus) previous = kept
    panes.push(kept)
  }
  if (focus && available.has(focus)) {
    const target = previous ?? panes[0]
    if (target) {
      target.tabs.push(focus)
      target.active = focus
    } else panes.push({ tabs: [focus], active: focus })
  }
  return { panes, closed, focus }
}

function without(pane: Pane, id: string): Pane {
  const index = pane.tabs.indexOf(id)
  if (index < 0) return pane
  const tabs = pane.tabs.filter(t => t !== id)
  const active = pane.active === id ? tabs[index] ?? tabs[index - 1] ?? '' : pane.active
  return { ...pane, tabs, active }
}

export function closeTab(layout: Layout, id: string): Layout {
  const index = layout.panes.findIndex(p => p.tabs.includes(id))
  if (index < 0) return layout
  const panes = layout.panes.map(p => without(p, id)).filter(p => p.tabs.length)
  const focus = layout.focus === id ? (panes[index] ?? panes[index - 1])?.active ?? '' : layout.focus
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
    panes[index] = { ...panes[index]!, tabs, active: id }
  } else {
    const source = layout.panes.find(p => p.tabs.includes(id))!
    const added: Pane = { tabs:[id], active:id }
    if (source.tabs.length === 1 && source.weight) added.weight = source.weight
    panes.splice(index + Number(position === 'right'), 0, added)
  }
  return { ...layout, panes: panes.filter(p => p.tabs.length), focus: id }
}

export function useChatTabs(data: Snapshot | null, focus: string, onSplit: (count: number) => void) {
  const projects = useMemo(() => new Map(data?.projects.map(p => [p.id, p])), [data?.projects])
  const chats = useMemo(() => new Map(data?.chats
    .filter(c => !c.archived && projects.has(c.project)).map(c => [c.id, c])), [data?.chats, projects])
  const key = data ? 'pult.tabs:' + JSON.stringify([data.draftScope]) : ''
  const signature = useMemo(() => JSON.stringify([key, [...chats.keys()], focus]), [key, chats, focus])
  const [state, set] = useState<{ key: string, signature: string, layout: Layout }>()
  const layout = state?.signature === signature ? state.layout : reconcile(
    state?.key === key ? state.layout : data ? restoreTabs(data, key, focus) : undefined,
    [...chats.keys()], focus)
  if (state?.signature !== signature) set({ key, signature, layout })
  useEffect(() => {
    if (!key) return
    try { localStorage.setItem(key, JSON.stringify(layout)) } catch { /* Session only. */ }
  }, [key, layout])

  const select = (id: string) => {
    if (id === focus) return
    const chat = chats.get(id)
    const workspace = useWorkspace.getState()
    if (chat) workspace.select(chat.project, id)
    else if (!id) workspace.select(workspace.projectId, null)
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
    ...layout, chats, projects, select, split, merge,
    resize: (widths:number[]) => apply(resizeLayout(layout,widths)),
    reopen: () => {
      const last = layout.closed.at(-1)
      if (last) select(last)
    },
    close: (id: string) => apply(closeTab(layout, id)),
    move: (id: string, index: number, placement: Placement) => apply(moveTab(layout, id, index, placement)),
  }
}

export type ChatTabs = ReturnType<typeof useChatTabs>
