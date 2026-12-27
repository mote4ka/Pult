import { locale, tr } from '../i18n'
import { create } from 'zustand'
import { describe, update, workspace } from '../ipc/workspace'
import type { Change, Profile, Project, Snapshot } from '../ipc/workspace'

export const canUse = (p: Project, id: string) => !p.restricted || p.allowed.includes(id)
export const available = (p: Project, profile: Profile) => profile.enabled && canUse(p, profile.id)

export function daysLeft(date: string, now: Date) {
  const localDay = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((Date.parse(date) - localDay) / 86_400_000)
}

export function until(date: string, now = new Date()): string {
  const days = daysLeft(date, now)
  if (!Number.isFinite(days) || days < 0) return tr("Check date")
  if (days === 0) return tr("Today")
  if (days === 1) return tr("Tomorrow")
  const time = new Intl.RelativeTimeFormat(locale).format(days, 'day')
  return time.charAt(0).toUpperCase() + time.slice(1)
}

// Keep 0.19 navigation as a one-time fallback. A remembered selection never
// grants access or changes the project's pinned recipient.
function positionKey(scope?: string) {
  return 'pult.position:' + (scope ?? 'default')
}

function read(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

function remember(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch { /* Navigation remains available when device storage is full. */ }
}

export function lastPosition(data: Snapshot) {
  const name = positionKey(data.draftScope)
  const projectId = read(name) ?? read('project') ?? ''
  const position = read(name + ':' + projectId)
  const chatId = position ?? read('chat:' + projectId) ?? read('chat') ?? ''
  if (!data.projects.some(p => p.id === projectId)) return { projectId: '', chatId: '' }
  // An explicit empty position means the user closed the last tab.
  if (position === '') return { projectId, chatId: null }
  const found = data.chats.some(c => c.project === projectId && c.id === chatId && !c.archived)
  return { projectId, chatId: found ? chatId : '' }
}

interface Workspace {
  data: Snapshot | null
  projectId: string
  chatId: string | null
  busy: boolean
  error: string
  select: (id: string, chat?: string | null) => void
  clearError: () => void
  load: () => Promise<void>
  save: (change: Change) => Promise<boolean>
}
export const useWorkspace = create<Workspace>((set, get) => ({
  data: null, chatId: '', projectId: '', busy: false, error: '',
  select: (id, chat) => {
    const name = positionKey(get().data?.draftScope)
    const saved = chat === undefined ? read(name + ':' + id) ?? read('chat:' + id) ?? '' : chat
    remember(name, id)
    remember(name + ':' + id, saved === null ? '' : saved || null)
    set({ projectId: id, chatId: saved, error: '' })
  },
  clearError: () => set({ error: '' }),
  load: async () => {
    if (get().busy) return
    set({ busy: true, error: '' })
    try { publish(await workspace()) }
    catch (e) { set({ error: describe(e) }) }
    finally { set({ busy: false }) }
  },
  save: async (change) => {
    const { data, busy, select } = get()
    if (!data || busy) return false
    set({ busy: true, error: '' })
    try {
      const next = await update(data.revision, change)
      publish(next)
      if (change.type === 'deleteChat' || change.type === 'deleteProject') {
        const { projectId, chatId } = get()
        for (const p of data.projects) {
          const key = positionKey(data.draftScope) + ':' + p.id
          const saved = read(key)
          if (saved && !next.chats.some(c => c.id === saved)) remember(key, null)
        }
        if (!next.projects.some(p => p.id === projectId)) select(next.projects[0]!.id)
        else if (chatId && !next.chats.some(c => c.id === chatId)) select(projectId, '')
      }
      if (change.type === 'reuseChat') select(change.project, change.id)
      if (change.type === 'createChat') {
        const created = next.chats.find(c => !data.chats.some(before => before.id === c.id))
        if (created) select(created.project, created.id)
      }
      if (change.type === 'archiveChat' && !change.archived) {
        const restored = next.chats.find(c => c.id === change.id)
        if (restored) select(restored.project, restored.id)
      }
      if (change.type === 'createProject' || change.type === 'import') {
        const created = next.projects.find(p => !data.projects.some(before => before.id === p.id))
        if (created) select(created.id)
      }
      return true
    } catch (e) {
      set({ error: describe(e) })
      return false
    } finally { set({ busy: false }) }
  },
}))

// A background completion may return a more recent snapshot while an edit is in progress.
export function publish(next: Snapshot) {
  useWorkspace.setState(s => {
    if (!s.data) return { data: next, ...lastPosition(next) }
    return next.revision >= s.data.revision ? { data: next } : s
  })
}
