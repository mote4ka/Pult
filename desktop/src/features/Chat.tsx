import { useEffect, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, ArrowUp, MessageSquare, Paperclip, Square, Undo2, X } from 'lucide-react'
import { describe, history } from '../ipc/workspace'
import type { Profile, Project, Turn } from '../ipc/workspace'
import { available, useWorkspace } from '../state/workspace'
import { draftKey } from '../state/routing'
import type { Routing } from '../state/routing'
import { Handoff } from './Handoff'
import { recipient, Usage } from './Usage'
import type { Accounts } from './Usage'

type Props = {
  project: Project, profiles: Profile[], accounts: Accounts, refresh: () => void, routing: Routing,
  active: boolean, setActive: (value: boolean) => void, openImport: (() => void) | undefined,
}

function Waiting() {
  return <div className="waiting" role="status" aria-label="Готовится ответ">
    <i /><i /><i />
  </div>
}

export function Chat({ project, profiles, accounts, routing, refresh, active, setActive, openImport }: Props) {
  const { data, load, busy, clearError } = useWorkspace()
  const choices = profiles.filter(p => available(project, p))
  const { profile, current, back, changed } = routing.resolve(project, profiles)
  const account = profile && accounts[profile.id]
  const [rows, setRows] = useState<Turn[]>([])
  const [error, setError] = useState('')
  const [target, setTarget] = useState<Profile>()
  const [bundle, setBundle] = useState({ scope: '', text: '', fresh: false })
  const [pending, setPending] = useState('')
  const [answer, setAnswer] = useState('')
  const op = useRef('')
  const log = useRef<HTMLElement>(null)
  const seen = account?.seen[project.id] ?? 0
  const key = draftKey(project.id, current.id, current.identity)
  const scope = JSON.stringify([key, data?.revision, account?.version, seen])
  const [draft, setDraft] = useState({ key, text: routing.drafts.get(key) ?? '' })
  const text = draft.key === key ? draft.text : routing.drafts.get(key) ?? ''
  const attachment = bundle.scope === scope ? bundle.text : ''
  const fresh = bundle.scope === scope && bundle.fresh
  const newer = rows.filter(t => t.state === 'done' && t.id > (fresh ? 0 : seen)).length
  const targetStatus = target && accounts[target.id]
  const canSend = !active && !busy && account?.ready && !changed && !!text.trim()
  const loading = project.turns !== rows.length && !error

  useEffect(() => {
    if (account?.ready && !changed) routing.track(project.id, current)
  }, [project.id, current.id, current.identity, account?.ready, changed])

  useEffect(() => {
    let open = true
    if (project.turns > 0) {
      void history(project.id).then(result => { if (open) setRows(result) })
        .catch(e => { if (open) setError(describe(e)) })
    }
    return () => { open = false }
  }, [project.id, project.turns])

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [rows, pending, answer])

  function type(value: string) {
    if (value) routing.drafts.set(key, value)
    else routing.drafts.delete(key)
    setDraft({ key, text: value })
  }

  function review(next?: Profile) {
    clearError()
    setTarget(next)
  }

  async function accept(context: string, startFresh: boolean, pin: boolean) {
    if (!target || !targetStatus) return
    const nextKey = draftKey(project.id, target.id, targetStatus.identity)
    const switching = target.id !== profile?.id || !!changed
    if (switching && !await routing.choose(project, target, pin)) return
    const revision = useWorkspace.getState().data?.revision
    const nextScope = JSON.stringify([nextKey, revision, targetStatus.version, targetStatus.seen[project.id] ?? 0])
    setBundle({ text: context, fresh: startFresh, scope: nextScope })
    setDraft({ key: nextKey, text: routing.drafts.get(nextKey) ?? '' })
    setError('')
    review()
  }

  async function send() {
    if (!canSend || op.current || !data || !account || !profile) return
    const operation = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('')
    op.current = operation
    setActive(true)
    setError('')
    setPending(text)
    setAnswer('')
    try {
      const stream = new Channel<string>()
      stream.onmessage = part => { if (op.current === operation) setAnswer(prev => prev + part) }
      await invoke('send_message', { stream, request: {
        operation, revision: data.revision, profile: profile.id, project: project.id, version: account.version,
        text, identity: account.identity, context: attachment, fresh,
      } })
      type('')
    } catch (e) {
      setError(describe(e))
    } finally {
      op.current = ''
      setBundle({ scope: '', text: '', fresh: false })
      await load()
      refresh()
      setPending('')
      setActive(false)
    }
  }

  return <div className="chat">
    <div className="route">
      <select aria-label="Получатель" disabled={active || busy || loading || !choices.length}
        value={!changed && profile ? profile.id : ''} onChange={e => review(choices.find(p => p.id === e.target.value))}>
        {(!profile || changed) && <option value="" disabled>Выберите профиль</option>}
        {choices.map(p => <option value={p.id} key={p.id} disabled={!accounts[p.id]?.ready}>
          {p.name}{p.id === project.pinned && ' · закреплён'}{!accounts[p.id]?.ready && ' · недоступен'}
        </option>)}
      </select>
      <div className="min-w-0 flex-1">
        {profile ? <>
          <Usage compact status={account} />
          {changed ? <small className="warning">Вход изменился. Выберите получателя заново.</small>
            : account?.ready && <small>{seen && !fresh ? 'Продолжение сессии' : 'Новая сессия'}</small>}
        </> : <small className="warning">
          {choices.length ? 'Профиль недоступен. Выберите получателя.' : 'Включите профиль и разрешите ему доступ к проекту.'}
        </small>}
      </div>
      {back && <button className="plain return" disabled={active || busy || loading}
        onClick={() => review(back)} title={'Вернуться в ' + back.name}><Undo2 />Вернуться</button>}
    </div>
    <section className="archive" ref={log} aria-label="История чата">
      {!project.turns && !pending && <div className="empty">
        <MessageSquare /><h2>История пока пуста</h2>
        <p>Задайте вопрос. При смене аккаунта вы сможете выбрать, какие сообщения передать.</p>
        {openImport && <button onClick={openImport}><ArrowDownToLine />Импортировать</button>}
      </div>}
      {rows.map(t => <article key={t.id}>
        <small>Вы · {new Date(t.created).toLocaleString('ru')}</small>
        <p>{t.text}</p>
        {t.context && <details><summary>Контекст</summary><p>{t.context}</p></details>}
        <b>{profiles.find(p => p.id === t.profile)?.name ?? 'Архивный профиль'}</b>
        <p>{t.answer}</p>
        {t.state !== 'done' && <p className="warning">{t.error || 'Неполный ответ'}</p>}
      </article>)}
      {pending && <article aria-live="polite">
        <small>Вы</small><p>{pending}</p><b>{profile?.name}</b>{answer ? <p>{answer}</p> : <Waiting />}
      </article>}
    </section>
    <div className="compose">
      {error && <p role="alert" className="warning">{error}</p>}
      {attachment && <div className="attachment">
        <div className="flex items-center justify-between">
          <small>Вложение для {account && recipient(account)}</small>
          <button disabled={active} className="icon" aria-label="Убрать контекст" onClick={() => setBundle({ scope, text: '', fresh })}><X /></button>
        </div>
        <textarea disabled={active} aria-label="Контекст" value={attachment}
          onChange={e => setBundle({ scope, text: e.target.value, fresh })} maxLength={24000} />
      </div>}
      <textarea aria-label="Сообщение" maxLength={32000} value={active || !profile || changed ? '' : text}
        placeholder={active ? '' : 'Сообщение · Shift + Enter для новой строки'}
        disabled={active || !profile || !!changed || !account?.identity} onChange={e => type(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
        }} />
      <div className="flex items-center gap-2 flex-wrap">
        {(project.note || rows.length > 0) && <button className="plain" disabled={active || !!changed || !account?.ready || loading}
          onClick={() => review(profile)}><Paperclip />Контекст{newer > 0 && ` · +${newer}`}</button>}
        {!!seen && <label className="flex items-center gap-2"><input type="checkbox" checked={fresh} disabled={active}
          onChange={e => setBundle({ scope, text: '', fresh: e.target.checked })} />Новая сессия</label>}
        {active ? <button className="ml-auto" onClick={() => void invoke('cancel_turn', { operation: op.current }).catch(e => setError(describe(e)))}>
          <Square />Остановить</button> :
          <button className="primary ml-auto" disabled={!canSend} onClick={() => void send()}><ArrowUp />Отправить</button>}
      </div>
    </div>
    {target && targetStatus && <Handoff target={target} status={targetStatus} project={project}
      switching={target.id !== profile?.id || !!changed} rows={rows} startFresh={target.id === profile?.id && fresh}
      close={() => review()} accept={accept} />}
  </div>
}
