import { teamBusy, useTeams } from './team'
import { tr } from '../i18n'
import { hasDraft } from './attachments'
import { useState } from 'react'
import type { DraftBook } from './drafts'
import { invoke } from '@tauri-apps/api/core'
import type { Conversation, Profile, Project, Snapshot } from '../ipc/workspace'
import { describe } from '../ipc/workspace'
import type { Accounts, Status } from '../features/Usage'
import { available, publish, useWorkspace } from './workspace'

export type Target = NonNullable<Conversation['recipient']>
type Route = { turns: number, current: Target, from?: string, previous?: Target | undefined }

// Only an explicit switch made after the last turn needs local storage.
// Once a message is recorded the workspace supplies its verified recipient.
function choiceKey(scope: string, chat: Conversation) {
  return 'pult.recipient:' + scope + ':' + chat.id
}

function pendingChoice(scope: string | undefined, chat: Conversation): (Target & {from?: string}) | undefined {
  if (!scope) return
  try {
    const raw = localStorage.getItem(choiceKey(scope, chat))
    if (!raw) return
    const value = JSON.parse(raw)
    if (value?.turns === chat.turns && typeof value.id === 'string' && value.id &&
        typeof value.identity === 'string' && value.identity) {
      return { id: value.id, identity: value.identity, from: typeof value.from === 'string' ? value.from : undefined }
    }
  } catch { /* The last recorded turn still works without local storage. */ }
}

export const draftKey = (chat: string, profile: string, identity: string) =>
  JSON.stringify([chat, profile, identity])

export function emptyChat(c: Conversation, book: DraftBook) {
  if (book.queues.chats.has(c.id)) return false
  if (c.title || c.turns || c.archived || c.pinned || c.task.goal || c.task.decisions || c.task.next) return false
  // Drafts from any login keep the conversation reachable without showing their text.
  for (const [key, text] of book.entries) {
    if (hasDraft(text) && JSON.parse(key)[0] === c.id) return false
  }
  return true
}

export function useRouting(accounts: Accounts, update: (id: string, status: Status) => void, book: DraftBook) {
  const [routes, setRoutes] = useState<Record<string, Route>>({})
  const scope = useWorkspace(s => s.data?.draftScope)
  function resolve(project: Project, profiles: Profile[], chat: Conversation | undefined) {
    const route = chat && routes[chat.id]
    // A background handoff can change the recipient while a pane stays mounted.
    const saved = route && (route.turns === chat?.turns || !chat?.recipient ||
      (route.current.id === chat.recipient.id && route.current.identity === chat.recipient.identity)) ? route : undefined
    const fallback = project.pinned ?? profiles.find(p => available(project, p))?.id ?? ''
    const pending = chat && !saved ? pendingChoice(scope, chat) : undefined
    const current = saved?.current ?? (pending && {id:pending.id,identity:pending.identity}) ?? chat?.recipient
      ?? { id: fallback, identity: accounts[fallback]?.identity ?? '' }
    const matches = (entry: Target) => profiles.find(p => p.id === entry.id && available(project, p))
    const profile = matches(current)
    const previous = saved?.previous
    const back = previous && accounts[previous.id]?.identity === previous.identity && accounts[previous.id]?.ready
      ? matches(previous) : undefined
    const changed = current.identity && accounts[current.id]?.identity && current.identity !== accounts[current.id]?.identity
    // A prior account may have exhausted its quota. The notice is independent
    // of whether the Go back button can still be offered for that account.
    const from = saved?.turns === chat?.turns ? saved?.from : pending?.from
    return { current, profile, back, changed, from }
  }

  function track(chat: string, current: Target, from?: string) {
    if (!current.identity) return
    const turns = useWorkspace.getState().data?.chats.find(c=>c.id === chat)?.turns ?? 0
    setRoutes(prev => prev[chat]?.current.id === current.id && prev[chat]?.current.identity === current.identity
      ? prev : { ...prev, [chat]: { current, turns, from } })
  }

  async function choose(project: Project, chat: Conversation | undefined, profile: Profile, remember: boolean, mode: 'switch' | 'open-draft' = 'switch') {
    const { data, busy } = useWorkspace.getState()
    const expected = accounts[profile.id]
    if (chat && teamBusy(useTeams.getState().jobs[chat.id])) return false
    if (busy || !data || !expected?.ready || !available(project, profile)) return false
    const { current, profile: source, changed, from: pendingFrom } = resolve(project, data.profiles, chat)
    if (chat && mode === 'switch' && current.id !== profile.id &&
        book.entries.get(draftKey(chat.id, profile.id, expected.identity))?.preparing) {
      useWorkspace.setState({ error: tr('Preparing files…') })
      return false
    }
    useWorkspace.setState({ busy: true, error: '' })
    try {
      const [snapshot, status] = await invoke<[Snapshot, Status]>('choose_profile', {
        choice: { project: project.id, profile: profile.id, revision: data.revision,
          identity: expected.identity, version: expected.version, remember },
      })
      const target = { id: profile.id, identity: status.identity }
      if (chat) {
        if (mode === 'switch' && source && !changed && source.id !== target.id &&
            current.identity && accounts[source.id]?.identity === current.identity &&
            status.ready && target.identity && target.identity === expected.identity) {
          book.move(draftKey(chat.id, source.id, current.identity), draftKey(chat.id, target.id, target.identity))
        }
        const from = current.id !== target.id ? current.id : pendingFrom
        setRoutes(prev => ({ ...prev, [chat.id]: { current: target, turns:chat.turns, from,
          previous: current.id === target.id ? prev[chat.id]?.previous : current } }))
        if (scope) {
          try {
            localStorage.setItem(choiceKey(scope, chat), JSON.stringify({ ...target, turns: chat.turns, from }))
          } catch { /* Keep the verified selection for this session. */ }
        }
      }
      update(profile.id, status)
      publish(snapshot)
      return true
    } catch (e) {
      useWorkspace.setState({ error: describe(e) })
      return false
    } finally { useWorkspace.setState({ busy: false }) }
  }
  return { resolve, track, choose, drafts: book.entries, book }
}

export type Routing = ReturnType<typeof useRouting>
