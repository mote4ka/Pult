import type { Snapshot } from '../ipc/workspace'
import type { Accounts } from '../features/Usage'
import { available } from './workspace'
import { parseKey, type DraftBook } from './drafts'

// Never put the contents of another sign-in's draft into the rendered list.
export function draftTargets(book: DraftBook, data: Snapshot, accounts: Accounts) {
  const chats = new Map(data.chats.map(c => [c.id, c]))
  const projects = new Map(data.projects.map(p => [p.id, p]))
  const profiles = new Map(data.profiles.map(p => [p.id, p]))
  const visible = book.drafts.flatMap(([key, draft]) => {
    const ids = parseKey(key)
    if (!ids) return []
    const native = ids.length === 2
    const id = ids[0]!
    const profile = profiles.get(native ? 'codex' : ids[1]!)
    const account = profile && accounts[profile.id]
    if (!profile?.enabled || !account?.identity || account.identity !== ids.at(-1) ||
        account.stale || account.inspectionFailed) return []
    const chat = native ? undefined : chats.get(id)
    const project = chat && projects.get(chat.project)
    if (!native && (!project || !available(project, profile))) return []
    const status = book.status(key, draft)
    return [{ key, id, draft, native, chat, project, profile, account, status }]
  })
  return visible.sort((a, b) => Number(a.status === 'saved') - Number(b.status === 'saved'))
}

export type DraftTarget = ReturnType<typeof draftTargets>[number]
