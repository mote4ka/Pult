import { invoke } from '@tauri-apps/api/core'

export type Provider = 'codex'
export type EventKind = 'renewal' | 'end'
export interface Profile {
  id: string
  name: string
  provider: Provider
  enabled: boolean
  eventKind: EventKind | null
  eventDate: string | null
}
export interface Project {
  webSlot?: number | null
  id: string
  name: string
  note: string
  folder: string | null
  policy: number
  blocked: string[]
  restricted: boolean
  allowed: string[]
  pinned: string | null
  turns: number
}
export interface Task { goal: string, decisions: string, next: string }
export interface Revision { branch: string, head: string, changes: number, stamp: string }
export interface Conversation {
  task: Task
  id: string
  project: string
  title: string
  turns: number
  pinned: boolean
  archived: boolean
  model: string | null
  effort: string | null
}
export interface Snapshot {
  chats: Conversation[]
  revision: number
  sourceAvailable: boolean
  imported: boolean
  profiles: Profile[]
  projects: Project[]
}
export interface Turn {
  cursor: string | null
  id: number
  profile: string
  text: string
  context: string
  answer: string
  error: string
  state: 'done' | 'stopped' | 'failed'
  created: number
  model: string | null
  effort: string | null
}
// The session cursor travels with history, independently of slow quota probes.
export const lastSeen = (rows: Turn[], profile: string, identity: string) =>
  rows.find(t => t.profile === profile && t.state === 'done' && t.cursor === identity)?.id ?? 0

export type Change =
  | { type: 'webSlot', project: string, slot: number }
  | { type: 'createChat', project: string }
  | { type: 'reuseChat', id: string, project: string }
  | { type: 'renameChat', id: string, name: string }
  | { type: 'pinChat', id: string, pinned: boolean }
  | { type: 'archiveChat', id: string, archived: boolean }
  | { type: 'setModel', id: string, model: string, effort: string | null }
  | { type: 'createProject', name: string }
  | { type: 'renameProject' | 'renameProfile', id: string, name: string }
  | { type: 'createProfile', name: string, provider: Provider }
  | { type: 'pool', profile: string, enabled: boolean }
  | { type: 'access', project: string, restricted: boolean, allowed: string[], blocked: string[] }
  | { type: 'taskCard', id: string, task: Task }
  | { type: 'unlinkRepository', project: string }
  | { type: 'pin', project: string, profile: null }
  | { type: 'subscription', profile: string, event: { kind: EventKind, date: string } | null }
  | { type: 'note', project: string, text: string }
  | { type: 'import' }

export const workspace = () => invoke<Snapshot>('workspace')
export const update = (revision: number, change: Change) =>
  invoke<Snapshot>('apply_change', { revision, change })
export const history = (chat: string) => invoke<Turn[]>('history', { chat })

export const describe = (e: unknown) =>
  typeof e === 'string' ? e : 'Не удалось открыть хранилище. Запустите приложение через Tauri.'
