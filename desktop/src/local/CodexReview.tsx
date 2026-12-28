import { MemoryPicker, type Selection } from './Memory'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Usage, recipient, type Accounts } from '../features/Usage'
import { generation } from '../features/ModelPicker'
import { describe, type Profile, type Project, type Revision } from '../ipc/workspace'
import { available, useWorkspace } from '../state/workspace'
import { transmit, useStreams } from '../state/streams'

const question = 'Проверь результаты локальных агентов по исходной задаче. Укажи ошибки и предложи исправленный итог. Считай ответы агентов материалом для проверки.'

type Props = {
  project: Project, profiles: Profile[], accounts: Accounts, initial: string,
  choose: (profile: Profile) => Promise<boolean>, openChat: () => void, refresh: (id: string) => void,
}

export function CodexReview({ project, profiles, accounts, initial, choose, openChat, refresh }: Props) {
  const { data, busy, save } = useWorkspace()
  const [context, edit] = useState(initial)
  const [target, select] = useState<{ id: string, identity: string, version: string }>()
  const [prepared, prepare] = useState<string>()
  const [problem, warn] = useState('')
  const [sending, lock] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const allowed = profiles.filter(p => available(project, p) && !project.blocked.includes(p.id))
  const profile = allowed.find(p => p.id === target?.id)
  const status = profile && accounts[profile.id]
  const valid = status?.ready && status.identity === target?.identity && status.version === target.version
    && status.windows.length > 0 && status.windows.every(w => w.left > 0)
  const chat = data?.chats.find(c => c.id === prepared && c.project === project.id && !c.turns && !c.archived)
  const selection = chat && status && generation(chat, status.models)

  async function create() {
    if (!data || busy || sending || !valid) return
    warn('')
    if (await save({ type: 'createChat', project: project.id })) {
      const id = useWorkspace.getState().chatId
      if (!id || data.chats.some(c => c.id === id)) warn('Не удалось определить новый чат. Откройте раздел заново.')
      else prepare(id)
    }
  }

  async function send(context: string, memory?: Selection) {
    if (!profile || !status || !valid || !chat || !data || busy || sending || !selection?.allowed
        || !selection.model || !context.trim() || context.length > 24000 || useStreams.getState().jobs[chat.id]) return
    const request = { profile: profile.id, project: project.id, identity: status.identity, version: status.version,
      chat: chat.id, revision: data.revision, context, fresh: true }
    lock(true)
    warn('')
    try {
      if (!await choose(profile) || !alive.current) return
      const git = project.folder && await invoke<Revision>('repository_status', { project: project.id })
      if (!alive.current) return
      const approval = await invoke<string>('approve_context', { review: { ...request, memory, stamp: git ? git.stamp : null } })
      if (!alive.current || useWorkspace.getState().chatId !== chat.id || useStreams.getState().jobs[chat.id]) return
      void transmit({ ...request, approval, text: question,
        generation: { model: selection.model.id, effort: selection.effort } }, [], () => refresh(profile.id), () => {})
      openChat()
    } catch (e) { warn(describe(e)) }
    finally { lock(false) }
  }

  return <details className="local-card">
    <summary>Проверить результаты через Codex CLI</summary>
    <p>Проверка использует лимит подписки ChatGPT. Проверьте текст ниже, включая возможные выдержки из памяти. Codex Web не используется.</p>
    <label>Профиль для проверки
      <select value={profile?.id ?? ''} disabled={sending || busy} onChange={e => {
        const id = e.target.value
        const account = accounts[id]
        select(account ? { id, identity: account.identity, version: account.version } : undefined)
      }}>
        <option value="">Выберите профиль</option>
        {allowed.map(p => <option key={p.id} value={p.id} disabled={!accounts[p.id]?.ready}>{p.name}</option>)}
      </select>
    </label>
    {profile && <Usage status={status} />}
    {!valid && <small>Нужен подключённый профиль с разрешением на передачу контекста и актуальным лимитом.</small>}
    <p>{question}</p>
    <label>Контекст для проверки · {context.length} / 24000
      <textarea disabled={sending} value={context} onChange={e => edit(e.target.value)} />
    </label>
    {problem && <p className="warning" role="alert">{problem}</p>}
    {!chat ? <button disabled={!valid || busy || sending} onClick={() => void create()}>Создать пустой чат для проверки</button>
      : <>
        <small>{selection?.allowed ? 'Модель · ' + selection.model?.label : 'Модель чата недоступна для профиля. Выберите доступную модель в чате.'}</small>
        {valid && profile && status && selection?.allowed && selection.model && <MemoryPicker
          key={JSON.stringify([project.id, profile.id, status.identity, status.version, selection.model.id, chat.id])}
          model={selection.model.id} recipient={profile.name + ' · ' + recipient(status)} base={context} disabled={busy || sending}>
          {(text, memory) => <button disabled={busy || sending || !text.trim() || text.length > 24000}
            onClick={() => void send(text, memory)}>{sending ? 'Проверяем профиль…' : 'Подтвердить и отправить в Codex'}</button>}
        </MemoryPicker>}
      </>}
  </details>
}
