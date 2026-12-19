import { invoke } from '@tauri-apps/api/core'

export type Provider = 'codex' | 'claude'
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
  id: string
  name: string
  note: string
  restricted: boolean
  allowed: string[]
  pinned: string | null
  turns: number
}
export interface Snapshot {
  revision: number
  sourceAvailable: boolean
  imported: boolean
  profiles: Profile[]
  projects: Project[]
}
export interface Turn {
  id: number
  profile: string
  text: string
  context: string
  answer: string
  error: string
  state: 'done' | 'stopped' | 'failed'
  created: number
}
export type Change =
  | { type: 'createProject', name: string }
  | { type: 'renameProject' | 'renameProfile', id: string, name: string }
  | { type: 'createProfile', name: string, provider: Provider }
  | { type: 'pool', profile: string, enabled: boolean }
  | { type: 'access', project: string, restricted: boolean, allowed: string[] }
  | { type: 'pin', project: string, profile: string | null }
  | { type: 'subscription', profile: string, event: { kind: EventKind, date: string } | null }
  | { type: 'note', project: string, text: string }
  | { type: 'import' }

export const workspace = () => invoke<Snapshot>('workspace')
export const update = (revision: number, change: Change) =>
  invoke<Snapshot>('apply_change', { revision, change })
export const history = (project: string) => invoke<Turn[]>('history', { project })

export const describe = (e: unknown) =>
  typeof e === 'string' ? e : 'Не удалось открыть хранилище. Запустите приложение через Tauri.'
