import { create } from 'zustand'
import { describe, update, workspace } from '../ipc/workspace'
import type { Change, Profile, Project, Snapshot } from '../ipc/workspace'

export const canUse = (p: Project, id: string) => !p.restricted || p.allowed.includes(id)
export const available = (p: Project, profile: Profile) => profile.enabled && canUse(p, profile.id)

export function until(date: string, now = new Date()): string {
  const localDay = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const days = Math.round((Date.parse(date) - localDay) / 86_400_000)
  if (!Number.isFinite(days) || days < 0) return 'Уточнить дату'
  if (days === 0) return 'Сегодня'
  if (days === 1) return 'Завтра'
  const unit = new Intl.PluralRules('ru').select(days)
  return `Через ${days} ${unit === 'one' ? 'день' : unit === 'few' ? 'дня' : 'дней'}`
}

interface Workspace {
  data: Snapshot | null
  projectId: string
  busy: boolean
  error: string
  select: (id: string) => void
  clearError: () => void
  load: () => Promise<void>
  save: (change: Change) => Promise<boolean>
}
export const useWorkspace = create<Workspace>((set, get) => ({
  data: null, projectId: localStorage.getItem('project') ?? '', busy: false, error: '',
  select: (id) => {
    localStorage.setItem('project', id)
    set({ projectId: id, error: '' })
  },
  clearError: () => set({ error: '' }),
  load: async () => {
    if (get().busy) return
    set({ busy: true, error: '' })
    try { set({ data: await workspace() }) }
    catch (e) { set({ error: describe(e) }) }
    finally { set({ busy: false }) }
  },
  save: async (change) => {
    const { data, busy, select } = get()
    if (!data || busy) return false
    set({ busy: true, error: '' })
    try {
      const next = await update(data.revision, change)
      set({ data: next })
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
