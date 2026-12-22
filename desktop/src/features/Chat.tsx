import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, ArrowUp, Pencil, Plus, RotateCcw, Square, Undo2, X } from 'lucide-react'
import { transmit, useConversation, useStreams } from '../state/streams'
import { describe, lastSeen } from '../ipc/workspace'
import { Answer, Message } from './Message'
import { generation, ModelPicker } from './ModelPicker'
import type { Conversation, Profile, Project } from '../ipc/workspace'
import { available, useWorkspace } from '../state/workspace'
import { draftKey } from '../state/routing'
import type { Routing } from '../state/routing'
import { Unified } from './Unified'
import type { Channels } from '../state/dispatch'
import { Handoff } from './Handoff'
import { recipient, Usage } from './Usage'
import type { Accounts } from './Usage'

type Props = {
  web: { selected: number, numbers: number[], open: (n: number) => Promise<boolean> }
  chat: Conversation, project: Project, profiles: Profile[], accounts: Accounts, refresh: (profile: string) => void, guide: (profile: string) => void, routing: Routing,
  target: Profile | undefined, review: (p?: Profile) => void,
  openImport: (() => void) | undefined,
}

const noBundle = { scope: '', text: '', fresh: false, approval: null as string | null }

function Waiting() {
  return <div className="waiting" role="status" aria-label="Готовится ответ">
    <i /><i /><i />
  </div>
}

