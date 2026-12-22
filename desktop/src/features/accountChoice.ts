import type { Conversation, Profile, Project } from '../ipc/workspace'
import { available } from '../state/workspace'
import type { Target } from '../state/routing'
import type { Accounts, Model, Status } from './Usage'
import { lastSeen, type Turn } from '../ipc/workspace'
import { fresh, type Forecast, type Forecasts } from './forecast'
import { generation } from './ModelPicker'
import { expired } from '../state/daily'

// One polling interval plus a minute for the queued CLI check to finish.
export function verified(status: Status | undefined, now: number): status is Status {
  return !!status && fresh(status, now) && !expired(status, Math.max(now, status.checkedAt)) && status.models.length > 0
}

export type Choice = {
  profile: Profile
  model: Model
  effort: string | null
  left: number
  label: string
  score: number
  resume: boolean
}

// Estimate the most constrained window after up to one more hour of activity.
// A reset caps the projection, but never grants unverified future quota.
export function projected(status: Status, predictions?: Forecast[]) {
  return Math.min(...status.windows.map(w => {
    const estimate = predictions?.find(f => f.label === w.label && f.reset === w.reset)
    if (!estimate) return w.left
    const hours = Math.min(1, (estimate.reset - status.checkedAt) / 3600)
    return Math.max(0, w.left - estimate.rate * hours)
  }))
}

export function nextAccount(project: Project, chat: Conversation, profiles: Profile[], accounts: Accounts,
  current: Target, now: number, images = false,
  forecasts: Forecasts = {}, rows: Turn[] = [], minimum = 0): Choice | undefined {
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
    const score = projected(status, forecasts[profile.id])
    const resume = !!lastSeen(rows, profile.id, status.identity) ||
      (chat.recipient?.id === profile.id && chat.recipient.identity === status.identity && !chat.interrupted)
    const limit = status.windows.reduce((a, b) => a.left <= b.left ? a : b)
    if (limit.left <= minimum) continue
    // Prefer a known session when the projected reserves are equal.
    if (!best || score > best.score || (score === best.score && resume && !best.resume)) {
      best = { profile, model, effort, left: limit.left, label: limit.label, score, resume }
    }
  }
  return best
}
