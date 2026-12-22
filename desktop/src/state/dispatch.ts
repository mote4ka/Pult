import type { Conversation, Profile, Project, Turn } from '../ipc/workspace'
import { classify, route, type LocalModel } from '../local/routing'
import { generation } from '../features/ModelPicker'
import type { Accounts } from '../features/Usage'
import { available } from './workspace'

export type Channels = 'auto' | 'local' | 'website'
export type Slots = { Fast: number, Coding: number }
export function dispatch(mode: Channels, text: string, project: Project, chat: Conversation,
  profiles: Profile[], accounts: Accounts, current: string, models: LocalModel[], manual: string, slots: Slots) {
  const [role, reason] = classify(text, '')
  const local = route(models, mode === 'local' ? manual : '', text).model
  const onDevice = local && { kind: 'local' as const, model: local, label: local.name, reason }
  if (mode === 'local' || (mode === 'auto' && role === 'Fast' && local)) return onDevice
  if (mode === 'auto') {
    const options = profiles.flatMap(p => {
      const account = accounts[p.id]
      if (!available(project, p) || !account?.ready || account.stale || !account.identity ||
        account.windows.some(w => w.left <= 0)) return []
      const candidates = account.models
      const preferred = !chat.model && candidates.find(m => role === 'Coding'
        ? /codex|reasoning/i.test(m.id) : /mini|fast|instant/i.test(m.id))
      const g = generation(chat, preferred ? [preferred] : candidates)
      if (!g.allowed || !g.model) return []
      const priority = p.id === project.pinned ? 2 : p.id === current ? 1 : 0
      return [{ kind: 'cli' as const, profile: p, account, generation: {model:g.model.id, effort:g.effort},
        label: p.name + ' · ' + g.model.label, priority, reason }]
    })
    const best = options.sort((a,b) => b.priority - a.priority)[0]
    if (best) return best
    if (onDevice) return onDevice
  }
  if (project.restricted || project.blocked.length) return undefined
  const slot = slots[role]
  return { kind: 'web' as const, slot, label: 'Web ' + slot, reason }
}

// A preview, never implicitly attached to a different recipient.
export function memory(project: Project, chat: Conversation, rows: Turn[]) {
  const {goal, decisions, next} = chat.task
  const recent = rows.filter(t => t.state === 'done').slice(-3)
    .map(t => ({question:t.text.slice(0,900), answer:t.answer.slice(0,1800)}))
  if (!project.note && !goal && !decisions && !next && !recent.length) return ''
  return JSON.stringify({note:project.note.slice(0,2000), goal:goal.slice(0,1200),
    decisions:decisions.slice(0,2400), next:next.slice(0,1200), recent}, null, 2)
}
