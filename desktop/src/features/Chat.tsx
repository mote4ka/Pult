import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, ArrowUp, Plus, RotateCcw, Square, Undo2, X } from 'lucide-react'
import { describe, history } from '../ipc/workspace'
import { Answer, Message } from './Message'
import { generation, ModelPicker } from './ModelPicker'
import type { Conversation, Profile, Project, Turn } from '../ipc/workspace'
import { available, useWorkspace } from '../state/workspace'
import { draftKey } from '../state/routing'
import type { Routing } from '../state/routing'
import { Handoff } from './Handoff'
import { recipient, Usage } from './Usage'
import type { Accounts } from './Usage'

type Props = {
  chat: Conversation, project: Project, profiles: Profile[], accounts: Accounts, refresh: () => void, routing: Routing,
  active: boolean, setActive: (value: boolean) => void, openImport: (() => void) | undefined,
}

function Waiting() {
  return <div className="waiting" role="status" aria-label="Готовится ответ">
    <i /><i /><i />
  </div>
}

export function Chat({ chat, project, profiles, accounts, routing, refresh, active, setActive, openImport }: Props) {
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
  const input = useRef<HTMLTextAreaElement>(null)
  const focusOnReady = useRef(true)
  const follow = useRef(true)
  const models = account?.models ?? []
  const selection = generation(chat, models)
  const seen = account?.seen[chat.id] ?? 0
  const key = draftKey(chat.id, current.id, current.identity)
  const rules = [project.allowed, project.restricted, project.note]
  const scope = JSON.stringify([key, rules, account?.version, seen])
  const [draft, setDraft] = useState({ key, text: routing.drafts.get(key) ?? '' })
  const text = draft.key === key ? draft.text : routing.drafts.get(key) ?? ''
  const attachment = bundle.scope === scope ? bundle.text : ''
  const fresh = bundle.scope === scope && bundle.fresh
  const newer = rows.filter(t => t.state === 'done' && t.id > (fresh ? 0 : seen)).length
  const targetStatus = target && accounts[target.id]
  const canSend = selection.allowed && !active && !busy && account?.ready && !changed && !!text.trim()
  const loading = chat.turns !== rows.length && !error

  useEffect(() => {
    if (account?.ready && !changed) routing.track(project.id, current)
  }, [project.id, current.id, current.identity, account?.ready, changed])

  useEffect(() => {
    let open = true
    if (chat.turns > 0) {
      void history(chat.id).then(result => { if (open) setRows(result) })
        .catch(e => { if (open) setError(describe(e)) })
    }
    return () => { open = false }
  }, [chat.id, chat.turns])

  useEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [rows, pending, answer])

  useLayoutEffect(() => {
    const field = input.current
    if (!field) return
    field.style.height = 'auto'
    field.style.height = field.scrollHeight + 'px'
  }, [text, active])

  useEffect(() => {
    const field = input.current
    if (!field || field.disabled || !focusOnReady.current) return
    focusOnReady.current = false
    if (!document.querySelector('dialog[open], .popup, .side-search input:focus')) {
      field.focus({ preventScroll: true })
    }
  }, [active, account?.identity, profile?.id, changed])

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
    const nextKey = draftKey(chat.id, target.id, targetStatus.identity)
    const switching = target.id !== profile?.id || !!changed
    if (switching && !await routing.choose(project, target, pin)) return
    const nextScope = JSON.stringify([nextKey, rules, targetStatus.version, targetStatus.seen[chat.id] ?? 0])
    setBundle({ text: context, fresh: startFresh, scope: nextScope })
    setDraft({ key: nextKey, text: routing.drafts.get(nextKey) ?? '' })
    setError('')
    review()
  }

  async function send() {
    if (!selection.model || !canSend || op.current || !data || !account || !profile) return
    const operation = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('')
    follow.current = true
    focusOnReady.current = true
    op.current = operation
    setActive(true)
    setError('')
    setPending(text)
    setAnswer('')
    try {
      const stream = new Channel<string>()
      stream.onmessage = part => { if (op.current === operation) setAnswer(prev => prev + part) }
      await invoke('send_message', { stream, request: {
        chat: chat.id, generation: { model: selection.model.id, effort: selection.effort },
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

  return <div className={chat.turns || pending ? 'chat' : 'chat welcome'}>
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
    {chat.turns > 0 || pending ? <section className="archive" ref={log} aria-label="История чата" onScroll={e => {
      const area = e.currentTarget
      follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 72
    }}>
      <div className="feed">
        {rows.map(t => <Message key={t.id} turn={t} name={profiles.find(p => p.id === t.profile)?.name ?? 'Архивный профиль'} />)}
        {pending && <article aria-live="polite">
          <div className="question">{pending}</div><div className="answer">{answer ? <Answer text={answer} /> : <Waiting />}</div>
        </article>}
      </div>
    </section> : <div className="greeting">
      <h1>Чем могу помочь?</h1>
    </div>}
    <div className="dock">
      {error && <p role="alert" className="warning">{error}</p>}
      {account?.ready && !selection.allowed && <p className="warning">Этот вариант недоступен. Выберите модель и уровень рассуждения.</p>}
      <div className="compose">
        {attachment && <div className="attachment">
          <div className="flex items-center justify-between">
            <small>Вложение для {account && recipient(account)}</small>
            <button disabled={active} className="icon" aria-label="Убрать контекст" onClick={() => setBundle({ scope, text: '', fresh })}><X /></button>
          </div>
          <textarea disabled={active} aria-label="Контекст" value={attachment}
            onChange={e => setBundle({ scope, text: e.target.value, fresh })} maxLength={24000} />
        </div>}
        <textarea ref={input} aria-label="Сообщение" maxLength={32000} value={active || !profile || changed ? '' : text}
          placeholder={active ? '' : 'Спросите что-нибудь'} rows={1}
          disabled={active || !profile || !!changed || !account?.identity} onChange={e => type(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
          }} />
        <div className="editor-actions">
          <button className="icon attach" title="Контекст чата" aria-label="Контекст" disabled={active || !!changed || !account?.ready || loading}
            onClick={() => review(profile)}><Plus />{newer > 0 && <span>{newer}</span>}</button>
          {!!seen && <button className="icon reset-session" title={fresh ? 'Продолжить сессию' : 'Новая сессия в этом чате'}
            aria-label="Новая сессия" aria-pressed={fresh} disabled={active}
            onClick={() => setBundle({ scope, text: '', fresh: !fresh })}><RotateCcw /></button>}
          <ModelPicker chat={chat} models={models} disabled={active} />
          {active ? <button className="send" aria-label="Остановить" title="Остановить" onClick={() => void invoke('cancel_turn', { operation: op.current }).catch(e => setError(describe(e)))}>
            <Square fill="currentColor" /></button> :
            <button className="send" aria-label="Отправить" title="Отправить" disabled={!canSend} onClick={() => void send()}><ArrowUp /></button>}
        </div>
      </div>
      {!chat.turns && !pending && openImport && <button className="plain import-inline" onClick={openImport}><ArrowDownToLine />Импортировать историю</button>}
    </div>
    {target && targetStatus && <Handoff chatId={chat.id} target={target} status={targetStatus} project={project}
      switching={target.id !== profile?.id || !!changed} rows={rows} startFresh={target.id === profile?.id && fresh}
      close={() => review()} accept={accept} />}
  </div>
}
