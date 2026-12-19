import { useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { Profile, Project, Snapshot } from '../ipc/workspace'
import { describe } from '../ipc/workspace'
import type { Accounts, Status } from '../features/Usage'
import { available, useWorkspace } from './workspace'

export type Target = { id: string, identity: string }
type Route = { current: Target, previous?: Target | undefined }

export const draftKey = (project: string, profile: string, identity: string) =>
  JSON.stringify([project, profile, identity])

export function useRouting(accounts: Accounts, update: (id: string, status: Status) => void) {
  const [routes, setRoutes] = useState<Record<string, Route>>({})
  const drafts = useRef(new Map<string, string>())
  function resolve(project: Project, profiles: Profile[]) {
    const saved = routes[project.id]
    const fallback = project.pinned ?? profiles.find(p => available(project, p))?.id ?? ''
    const current = saved?.current ?? { id: fallback, identity: accounts[fallback]?.identity ?? '' }
    const matches = (entry: Target) => profiles.find(p => p.id === entry.id && available(project, p))
    const profile = matches(current)
    const previous = saved?.previous
    const back = previous && accounts[previous.id]?.identity === previous.identity && accounts[previous.id]?.ready
      ? matches(previous) : undefined
    const changed = current.identity && accounts[current.id]?.identity && current.identity !== accounts[current.id]?.identity
    return { current, profile, back, changed }
  }

  function track(project: string, current: Target) {
    if (!current.identity) return
    setRoutes(prev => prev[project] ? prev : { ...prev, [project]: { current } })
  }

  async function choose(project: Project, profile: Profile, remember: boolean) {
    const { data, busy } = useWorkspace.getState()
    const expected = accounts[profile.id]
    if (busy || !data || !expected?.ready || !available(project, profile)) return false
    const { current } = resolve(project, data.profiles)
    useWorkspace.setState({ busy: true, error: '' })
    try {
      const [snapshot, status] = await invoke<[Snapshot, Status]>('choose_profile', {
        choice: { project: project.id, profile: profile.id, revision: data.revision,
          identity: expected.identity, version: expected.version, remember },
      })
      const target = { id: profile.id, identity: status.identity }
      setRoutes(prev => ({ ...prev, [project.id]: { current: target,
        previous: current.id === target.id ? prev[project.id]?.previous : current } }))
      update(profile.id, status)
      useWorkspace.setState({ data: snapshot })
      return true
    } catch (e) {
      useWorkspace.setState({ error: describe(e) })
      return false
    } finally { useWorkspace.setState({ busy: false }) }
  }
  return { resolve, track, choose, drafts: drafts.current }
}

export type Routing = ReturnType<typeof useRouting>
