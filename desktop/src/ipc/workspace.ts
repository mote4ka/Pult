import { statusText, tr } from '../i18n'
import type { FilePreview } from '../state/attachments'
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
export interface ChatFolder { id: string, name: string }
export interface Project {
  groups?: ChatFolder[]
  files?: string | null
  roots?: string[]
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
export function workingFolders(project: Project): string[] {
  return project.roots ?? (project.files ? [project.files] : [])
}
export interface Task { goal: string, decisions: string, next: string }
export interface Revision { branch: string, head: string, changes: number, stamp: string }
export interface Conversation {
  recipient?: { id: string, identity: string } | null
  interrupted?: boolean
  group?: string | null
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
export type ProxyInfo = { endpoint: string, enabled: boolean, hasLogin: boolean }
export type ProxySettings = {
  endpoint: string, enabled: boolean,
  auth: { kind: 'none' } | { kind: 'keep' } | { kind: 'replace', username: string, password: string }
}
export interface Snapshot {
  pendingMemories?: number
  proxies?: Record<string, ProxyInfo>
  permissions?: import('../state/agentPermissions').AgentPermissions
  draftScope?: string
  customCodexHome?: boolean
  chats: Conversation[]
  revision: number
  sourceAvailable: boolean
  imported: boolean
  profiles: Profile[]
  projects: Project[]
}
export interface ToolAction {
  id: string
  kind: 'command' | 'read' | 'list' | 'write' | 'file' | 'edit' | 'view' | 'image' | 'search' | 'tool' | 'compact' | 'plan' | 'subagent'
  status: 'running' | 'done' | 'failed'
  detail: string
  durationMs?: number | null
  exitCode?: number | null
  image?: string
  change?: { id: string, added: number, removed: number, truncated: boolean }
}
export type Step = string | ToolAction
export interface Turn {
  deliveredTo?: string
  timeline?: {
    shared?: import('../state/contextBudget').SharedSource[]
    breakdown?: {calls:number, input:number, cached:number, output:number, reasoning:number}
    partialLeader?: boolean
    teamUsage?: {profile:string, tokens:number|null}[]
    helperUsage?: {model:string, calls:number, measured:number, tokens:number}
    stepOffset: number, followUps: { after: number, length: number, files: number }[] }
  contextInfo?: import('../state/contextBudget').ContextInfo | null
  elapsed?: number | null
  tokens?: number | null
  attachments?: FilePreview[]
  deliveries?: [string, string][]
  steps?: Step[]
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

// Historical receipts affect badges only. The session cursor remains the sole
// source of resume permission and of the active context window.
export function lastDelivered(rows:Turn[], profile:string, identity:string) {
  if (!identity) return 0
  for (let i = rows.length - 1; i >= 0; i--) {
    const t = rows[i]!
    if (t.profile === profile && t.state === 'done' &&
        (t.deliveredTo === identity || t.cursor === identity)) return t.id
  }
  return 0
}

export type Change =
  | { type: 'newGroup', project: string, name: string, chat?: string }
  | { type: 'renameGroup', id: string, name: string }
  | { type: 'removeGroup', id: string }
  | { type: 'moveChat', id: string, group: string | null }
  | { type: 'unlinkFiles', project: string }
  | { type: 'createChat', project: string, group?: string }
  | { type: 'reuseChat', id: string, project: string, group?: string }
  | { type: 'renameChat', id: string, name: string }
  | { type: 'pinChat', id: string, pinned: boolean }
  | { type: 'archiveChat', id: string, archived: boolean }
  | { type: 'setModel', id: string, model: string, effort: string | null }
  | { type: 'createProject', name: string, folder?: string }
  | { type: 'deleteChat' | 'deleteProject', id: string }
  | { type: 'renameProject' | 'renameProfile', id: string, name: string }
  | { type: 'deleteProfile', id: string }
  | { type: 'restoreSystemProfile', name: string }
  | { type: 'createProfile', name: string, provider: Provider, proxy?: ProxySettings }
  | { type: 'setProxy', profile: string, proxy: ProxySettings | null }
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
  change.type === 'createProject' && change.folder
    ? invoke<Snapshot>('apply_change', { revision, change: { type: change.type, name: change.name }, folder: change.folder })
    : invoke<Snapshot>('apply_change', { revision, change })
export const history = (chat: string) => invoke<Turn[]>('history', { chat })

export const describe = (e: unknown) =>
  typeof e === 'string' ? statusText(e) : tr("Could not open storage. Start the app through Tauri.")
