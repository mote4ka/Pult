import type { Conversation, Profile, Project, Turn } from '../ipc/workspace'
import { classify, followsUp, type LocalModel } from '../local/routing'
import { generation } from '../features/ModelPicker'
import type { Accounts, Model } from '../features/Usage'
import { available } from './workspace'

export function preferredCodexModel(models:Model[], coding:boolean) {
  const fast = /mini|fast|instant|spark/i
  return models.find(m => coding
    ? /codex|reasoning/i.test(m.id) && !fast.test(m.id) : fast.test(m.id))
}

// Auto considers only verified CLI identities. A website has no local send
// channel and Ollama is always an explicit choice, even when all quotas expire.
export function dispatch(text: string, project: Project, chat: Conversation, profiles: Profile[],
  accounts: Accounts, current: string, images: boolean, last?: Turn) {
  const coding = classify(text, '')[0] === 'Coding' || /https?:\/\//i.test(text)
  const follow = last?.state === 'done' && followsUp(text) ? last : undefined
  const choices = profiles.flatMap(profile => {
    const account = accounts[profile.id]
    if (!available(project,profile) || !account?.ready || account.stale || account.login ||
      account.missingCli || !account.identity || account.inspectionFailed ||
      account.windows.some(w => !(w.left > 0 && w.left <= 100))) return []
    if (profile.id !== current && chat.turns && project.blocked.includes(profile.id)) return []
    const models = account.models.filter(m => !images || m.images !== false)
    const continuation = follow?.profile === profile.id && follow.cursor === account.identity
    const previous = continuation && models.find(m => m.id === follow.model)
    const preferred = previous || preferredCodexModel(models,coding)
    const selected = generation({id:chat.id,model:null,effort:null},preferred ? [preferred] : models)
    if (!selected.allowed || !selected.model) return []
    const priority = profile.id === current ? 4 : continuation ? 3 : profile.id === project.pinned ? 2 : 1
    const reserve = account.windows.length ? Math.min(...account.windows.map(w => w.left)) : 0
    return [{profile, model:selected.model, effort:selected.effort, priority, reserve}]
  })
  return choices.sort((a,b) => b.priority-a.priority || b.reserve-a.reserve)[0]
}

export function continuesLocal(row: Turn | undefined, model: LocalModel) {
  return row?.state === 'done' && row.profile === 'ollama:' + model.name &&
    row.model === model.name && !!model.digest?.trim() && row.digest === model.digest
}

export function localThread(rows: Turn[], model: LocalModel, prompt: string) {
  const messages: {role:'user'|'assistant', content:string}[] = [{role:'user',content:prompt}]
  let size = prompt.length
  for (const row of rows.slice(-6).reverse()) {
    if (!continuesLocal(row, model)) break
    size += row.text.length + row.answer.length
    if (size > 30000) break
    messages.unshift({role:'user',content:row.text},{role:'assistant',content:row.answer})
  }
  return messages
}

export function channelKey(scope: string | undefined, chat: string) {
  return 'pult.channel:' + (scope ?? '') + ':' + chat
}
