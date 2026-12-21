import { tr } from '../i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, ArrowUp, Pencil, Plus, RotateCcw, Square, Undo2, X } from 'lucide-react'
import { transmit, useConversation, useStreams } from '../state/streams'
import { describe, lastSeen } from '../ipc/workspace'
import { Glass } from './Glass'
import type { Themes } from '../state/themes'
import { Files, PickFiles } from './Attachments'
import { blankDraft, prepareFiles, type Draft } from '../state/attachments'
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

const noBundle = { scope: '', text: '', approval: null as string | null }

export function Chat({ theme, glass, effect, target, review, chat, project, profiles, accounts, routing, refresh, guide, openImport }: Props) {
  const { data, busy } = useWorkspace()
  const choices = profiles.filter(p => available(project, p))
  const { profile, current, back, changed } = routing.resolve(project, profiles)
  const account = profile && accounts[profile.id]
  const { rows, job, error: failure } = useConversation(chat, project.files)
  const active = !!job
  const pending = job?.operation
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
  const composerId = useMemo(() => crypto.randomUUID(), [key])
  const rules = [project.policy, project.allowed, project.restricted, project.blocked, project.note, chat.task]
  const scope = JSON.stringify([key, rules, account?.version, seen])
  const [, redraw] = useState(0)
  const draft = routing.drafts.get(key) ?? blankDraft
  const { text, files, fresh = false, saved = [], preparing, issue } = draft
  const attachEnabled = !!profile && !!account?.identity && !changed
  const incompatible = selection.model?.images === false && files.some(f => f.kind === 'image')
  const [dragging, setDragging] = useState(false)
  const attachment = bundle.scope === scope ? bundle.text : ''
  useEffect(() => {
    if (bundle.scope && (bundle.scope !== scope || !profile || changed)) setBundle(noBundle)
  }, [scope, profile, changed, bundle.scope])
  const newer = rows.filter(t => t.state === 'done' && t.id > (fresh ? 0 : seen)).length
  const targetStatus = target && accounts[target.id]
  const canSend = selection.allowed && !active && !busy && account?.ready && !changed && !draft.preparing && !incompatible && (!!text.trim() || !!files.length) && chat.turns === rows.length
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

  function updateDraft(patch: Partial<Draft>, destination = key) {
    const next = { ...(routing.drafts.get(destination) ?? blankDraft), ...patch }
    if (next.text || next.files.length || next.preparing || next.issue || next.fresh || next.saved?.length)
      routing.drafts.set(destination, next)
    else routing.drafts.delete(destination)
    if ('files' in patch || 'preparing' in patch || 'saved' in patch || destination !== key) routing.refreshDrafts(n => n + 1)
    else redraw(n => n + 1)
  }

  async function addFiles(selected: File[]) {
    const currentDraft = routing.drafts.get(key) ?? blankDraft
    if (!selected.length || currentDraft.preparing || !attachEnabled) return
    updateDraft({ preparing: true, issue: undefined })
    input.current?.focus()
    try {
      const prepared = await prepareFiles(currentDraft.files, selected)
      if (routing.drafts.get(key)?.preparing) updateDraft({ files: prepared, preparing: false })
    } catch (e) {
      if (routing.drafts.get(key)?.preparing) updateDraft({ issue: (e as Error).message, preparing: false })
    }
  }

  // A menu paste can finish after a profile change. Bind it to the original composer.
  useEffect(() => {
    const field = input.current
    if (!field || !attachEnabled) return
    const pasted = (event: Event) => void addFiles((event as CustomEvent<File[]>).detail)
    field.addEventListener('pult-files', pasted)
    return () => field.removeEventListener('pult-files', pasted)
  }, [key, attachEnabled])

  useEffect(() => {
    function preventNavigation(event: DragEvent) {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    window.addEventListener('dragover', preventNavigation)
    window.addEventListener('drop', preventNavigation)
    return () => {
      window.removeEventListener('dragover', preventNavigation)
      window.removeEventListener('drop', preventNavigation)
    }
  }, [])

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
    updateDraft({ fresh: startFresh }, nextKey)
    setBundle({ text: approval ? context : '', scope: nextScope, approval })
    setError('')
    review()
  }

  function stop() {
    if (job) void invoke('cancel_turn', { operation: job.operation }).catch(e => setError(describe(e)))
  }

  function switchDraft() {
    const [next, ...rest] = saved
    if (!next || preparing || active) return
    if (text || files.length) rest.push({ text, files, fresh })
    // Context approvals belong to one request. Never move them between drafts.
    setBundle(noBundle)
    updateDraft({ ...next, saved: rest, issue: undefined })
    input.current?.focus()
  }

  function send() {
    if (!selection.model || !canSend || useStreams.getState().jobs[chat.id] || !data || !account || !profile) return
    follow.current = true
    updateDraft({ text: '', files: [], fresh: false, issue: undefined })
    setError('')
    setBundle(noBundle)
    void transmit({
      chat: chat.id, generation: { model: selection.model.id, effort: selection.effort },
      revision: data.revision, profile: profile.id, project: project.id, version: account.version,
      ...(files.length ? { attachments: files } : {}),
      text, identity: account.identity, context: attachment, fresh, approval: attachment ? bundle.approval : null,
    }, rows, () => refresh(profile.id), () => {
      if (!useWorkspace.getState().data?.chats.some(c => c.id === chat.id)) return
      const currentDraft = routing.drafts.get(key)
      const rejected = { text, files, fresh }
      // The user may already be typing or preparing files for a follow-up.
      if (currentDraft && (currentDraft.text || currentDraft.files.length || currentDraft.preparing))
        updateDraft({ saved: [rejected, ...(currentDraft.saved ?? [])] })
      else updateDraft(rejected)
    })
  }

  return <div className={chat.turns || pending ? 'chat' : 'chat welcome'}
    onDragOver={e => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = attachEnabled && !preparing ? 'copy' : 'none'
      setDragging(attachEnabled && !preparing)
    }}
    onDragLeave={e => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false) }}
    onDrop={e => {
      setDragging(false)
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      void addFiles(Array.from(e.dataTransfer.files))
    }}>
    {dragging && <div className="file-drop">{tr('Drop files here')}</div>}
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
        {job && <article>
          <Files items={job.attachments} />
          {job.text && <div className="question">{job.text}</div>}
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
            <button disabled={active} className="icon" aria-label={tr("Remove context")} onClick={() => setBundle(noBundle)}><X /></button>
          </div>
          <textarea readOnly aria-label={tr("Context")} value={attachment} />
        </div>}
        {attachEnabled && <>
          {!!saved.length && <button className="plain" disabled={active || !!preparing} onClick={switchDraft}>
            <Undo2 />{tr("Switch draft ({0} saved)", saved.length)}
          </button>}
          <Files items={files} disabled={preparing} remove={index => updateDraft({ files: files.filter((_, n) => n !== index), issue: undefined })} />
          {preparing && <small role="status">{tr('Preparing files…')}</small>}
          {files.length > 0 && <small className="file-notice">{tr('Only extracted text is sent from documents. GIFs use the first frame.')}</small>}
          {issue && <div className="file-issue warning" role="alert">{issue}
            <button type="button" className="icon" aria-label={tr('Close')} onClick={() => updateDraft({ issue: undefined })}><X /></button>
          </div>}
          {incompatible && <small className="warning" role="alert">{tr('This model does not accept images.')}</small>}
        </>}
        <textarea ref={input} data-file-paste={composerId}
          onPaste={e => {
            if (!e.clipboardData.files?.length) return
            e.preventDefault()
            void addFiles(Array.from(e.clipboardData.files))
          }} aria-label={tr("Message")} maxLength={32000} value={!profile || changed ? '' : text}
          placeholder={active ? tr("Write a follow-up") : tr("Ask anything")} rows={1}
          disabled={!profile || !!changed || !account?.identity} onChange={e => updateDraft({ text: e.target.value })}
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
          <PickFiles key={key} add={addFiles} disabled={!attachEnabled || !!preparing} />
          {!!seen && <button className="icon reset-session" title={fresh ? tr("Resume session") : tr("New session in this chat")}
            aria-label={tr("New session")} aria-pressed={fresh} disabled={active}
            onClick={() => { setBundle(noBundle); updateDraft({ fresh: !fresh }) }}><RotateCcw /></button>}
          <ModelPicker chat={chat} models={models} disabled={active} />
          {active ? <button className="send" aria-label={tr("Stop")} title={tr("Stop · Esc in the message field")} aria-keyshortcuts="Escape" onClick={stop}>
            <Square fill="currentColor" /></button> :
            <button className="send" aria-label={tr("Send")} title={tr("Send")} disabled={!canSend} onClick={() => void send()}><ArrowUp /></button>}
        </div>
      </div>
      {!chat.turns && !pending && openImport && <button className="plain import-inline" onClick={openImport}><ArrowDownToLine />{tr("Import history")}</button>}
    </div>
    {target && targetStatus && !active && !loading && <Handoff chat={chat} initial={target.id === profile?.id ? attachment : ''} target={target} status={targetStatus} project={project}
      switching={target.id !== profile?.id || !!changed} rows={rows} startFresh={!!routing.drafts.get(draftKey(chat.id, target.id, targetStatus.identity))?.fresh}
      close={() => review()} accept={accept} />}
  </div>
}
