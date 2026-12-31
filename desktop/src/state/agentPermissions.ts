import type { MessageKey } from '../i18n'

export const permissionLabels = {
  read: 'Read project files',
  write: 'Create and edit files',
  delete: 'Delete files and empty folders',
  outside: 'Open a file with the system picker',
  terminal: 'Other terminal commands',
  install: 'Install and update packages',
  build: 'Run scripts, tests and builds',
  gitRead: 'Git history, status and diff',
  gitWrite: 'Stage, commit and switch branches',
  gitPublish: 'Push, pull, merge and reset',
  githubRead: 'Read GitHub with gh',
  githubWrite: 'Change GitHub with gh',
  network: 'Public HTTPS and network tools',
  mcp: 'Start a local MCP server',
} as const satisfies Record<string, MessageKey>

export const modes = { deny: 'Deny', ask: 'Ask', allow: 'Allow' } as const
export const presets = { restricted: 'Restricted', normal: 'Normal', full: 'Full access' } as const
export type Preset = keyof typeof presets
export type Right = keyof typeof permissionLabels
export type Level = keyof typeof modes
export type Rules = Record<Right, Level>
export interface AgentPermissions {
  defaults: Rules
  projects: Partial<Record<string, Rules>>
  presets: Record<Preset, Rules>
}
export interface Prompt {
  conflict?: string
  onceOnly?: boolean
  id: string
  right: Right
  detail: string
  host: boolean
  once: readonly Right[]
}
export const rights = Object.keys(permissionLabels) as Right[]
export const choices = Object.keys(presets) as Preset[]
export const same = (a: Rules, b: Rules) => rights.every(right => a[right] === b[right])
export const presetOf = (policy: AgentPermissions, rules: Rules) =>
  choices.find(key => same(policy.presets[key], rules))

export function effective(policy: AgentPermissions, project: string) {
  return policy.projects[project] ?? policy.defaults
}

const programs: Right[] = ['terminal', 'install', 'build', 'gitWrite', 'gitPublish', 'githubRead', 'githubWrite', 'mcp']
export const automatic = (rules: Rules) => programs.some(key => rules[key] === 'allow')
