import { tr } from '../i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, ArrowUp, Pencil, Plus, RotateCcw, Square, Undo2, X } from 'lucide-react'
import { transmit, useConversation, useStreams } from '../state/streams'
import { describe, lastSeen } from '../ipc/workspace'
import { Glass } from './Glass'
import type { Themes } from '../state/themes'
import { Activity } from './Activity'
import { Answer, Message } from './Message'
import { generation, ModelPicker } from './ModelPicker'
import type { Conversation, Profile, Project } from '../ipc/workspace'
import { available, useWorkspace } from '../state/workspace'
import { draftKey } from '../state/routing'
import type { Routing } from '../state/routing'
import { Handoff } from './Handoff'
import { recipient, Usage } from './Usage'
import type { Accounts } from './Usage'

type Props = Pick<Themes, 'theme' | 'glass' | 'effect'> & {
  chat: Conversation, project: Project, profiles: Profile[], accounts: Accounts, refresh: (profile: string) => void, guide: (profile: string) => void, routing: Routing,
  target: Profile | undefined, review: (p?: Profile) => void,
  openImport: (() => void) | undefined,
}

const noBundle = { scope: '', text: '', fresh: false, approval: null as string | null }

export function Chat({ theme, glass, effect, target, review, chat, project, profiles, accounts, routing, refresh, guide, openImport }: Props) {
  const { data, busy } = useWorkspace()
  const choices = profiles.filter(p => available(project, p))
  const { profile, current, back, changed } = routing.resolve(project, profiles)
  const account = profile && accounts[profile.id]
  const { rows, job, error: failure } = useConversation(chat, project.files)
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
  }, [rows, pending, answer, job?.steps, job?.preview])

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
      <select aria-label={tr("Recipient")} disabled={active || busy || loading || !choices.length}
        value={!changed && profile ? profile.id : ''} onChange={e => review(choices.find(p => p.id === e.target.value))}>
        {(!profile || changed) && <option value="" disabled>{tr("Select profile")}</option>}
        {choices.map(p => <option value={p.id} key={p.id} disabled={!accounts[p.id]?.ready}>
          {p.name}{p.id === project.pinned && tr(" · pinned")}{!accounts[p.id]?.ready && tr(" · unavailable")}
        </option>)}
      </select>
      <div className="min-w-0 flex-1">
        {profile ? <>
          {account?.login || account?.missingCli
            ? <button className="plain setup-link" onClick={() => guide(profile.id)}>{tr("Connect profile")}</button>
            : <Usage compact status={account} />}
          {changed ? <small className="warning">{tr("Sign-in changed. Select the recipient again.")}</small>
            : account?.ready && <small>{seen && !fresh ? tr("Resuming session") : tr("New session")}</small>}
        </> : <small className="warning">
          {choices.length ? tr("Profile unavailable. Select a recipient.") : tr("Enable the profile and grant it access to this project.")}
        </small>}
      </div>
      {back && <button className="plain return" disabled={active || busy || loading}
        onClick={() => review(back)} title={tr("Return to ") + back.name}><Undo2 />{tr("Go back")}</button>}
    </div>
    {chat.turns > 0 || pending ? <section className="archive" ref={log} aria-label={tr("Chat history")} onScroll={e => {
      const area = e.currentTarget
      follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 72
    }}>
      <div className="feed">
        {rows.map(t => <Message key={t.id} turn={t} name={profiles.find(p => p.id === t.profile)?.name ?? tr("Archived profile")} />)}
        {pending && <article>
          <div className="question">{pending}</div>
          {job.profile !== profile?.id && <small>{tr("Replying")} {profiles.find(p => p.id === job.profile)?.name}</small>}<div className="answer streaming">
            <Activity job={job} />
            {answer && <Answer text={answer} animate={effect !== 'classic' && effect !== 'none'} />}
          </div>
        </article>}
      </div>
    </section> : <div className="greeting">
      <h1>{tr("How can I help?")}</h1>
    </div>}
    <div className="dock">
      {(error || failure) && <p role="alert" className="warning">{error || failure}</p>}
      {account?.ready && !selection.allowed && <p className="warning">{tr("This option is unavailable. Select a model and reasoning effort.")}</p>}
      <div className="compose">
        {glass && <Glass theme={theme} placement={chat.turns || pending ? 'dock' : 'welcome'} />}
        {attachment && <div className="attachment">
          <div className="flex items-center justify-between">
            <small>{tr("Attachment for")} {account && recipient(account)}</small>
            <button className="icon ml-auto" aria-label={tr("Edit context")} title={tr("Edit context")} onClick={() => review(profile)}><Pencil /></button>
            <button disabled={active} className="icon" aria-label={tr("Remove context")} onClick={() => setBundle({ scope, text: '', fresh, approval: null })}><X /></button>
          </div>
          <textarea readOnly aria-label={tr("Context")} value={attachment} />
        </div>}
        <textarea ref={input} aria-label={tr("Message")} maxLength={32000} value={!profile || changed ? '' : text}
          placeholder={active ? tr("Write a follow-up") : tr("Ask anything")} rows={1}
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
          <button className="icon attach" title={tr("Chat context")} aria-label={tr("Context")} disabled={active || !!changed || !account?.ready || loading}
            onClick={() => review(profile)}><Plus />{newer > 0 && <span>{newer}</span>}</button>
          {!!seen && <button className="icon reset-session" title={fresh ? tr("Resume session") : tr("New session in this chat")}
            aria-label={tr("New session")} aria-pressed={fresh} disabled={active}
            onClick={() => setBundle({ scope, text: '', fresh: !fresh, approval: null })}><RotateCcw /></button>}
          <ModelPicker chat={chat} models={models} disabled={active} />
          {active ? <button className="send" aria-label={tr("Stop")} title={tr("Stop · Esc in the message field")} aria-keyshortcuts="Escape" onClick={stop}>
            <Square fill="currentColor" /></button> :
            <button className="send" aria-label={tr("Send")} title={tr("Send")} disabled={!canSend} onClick={() => void send()}><ArrowUp /></button>}
        </div>
      </div>
      {!chat.turns && !pending && openImport && <button className="plain import-inline" onClick={openImport}><ArrowDownToLine />{tr("Import history")}</button>}
    </div>
    {target && targetStatus && !active && !loading && <Handoff chat={chat} initial={target.id === profile?.id ? attachment : ''} target={target} status={targetStatus} project={project}
      switching={target.id !== profile?.id || !!changed} rows={rows} startFresh={target.id === profile?.id && fresh}
      close={() => review()} accept={accept} />}
  </div>
}