export function Chat({ web, target, review, chat, project, profiles, accounts, routing, refresh, guide, openImport }: Props) {
  const { data, busy } = useWorkspace()
  const choices = profiles.filter(p => available(project, p))
  const { profile, current, back, changed } = routing.resolve(project, profiles)
  const account = profile && accounts[profile.id]
  const { rows, job, error: failure } = useConversation(chat)
  const modeKey = 'channel:' + chat.id
  const [mode, setMode] = useState<Channels | ''>(() => {
    const saved = localStorage.getItem(modeKey)
    if (!saved && project.webSlot && !project.restricted && !project.blocked.length &&
        !chat.turns && !project.pinned && !routing.drafts.has(draftKey(chat.id, current.id, current.identity))) return 'auto'
    return saved === 'website' ? 'auto' : saved === 'auto' || saved === 'local' ? saved : ''
  })
  function switchMode(channel: Channels | '') {
    setMode(channel)
    localStorage.setItem(modeKey,channel || 'cli')
  }
  const [locked, lock] = useState(false)
  const active = !!job
  const pending = job?.text
  const answer = job?.answer
  const [error, setError] = useState('')
  const [bundle, setBundle] = useState(noBundle)
  const log = useRef<HTMLElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const focusOnReady = useRef(true)
  const follow = useRef(true)
  const models = account?.models ?? []
  const selection = generation(chat, models)
  const seen = lastSeen(rows, current.id, current.identity)
  const key = draftKey(chat.id, current.id, current.identity)
  const rules = [project.policy, project.allowed, project.restricted, project.blocked, project.note, chat.task]
  const scope = JSON.stringify([key, rules, account?.version, seen])
  const [, redraw] = useState(0)
  const text = routing.drafts.get(key) ?? ''
  const attachment = bundle.scope === scope ? bundle.text : ''
  const fresh = bundle.scope === scope && bundle.fresh
  useEffect(() => {
    if (bundle.scope && (bundle.scope !== scope || !profile || changed)) setBundle(noBundle)
  }, [scope, profile, changed, bundle.scope])
  const newer = rows.filter(t => t.state === 'done' && t.id > (fresh ? 0 : seen)).length
  const targetStatus = target && accounts[target.id]
  const canSend = selection.allowed && !active && !busy && account?.ready && !changed && !!text.trim() && chat.turns === rows.length
  const loading = chat.turns !== rows.length && !error

  useEffect(() => {
    if (account?.ready && !changed) routing.track(project.id, current)
  }, [project.id, current.id, current.identity, account?.ready, changed])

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
    redraw(n => n + 1)
  }

  async function accept(context: string, startFresh: boolean, pin: boolean, stamp: string | null, revision: number) {
    if (!target || !targetStatus) return
    const nextKey = draftKey(chat.id, target.id, targetStatus.identity)
    const switching = target.id !== profile?.id || !!changed
    if (switching && !await routing.choose(project, target, pin)) return
    const nextScope = JSON.stringify([nextKey, rules, targetStatus.version, lastSeen(rows, target.id, targetStatus.identity)])
    let approval: string | null = null
    if (context.trim()) {
      try {
        approval = await invoke<string>('approve_context', { review: {
          project: project.id, chat: chat.id, profile: target.id, version: targetStatus.version,
          identity: targetStatus.identity, context, fresh: startFresh, stamp, revision,
        } })
      } catch (e) {
        useWorkspace.setState({ error: describe(e) })
        return
      }
    }
    switchMode('')
    setBundle({ text: approval ? context : '', fresh: startFresh, scope: nextScope, approval })
    setError('')
    review()
  }

  function stop() {
    if (job) void invoke('cancel_turn', { operation: job.operation }).catch(e => setError(describe(e)))
  }

  function send() {
    if (!selection.model || !canSend || useStreams.getState().jobs[chat.id] || !data || !account || !profile) return
    follow.current = true
    type('')
    setError('')
    setBundle(noBundle)
    void transmit({
      chat: chat.id, generation: { model: selection.model.id, effort: selection.effort },
      revision: data.revision, profile: profile.id, project: project.id, version: account.version,
      text, identity: account.identity, context: attachment, fresh, approval: attachment ? bundle.approval : null,
    }, rows, () => refresh(profile.id), () => {
      if (!routing.drafts.has(key)) type(text)
    })
  }

  return <div className={chat.turns || pending ? 'chat' : 'chat welcome'}>
    <div className="route">
      <select aria-label="Получатель" disabled={active || busy || loading || locked}
        value={mode || (!changed && profile ? profile.id : '')} onChange={e => {
          const id = e.target.value
          if (id === 'website') void web.open(web.selected)
          else if (id === 'auto' || id === 'local') {
            switchMode(id); setError(''); setBundle(noBundle)
          } else if (id.startsWith('web:')) void web.open(Number(id.slice(4)))
          else if (mode && id === profile?.id && !changed) switchMode('')
          else review(choices.find(p => p.id === id))
        }}>
        {(!profile || changed) && <option value="" disabled>Выберите профиль</option>}
        <option value="auto">Авто · все ИИ</option>
        <option value="local">Ollama · локально</option>
        <option value="website" disabled={project.restricted || !!project.blocked.length}>Codex Web · открыть чат</option>
        {choices.map(p => <option value={p.id} key={p.id} disabled={!accounts[p.id]?.ready}>
          {p.name}{p.id === project.pinned && ' · закреплён'}{!accounts[p.id]?.ready && ' · недоступен'}
        </option>)}
        <optgroup label="Codex Web · на сайте">
          {web.numbers.map(n => <option key={n} value={'web:' + n}>Codex Web · Web {n}</option>)}
        </optgroup>
      </select>
      <div className="min-w-0 flex-1">
        {mode ? <small>{mode === 'local' ? 'Только на этом компьютере' : ''}</small> : profile ? <>
          {account?.login || account?.missingCli
            ? <button className="plain setup-link" onClick={() => guide(profile.id)}>Подключить профиль</button>
            : <Usage compact status={account} />}
          {changed ? <small className="warning">Вход изменился. Выберите получателя заново.</small>
            : account?.ready && <small>{seen && !fresh ? 'Продолжение сессии' : 'Новая сессия'}</small>}
        </> : <small className="warning">
          {choices.length ? 'Профиль недоступен. Выберите получателя.' : 'Включите профиль и разрешите ему доступ к проекту.'}
        </small>}
      </div>
      {!mode && back && <button className="plain return" disabled={active || busy || loading}
        onClick={() => review(back)} title={'Вернуться в ' + back.name}><Undo2 />Вернуться</button>}
    </div>
    {chat.turns > 0 || pending ? <section className="archive" ref={log} aria-label="История чата" onScroll={e => {
      const area = e.currentTarget
      follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 72
    }}>
      <div className="feed">
        {rows.map(t => <Message key={t.id} turn={t} name={t.profile.startsWith('web:') ? 'Web ' + t.profile.slice(4) + ' · вручную' :
          t.profile.startsWith('ollama:') ? 'Ollama' : profiles.find(p => p.id === t.profile)?.name ?? 'Архивный профиль'} />)}
        {pending && <article aria-live="polite">
          <div className="question">{pending}</div>
          {job.profile !== profile?.id && <small>Отвечает {profiles.find(p => p.id === job.profile)?.name}</small>}<div className="answer streaming">{answer ? <Answer text={answer} /> : <Waiting />}</div>
        </article>}
      </div>
    </section> : <div className="greeting">
      <h1>Чем могу помочь?</h1>
    </div>}
    <div className="dock">
      {(error || failure) && <p role="alert" className="warning">{error || failure}</p>}
      {mode && active ? <div className="unified-working" role="status">
        <small>Готовится ответ…</small>
        <button className="send" aria-label="Остановить" onClick={stop}><Square fill="currentColor"/></button>
      </div> : mode ? <Unified key={mode} {...{mode,project,chat,profiles,accounts,rows,routing,refresh,web,locked,lock}}
        current={changed ? '' : current.id} /> : <>
      {account?.ready && !selection.allowed && <p className="warning">Этот вариант недоступен. Выберите модель и уровень рассуждения.</p>}
      <div className="compose">
        {attachment && <div className="attachment">
          <div className="flex items-center justify-between">
            <small>Вложение для {account && recipient(account)}</small>
            <button className="icon ml-auto" aria-label="Изменить контекст" title="Изменить контекст" onClick={() => review(profile)}><Pencil /></button>
            <button disabled={active} className="icon" aria-label="Убрать контекст" onClick={() => setBundle({ scope, text: '', fresh, approval: null })}><X /></button>
          </div>
          <textarea readOnly aria-label="Контекст" value={attachment} />
        </div>}
        <textarea ref={input} aria-label="Сообщение" maxLength={32000} value={!profile || changed ? '' : text}
          placeholder={active ? 'Напишите следующее сообщение' : 'Спросите что-нибудь'} rows={1}
          disabled={!profile || !!changed || !account?.identity} onChange={e => type(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.repeat && e.key === 'Escape') return
            if (e.key === 'Escape' && active && !document.querySelector('.popup, .side-search, dialog[open]')) {
              e.preventDefault()
              stop()
            }
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
          }} />
        <div className="editor-actions">
          <button className="icon attach" title="Контекст чата" aria-label="Контекст" disabled={active || !!changed || !account?.ready || loading}
            onClick={() => review(profile)}><Plus />{newer > 0 && <span>{newer}</span>}</button>
          {!!seen && <button className="icon reset-session" title={fresh ? 'Продолжить сессию' : 'Новая сессия в этом чате'}
            aria-label="Новая сессия" aria-pressed={fresh} disabled={active}
            onClick={() => setBundle({ scope, text: '', fresh: !fresh, approval: null })}><RotateCcw /></button>}
          <ModelPicker chat={chat} models={models} disabled={active} />
          {active ? <button className="send" aria-label="Остановить" title="Остановить · Esc в поле сообщения" aria-keyshortcuts="Escape" onClick={stop}>
            <Square fill="currentColor" /></button> :
            <button className="send" aria-label="Отправить" title="Отправить" disabled={!canSend} onClick={() => void send()}><ArrowUp /></button>}
        </div>
      </div>
      </>}
      {!chat.turns && !pending && openImport && <button className="plain import-inline" onClick={openImport}><ArrowDownToLine />Импортировать историю</button>}
    </div>
    {target && targetStatus && !active && !loading && <Handoff chat={chat} initial={target.id === profile?.id ? attachment : ''} target={target} status={targetStatus} project={project}
      switching={target.id !== profile?.id || !!changed} rows={rows} startFresh={target.id === profile?.id && fresh}
      close={() => review()} accept={accept} />}
  </div>
}
