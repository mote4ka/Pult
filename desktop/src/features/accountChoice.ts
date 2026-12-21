import type { Conversation, Profile, Project } from '../ipc/workspace'
import { available } from '../state/workspace'
import type { Target } from '../state/routing'
import type { Accounts, Model, Status } from './Usage'
import { generation } from './ModelPicker'
import { expired } from '../state/daily'

// One polling interval plus a minute for the queued CLI check to finish.
export function verified(status: Status | undefined, now: number): status is Status {
  return !!status?.ready && !!status.identity && !status.login && !status.missingCli && !status.stale &&
    status.checkedAt > 0 && status.checkedAt >= now - 16 * 60 && status.checkedAt <= now + 30 &&
    !expired(status, Math.max(now, status.checkedAt)) && status.models.length > 0
}

export type Choice = {
  profile: Profile
  model: Model
  effort: string | null
  left: number
  label: string
}

export function nextAccount(project: Project, chat: Conversation, profiles: Profile[], accounts: Accounts,
  current: Target, now: number, images = false): Choice | undefined {
  let best: Choice | undefined
  for (const profile of profiles) {
    if (profile.id === current.id || !available(project, profile)) continue
    // A profile may allow a new chat but forbid carrying over this conversation.
    if (chat.turns && project.blocked.includes(profile.id)) continue
    const status = accounts[profile.id]
    if (!verified(status, now) || status.identity === current.identity ||
        status.identity === accounts[current.id]?.identity) continue
    const { model, effort, allowed } = generation(chat, status.models)
    if (!model || !allowed || (images && model.images === false)) continue
    if (!status.windows.length || !status.windows.every(w => w.left > 0 && w.left <= 100)) continue
    // Every window must permit a request. Rank on the smallest remaining share,
    // keeping the order of the pool on ties.
    const limit = status.windows.reduce((a, b) => a.left <= b.left ? a : b)
    if (!best || limit.left > best.left) {
      best = { profile, model, effort, left: limit.left, label: limit.label }
    }
  }
  return best
}
