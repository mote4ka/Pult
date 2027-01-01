import { useRestoreTeam, orchestratedSend, resetTeam, sameWorker, teamBusy, teamPending, useOrchestrator, useTeams, stopTeam } from '../state/team'
import { TeamPanel, teamLabel } from './TeamPanel'
import { useVoiceInput } from './VoiceInput'
import { useSkillCompletion } from './SkillCompletion'
import { HelperPicker } from './HelperPicker'
import { helperName, useAssistant } from '../state/helpers'
import { eligiblePool, PoolPicker, usePool } from './AccountPool'
import { useNight, PendingNight } from './NightMode'
import { tr } from '../i18n'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, ArrowUp, Bot, Network, Moon, ListPlus, Paperclip, Plus, RotateCcw, Square, Undo2, UserRoundCheck, Workflow, X } from 'lucide-react'
import { canSteer, steer, transmit, useConversation, useStreams } from '../state/streams'
import { describe, lastDelivered, lastSeen } from '../ipc/workspace'
import { Glass } from './Glass'
import type { Themes } from '../state/themes'
import { Files, PickFiles } from './Attachments'
import { blankDraft, prepareFiles, type Draft } from '../state/attachments'
import { Activity } from './Activity'
import { AccessBadge, PermissionCard } from './AgentPermissions'
import { DraftIndicator } from './Drafts'
import { Answer, Message } from './Message'
import { generation, ModelPicker, useChatSpeed } from './ModelPicker'
import type { Conversation, Profile, Project } from '../ipc/workspace'
import { available, useWorkspace } from '../state/workspace'
import { draftKey } from '../state/routing'
import type { Routing } from '../state/routing'
import { MessageQueue } from './MessageQueue'
import { Consultations } from './Consultations'
import { useConsultations } from '../state/consultations'
import { accountIndicators, Subagents, SubagentToggle, useDelegation } from './Subagents'
import { AfterTasks } from './AfterTasks'
import { sameRecipient, type Dependency } from '../state/messageQueue'
import { Handoff, hasInterruptedText, type HandoffSelection } from './Handoff'
import { imminent, type Forecasts } from './forecast'
import { stopAgent, useAgents } from '../state/agents'
import { AccountSuggestion } from './AccountTools'
import { WindowMeter } from './WindowMeter'
import { Usage, quotaSummary, shouldOfferReauthentication } from './Usage'
import type { Accounts } from './Usage'

type Props = Pick<Themes, 'theme' | 'glass' | 'effect'> & {
  chat: Conversation, project: Project, profiles: Profile[], accounts: Accounts, refresh: (profile: string) => void, guide: (profile: string) => void, routing: Routing,
  target: Profile | undefined, review: (p?: Profile, recover?: number) => void, recover?: number,
  secondary?: boolean, background: boolean, forecasts: Forecasts, transfer?: string, manageDrafts: () => void, openPermissions: () => void,
  openImport: (() => void) | undefined,
  actions?: (query: string) => void,
}

const noBundle = { scope: '', text: '', fresh: false, approval: null as string | null, selection: undefined as HandoffSelection | undefined }

function AccountChange({ from, to }: { from: string, to: string }) {
  return <div className="account-change" role="note"><UserRoundCheck />
    <span>{tr('Account changed from {0} to {1}.', from, to)}</span>
  </div>
}

export function Chat({ actions, secondary, background, forecasts, openPermissions, theme, glass, effect, manageDrafts, target, review, transfer, recover, chat, project, profiles, accounts, routing, refresh, guide, openImport }: Props) {
  const { data, busy } = useWorkspace()
  const choices = profiles.filter(p => available(project, p))
  const { profile, current, back, changed, from } = routing.resolve(project, profiles, chat)
  const account = profile && accounts[profile.id]
  const { rows, job, error: failure } = useConversation(chat, project.files, project.policy)
  const service = useAgents(s => s.tasks.find(t => t.chat === chat.id))
  const detached = service && !job
  const restoringTeam=useRestoreTeam(chat.id,project.id,data?.draftScope,draftKey)
  const teamJob = useTeams(s => s.jobs[chat.id])
  const teaming = teamBusy(teamJob)
  const active = !!job || !!service || teaming
  const pending = job?.operation
  const answer = job?.answer
  const [error, setError] = useState('')
  const [bundle, setBundle] = useState(noBundle)
  const accountName = (id: string) => profiles.find(p => p.id === id)?.name ?? tr("Archived profile")
  const log = useRef<HTMLElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const focusOnReady = useRef(!secondary)
  const follow = useRef(true)
  const models = account?.models ?? []
  const selection = generation(chat, models)
  const seen = lastSeen(rows, current.id, current.identity)
  const lastReply = seen ? rows.find(t => t.id === seen) : undefined
  const last = rows.at(-1)
  const interrupted = last && last.state !== 'done' &&
    (hasInterruptedText(last) || last.context || last.attachments?.length) ? last : undefined
  // A verified choice can come from recovery, a recommendation, or a reopened tab.
  // Keep the marker until history contains the first turn from the new account.
  const nextProfile = job?.profile ?? (!changed && profile ? profile.id : undefined)
  const previousProfile = from || ((job || chat.recipient?.id === last?.profile) ? last?.profile : undefined)
  const pendingSwitch = previousProfile && nextProfile && previousProfile !== nextProfile
    ? <AccountChange from={accountName(previousProfile)} to={accountName(nextProfile)} /> : null
  const recoveryChoices = choices.filter(p => p.id !== current.id && !project.blocked.includes(p.id) &&
    accounts[p.id]?.ready && accounts[p.id]?.identity && accounts[p.id]?.identity !== current.identity)
  const key = draftKey(chat.id, current.id, current.identity)
  const [panel, showPanel] = useState('')
  const [unsent, setUnsent] = useState<{key:string,text:string,context:string}>()
  const [extra, setExtra] = useState<{key:string,text:string}>()
  const consultScope = JSON.stringify([data?.draftScope,project.id,key])
  const [teamPanel, showTeam] = useState('')
  const settings = useOrchestrator(consultScope,current.id)
  const orchestrating = settings.enabled
  const awaitingPatch = teamPending(teamJob) && !teaming
  const team = teamJob?.input.scope === consultScope && profile && !changed ? teamJob : undefined
  useEffect(() => {
    if (teamJob && !team && !teamPending(teamJob)) resetTeam(teamJob)
  }, [team, teamJob])
  const teamPermission = team?.permission ?? (team && team.operation===job?.operation ? job.permission ?? undefined : undefined)
  const scopedConsultations = useConsultations(s => s.jobs).filter(j => j.scope === consultScope)
  const consultations = scopedConsultations.length
  const agents = profile && account?.identity === current.identity && !changed && !project.blocked.includes(current.id)
    ? accountIndicators(!job || job.operation===team?.operation ? team : undefined, scopedConsultations, (id,identity) =>
        accounts[id]?.identity === identity && !project.blocked.includes(id) ? choices.find(p=>p.id===id)?.name : undefined)
    : []
  useEffect(() => { if (!target || target.id !== profile?.id) setExtra(undefined) }, [target,profile])
  const delegation = useDelegation(consultScope)
  const subagents = !orchestrating && delegation.selected
  const [helperPanel, showHelper] = useState('')
  const assistant = useAssistant(consultScope,models)
  const linked = !!project.files && !project.blocked.includes(current.id)
  const helper = !orchestrating && linked && !changed ? assistant.helper : undefined
  const helperLabel = !orchestrating && linked && profile && !changed && assistant.choice
    ? (helper ? helperName(helper) : tr('Unavailable for this chat')) : undefined
  const helperTitle = [tr('Assistant'), helperLabel, active && tr('For the next request')].filter(Boolean).join(' · ')
  const shortHelper = helper?.provider === 'codex'
    ? helper.model.replace(/^gpt-(\d+(?:\.\d+)?)-(.+)$/i, (_, version, name: string) =>
      version + ' ' + name[0]!.toUpperCase() + name.slice(1).replaceAll('-', ' '))
    : helper?.provider === 'ollama' ? helper.model.name : helper?.provider === 'cloud' ? helper.model : helperLabel
  const agentsTitle = tr('Subagents are on for this chat and use extra quota from this account.')
  const nightTitle = tr('Background request · one continuation after quota reset within 12 h')
  const nightReady = useNight(s => s.enabled && s.online)
  const waiting = useNight(s=>s.entries.find(entry=>entry.chat===chat.id))
  const [armed, arm] = useState('')
  const overnight = !orchestrating && nightReady && !waiting && armed === consultScope
  useEffect(() => {
    if (armed && !overnight) arm('')
  }, [armed, overnight])
  const speed = useChatSpeed(key, selection.model)
  const composerId = useMemo(() => crypto.randomUUID(), [key])
  const rules = [project.policy, project.allowed, project.restricted, project.blocked, project.note, chat.task]
  const scope = JSON.stringify([key, rules, account?.version, seen])
  const sourceBlocked = project.blocked.includes(current.id)
  const pool = usePool(JSON.stringify([scope, selection.model?.id, selection.effort, speed.tier]),
    eligiblePool(sourceBlocked ? [] : recoveryChoices, accounts, selection.model?.id, selection.effort, speed.tier))
  useEffect(() => { if (!overnight) pool.reset() }, [overnight])
  const [, redraw] = useState(0)
  const draft = routing.drafts.get(key) ?? blankDraft
  const { text, files, preparing, issue, saved = [] } = draft
  const sending = !!job?.steering
  const attachEnabled = !!profile && !!account?.identity && !changed
  const voice = useVoiceInput(input, consultScope, !attachEnabled || sending, next => updateDraft({ text: next }))
  const hasImages = files.some(f => f.kind === 'image')
  // Follow-ups go to the model that started this turn, even after picking the next one.
  const inputModel = job ? models.find(m => m.id === job.model) : selection.model
  const incompatible = inputModel?.images === false && hasImages
  const unavailable = !profile || !!changed || !account?.ready || !selection.allowed || incompatible
  const runningLow = forecasts[current.id]?.some(f => imminent(f, Date.now() / 1000))
  const remaining = Math.min(100, ...(account?.windows.map(w => w.left) ?? []))
  const [dragging, setDragging] = useState(false)
  const attachment = bundle.scope === scope ? bundle.text : ''
  const fresh = bundle.scope === scope ? bundle.fresh : !!draft.fresh
  useEffect(() => {
    if (bundle.scope && (bundle.scope !== scope || !profile || changed)) setBundle(noBundle)
  }, [scope, profile, changed, bundle.scope])
  const delivered = lastDelivered(rows, current.id, current.identity)
  const newer = rows.filter(t => (t.state === 'done' || (t === last && hasInterruptedText(t))) && t.id > delivered).length
  const targetStatus = target && accounts[target.id]
  const hasInput = !!text.trim() || !!files.length
  const shortcut = actions && !files.length && !preparing && !sending && !busy
    ? /^\/(actions|build|test)$/i.exec(text.trim())?.[1]?.toLowerCase() : undefined
  const skills = useSkillCompletion(input, attachEnabled && !sending && !shortcut ? current.id : undefined,
    consultScope, text, next => updateDraft({text: next}))
  const queues = routing.book.queues
  const queue = queues.chats.get(chat.id)
  const route = { chat: chat.id, project: project.id, profile: current.id, identity: current.identity }
  const same = !!profile && !changed && !!account?.identity && account.identity === current.identity &&
    (!queue || sameRecipient(queue, route))
  const canQueue = !voice.locked && !restoringTeam && !orchestrating && !teamPending(teamJob) && !overnight && !shortcut && !queues.loadingFailed && !preparing && hasInput && same && !detached && !fresh && !attachment &&
    (!job || (!job.ending && !job.steering && job.profile === current.id && job.identity === current.identity)) &&
    !(hasImages && selection.model?.images === false)
  const loading = chat.turns !== rows.length && !error
  const teamIdle = !active && !busy && !loading && !queue && !waiting && !overnight && linked
  const teamAccountsMatch = team && [team.input.leader,...(team.involved ?? team.tasks.map(t=>t.slot)).map(slot=>team.input.members[slot-1]!)].every(m =>
    choices.some(p=>p.id===m.profile) && !project.blocked.includes(m.profile) &&
    accounts[m.profile]?.identity===m.identity && accounts[m.profile]?.version===m.version)
  const canPlan = !restoringTeam && teamIdle && !!account?.ready && !!selection.allowed && !changed
  const poolChanged = orchestrating && (!linked || settings.members.some(m=>!pool.options.some(o=>sameWorker(m,o))))
  const teamInput = {
    scope:consultScope, chat:chat.id, members:settings.members, mode:settings.mode, agentLimits:settings.agentLimits,
    leader:{profile:current.id,identity:current.identity,version:account?.version ?? ''},
    generation:{model:selection.model?.id ?? '',effort:selection.effort,serviceTier:speed.tier},
  }
  const canSend = !voice.locked && !restoringTeam && !awaitingPatch && (!teaming || (job && team?.phase!=='running' && !team?.permission && !team?.stopping)) &&
    (!!shortcut || (!overnight || pool.ready) && !detached && !busy && !changed && !preparing && !incompatible && hasInput && (job
      ? canSteer(job, profile?.id, account?.identity)
      : selection.allowed && account?.ready && chat.turns === rows.length && (!orchestrating || canPlan && !poolChanged)))

  useEffect(() => {
    if (account?.ready && !changed) routing.track(chat.id, current, from)
  }, [chat.id, current.id, current.identity, account?.ready, changed, from])

  useEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [rows, pending, answer, job?.steps, job?.preview, job?.additions, from, nextProfile, attachment])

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

  function updateDraft(patch: Partial<Draft>) {
    const next = { ...(routing.drafts.get(key) ?? blankDraft), ...patch }
    if ('text' in patch) next.restored = false
    routing.book.put(key, next)
    redraw(n => n + 1)
  }

  async function addFiles(selected: File[]) {
    const currentDraft = routing.drafts.get(key) ?? blankDraft
    if (!selected.length || currentDraft.preparing || !attachEnabled || sending) return
    const token = crypto.randomUUID()
    updateDraft({ preparing: token, issue: undefined })
    input.current?.focus()
    try {
      const prepared = await prepareFiles(currentDraft.files, selected)
      routing.book.finishFiles(token, { files: prepared })
    } catch (e) {
      routing.book.finishFiles(token, { issue: (e as Error).message })
    }
  }

  // A menu paste can finish after a profile change. Bind it to the original composer.
  useEffect(() => {
    const field = input.current
    if (!field || !attachEnabled) return
    const pasted = (event: Event) => void addFiles((event as CustomEvent<File[]>).detail)
    field.addEventListener('pult-files', pasted)
    return () => field.removeEventListener('pult-files', pasted)
  }, [key, attachEnabled, sending])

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

  async function accept(context: string, startFresh: boolean, pin: boolean, stamp: string | null, revision: number, selection: HandoffSelection) {
    if (!target || !targetStatus) return
    const nextKey = draftKey(chat.id, target.id, targetStatus.identity)
    const switching = target.id !== profile?.id || !!changed
    if (switching) {
      follow.current = true
      if (!await routing.choose(project, chat, target, pin)) return
    }
    const nextScope = JSON.stringify([nextKey, rules, targetStatus.version, lastSeen(rows, target.id, targetStatus.identity)])
    let approval: string | null = null
    if (context.trim()) {
      try {
        approval = await invoke<string>('approve_context', { review: {
          project: project.id, chat: chat.id, profile: target.id, version: targetStatus.version,
          identity: targetStatus.identity, context, shared: selection.sources, fresh: startFresh, stamp, revision,
        } })
      } catch (e) {
        useWorkspace.setState({ error: describe(e) })
        return
      }
    }
    setBundle({ text: approval ? context : '', fresh: startFresh, scope: nextScope, approval, selection })
    setError('')
    review()
  }

  function enqueue(after: Dependency[] = []) {
    if (!canQueue || useStreams.getState().jobs[chat.id]?.operation !== job?.operation
        || routing.drafts.get(key) !== draft || !queues.add(route, job?.operation ?? null, text, files, after, subagents, helper)) return
    updateDraft({ text: '', files: [], issue: undefined })
    input.current?.focus()
  }

  function stop() {
    if (teaming && teamJob) { void stopTeam(teamJob); return }
    queues.pause(chat.id, 'interrupted')
    if (detached) { void stopAgent(service.operation); return }
    if (job) void invoke('cancel_turn', { operation: job.operation }).catch(e => setError(describe(e)))
  }

  function switchDraft() {
    const [next, ...rest] = saved
    if (!next || preparing || active || sending || voice.locked) return
    if (text || files.length) rest.push({ text, files, fresh })
    setBundle(noBundle)
    setUnsent(undefined)
    updateDraft({ ...next, saved: rest, issue: undefined })
    input.current?.focus()
  }

  function send() {
    if (voice.locked) return
    if (shortcut && actions) {
      actions(shortcut === 'actions' ? '' : shortcut)
      updateDraft({ text: '' })
      return
    }
    if (!canSend || !data || !account || !profile) return
    follow.current = true
    if (job) {
      setError('')
      steer(chat.id, job, text, files, () => {
        if (routing.drafts.get(key) === draft) updateDraft({ text: '', files: [], issue: undefined })
      })
      input.current?.focus()
      return
    }
    if (!selection.model || useStreams.getState().jobs[chat.id]) return
    if (teamPending(useTeams.getState().jobs[chat.id])) return
    if (team) resetTeam(team)
    const delivered = routing.book.take(key)
    setUnsent(undefined)
    setError('')
    setBundle(noBundle)
    arm('')
    void transmit({
      personal: true,
      ...(helper ? {helper} : {}),
      ...(subagents ? {subagents:true} : {}),
      chat: chat.id, generation: { model: selection.model.id, effort: selection.effort, serviceTier: speed.tier },
      revision: data.revision, profile: profile.id, project: project.id, version: account.version,
      ...(files.length ? { attachments: files } : {}),
      text, identity: account.identity, context: attachment, fresh, approval: attachment ? bundle.approval : null,
    }, rows, () => refresh(profile.id), () => {
      if (!useWorkspace.getState().data?.chats.some(c => c.id === chat.id)) return
      const currentDraft = routing.drafts.get(key)
      const rejected = { text, files, fresh }
      if (currentDraft && (currentDraft.text || currentDraft.files.length || currentDraft.preparing)) {
        updateDraft({ saved: [rejected, ...(currentDraft.saved ?? [])] })
      } else {
        updateDraft(rejected)
        // A preflight failure consumes the one-time grant. Offer the text for a new review.
        setUnsent({key:scope,text,context:attachment})
      }
    }, undefined, delivered, !orchestrating && (background || overnight), undefined, overnight,
      overnight && pool.enabled ? pool.selected : undefined,
      orchestrating ? orchestratedSend(teamInput,refresh) : undefined)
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
          {p.name}{p.id === project.pinned && tr(" · pinned")} · {quotaSummary(accounts[p.id])}{!accounts[p.id]?.ready && tr(" · unavailable")}
        </option>)}
      </select>
      <div className="min-w-0 flex-1">
        {profile ? <>
          {account?.login || account?.missingCli
            ? <button className="plain setup-link" onClick={() => guide(profile.id)}>{tr("Connect profile")}</button>
            : <Usage compact status={account} />}
          {shouldOfferReauthentication(account) &&
            <button type="button" className="plain setup-link" onClick={() => guide(profile.id)}>{tr("Sign in again")}</button>}
          {changed ? <small className="warning">{tr("Sign-in changed. Select the recipient again.")}</small>
            : account?.ready && <small>{seen && !fresh ? tr("Resuming session") : tr("New session")}</small>}
        </> : <small className="warning">
          {choices.length ? tr("Profile unavailable. Select a recipient.") : tr("Enable the profile and grant it access to this project.")}
        </small>}
      </div>
      {(job?.background || service || (!active && !orchestrating && background)) && <small className="agent-mode">{service?.cancelled ? tr('Stopping…') : detached ? tr('Running separately') : tr('Background mode')}</small>}
      {project.files && data?.permissions && <AccessBadge policy={data.permissions} project={project.id} open={openPermissions} />}
      {back && <button className="plain return" disabled={active || busy || loading}
        onClick={() => review(back)} title={tr("Return to ") + back.name}><Undo2 />{tr("Go back")}</button>}
    </div>
    {detached && <div className="account-suggestion" role="status">{service.running
      ? tr('An agent is working in a separate process. The saved reply will appear here when it finishes.')
      : tr('This chat is queued in a separate process.')}</div>}
    {!active && !target && (!profile || account) && (unavailable || remaining <= 20 || runningLow) &&
      <AccountSuggestion {...{ project, profiles, accounts, chat, current, forecasts, rows }}
        review={p => review(p, attachment ? undefined : interrupted?.id)}
        disabled={busy || loading || !!preparing} images={hasImages} compare={!unavailable}
        above={unavailable || runningLow ? 0 : remaining} />}
    <div className="conversation-body">
    {chat.turns > 0 || pending ? <section className="archive" ref={log} aria-label={tr("Chat history")} onScroll={e => {
      const area = e.currentTarget
      follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 72
    }}>
      <div className="feed">
        {rows.map((t, i) => <Fragment key={t.id}>
          {i > 0 && rows[i - 1]!.profile !== t.profile &&
            <AccountChange from={accountName(rows[i - 1]!.profile)} to={accountName(t.profile)} />}
          <Message project={project.id} turn={t} name={accountName(t.profile)} running={service?.turn === t.id} />
        </Fragment>)}
        {interrupted && !active && !attachment &&
          <div className="resume-request">
            <RotateCcw aria-hidden="true" />
            <div>
              <strong>{tr('Reply interrupted')} · {accountName(interrupted.profile)}</strong>
              <small>{tr('Check any file changes before continuing.')}</small>
            </div>
            {profile && !changed && !project.blocked.includes(profile.id) &&
            <button type="button" className="plain" disabled={busy || loading || !account?.ready}
              onClick={() => review(profile, interrupted.id)}>
              {tr('Review interrupted request for {0}', profile.name)}
            </button>}
            {recoveryChoices.length > 0 && <select aria-label={tr('Continue with another account')}
              disabled={busy || loading || !!preparing} value="" onChange={e => {
                const alternate = recoveryChoices.find(p => p.id === e.target.value)
                if (alternate) review(alternate,interrupted.id)
              }}>
              <option value="" disabled>{tr('Continue with another account')}</option>
              {recoveryChoices.map(p => <option key={p.id} value={p.id}>{p.name} · {quotaSummary(accounts[p.id])}</option>)}
            </select>}
            {!recoveryChoices.length && (!profile || changed || !account?.ready || project.blocked.includes(profile.id)) &&
              <small>{tr('No eligible account. Check sign-in, limits and project access.')}</small>}
          </div>}
        {pendingSwitch}
        {job && <article>
          <Files items={job.attachments} />
          {job.text && <div className="question">{job.text}</div>}
          {job.profile !== profile?.id && <small>{tr("Replying")} {profiles.find(p => p.id === job.profile)?.name}</small>}<div className="answer streaming">
            <Activity job={job} />
            {answer && <Answer project={project.id} text={answer} animate={effect !== 'classic' && effect !== 'none'} />}
          </div>
        </article>}
      </div>
    </section> : <div className="greeting">
      <h1>{tr("How can I help?")}</h1>
      {pendingSwitch}
    </div>}
      {(agents.length > 0 || !!job?.subagents?.length) && <Subagents key={consultScope}
        agents={job?.subagents ?? []} operation={job?.operation} profile={accountName(job?.profile ?? current.id)} accounts={agents}
        open={type=>type==='team' ? showTeam(consultScope) : showPanel(consultScope)}/>}
    </div>
    <div className="dock">
      {!team && teamJob?.error && teamPending(teamJob) && <small className="warning">{teamJob.error}</small>}
      {teamJob && !team && !teaming && teamPending(teamJob) &&
        <button type="button" className="plain team-status" onClick={()=>resetTeam(teamJob)}>
          <Workflow/>{tr('Discard the previous account’s team plan and patches')}
        </button>}
      {team && <button className="plain team-status" type="button" onClick={()=>showTeam(consultScope)}>
        <Workflow/><span>{teamPermission ? tr('Permission requested') : teamLabel(team)}
          {!!team.round && team.round>1 && ' · '+tr('Round {0}',team.round)}
          {team.phase==='running' && agents.filter(a=>a.account==='team' && a.status==='running').map(a=>' · '+a.name)}
          {awaitingPatch && ' · '+tr('Review changes')}
        </span>
      </button>}
      {team && teamPermission && teamPanel!==consultScope && <PermissionCard local={team.phase==='checking'} prompt={teamPermission} operation={team.operation}
        key={teamPermission.id} profile={accountName(team.input.members[(team.permissionSlot ?? 0)-1]?.profile ?? current.id)} project={project.name}/>}
      {poolChanged && !active && !awaitingPatch && <button className="plain warning" onClick={()=>showTeam(consultScope)}>
        {tr('The pool changed. Review the accounts before sending.')}
      </button>}
      {job?.permission && !teamPermission && <PermissionCard key={job.permission.id} prompt={job.permission} operation={job.operation}
        project={project.name} profile={accountName(job.profile)} />}
      {(error || job?.steerError || failure) && <p role="alert" className="warning">{error || job?.steerError || failure}</p>}
      {account?.ready && !selection.allowed && <p className="warning">{tr("This option is unavailable. Select a model and reasoning effort.")}</p>}
      {queue && <MessageQueue key={key} q={queue} queues={queues} recipient={accountName(queue.profile)}
        same={same} ready={!busy && !detached && !job?.ending && !!account?.ready && selection.allowed && !attachment && !fresh}
        operation={pending} saving={routing.book.enabled} />}
      <div className="compose">
        {glass && <Glass theme={theme} placement={chat.turns || pending ? 'dock' : 'welcome'} />}
        {attachment && <div className="attachment">
          <button className="plain" title={tr("Edit context")} onClick={() => review(profile)}><Paperclip />{tr("Shared context")}</button>
          <button className="icon" title={tr("Remove context")} aria-label={tr("Remove context")} onClick={() => setBundle({ ...noBundle, scope, fresh })}><X /></button>
        </div>}
        {attachEnabled && <>
          {!!saved.length && <button className="plain" disabled={voice.locked || active || sending || !!preparing} onClick={switchDraft}>
            <Undo2 />{tr("Switch draft ({0} saved)", saved.length)}
          </button>}
          {draft.restored && <small className="file-notice">{tr('Draft text restored. Check files and shared context before sending.')}</small>}
          <Files items={files} disabled={!!preparing || sending} remove={index => updateDraft({ files: files.filter((_, n) => n !== index), issue: undefined })} />
          {preparing && <small role="status">{tr('Preparing files…')}</small>}
          {files.length > 0 && <small className="file-notice">{tr('Only extracted text is sent from documents. GIFs use the first frame.')}</small>}
          {issue && <div className="file-issue warning" role="alert">{issue}
            <button type="button" className="icon" aria-label={tr('Close')} onClick={() => updateDraft({ issue: undefined })}><X /></button>
          </div>}
          {incompatible && <small className="warning" role="alert">{tr('This model does not accept images.')}</small>}
        </>}
        {(orchestrating || helperLabel || overnight || subagents) && <div className="composer-modes">
          {orchestrating && <button type="button" className="plain assistant-mode" aria-label={tr('Orchestrator')} aria-pressed onClick={()=>showTeam(consultScope)}
            title={settings.members.map(m=>accountName(m.profile)).join(', ')}>
            <Workflow aria-hidden/><strong>{tr('Orchestrator')} · {settings.members.length}{settings.mode==='shared' && ' · '+tr('Shared folder')}</strong>
          </button>}
          {helperLabel && <button type="button" className="plain assistant-mode" onClick={()=>showHelper(consultScope)}
            title={helperTitle} aria-label={helperTitle}>
            <Bot aria-hidden="true" /><span className="mode-caption">{tr('Assistant')}</span>
            <strong className="truncate">{shortHelper}</strong>
          </button>}
          {subagents && <span tabIndex={0} onContextMenu={delegation.changeLimit} title={agentsTitle + '\n' + delegation.limitHint} aria-label={agentsTitle} role="note">
            <Network aria-hidden="true" /><span>{tr('Subagents')}</span>
          </span>}
          {overnight && <span title={pool.enabled ? tr('Account pool') : nightTitle} aria-label={pool.enabled ? tr('Account pool') : nightTitle} role="note">
            <Moon aria-hidden="true" /><span>{tr('Night mode')}</span>
          </span>}
        </div>}
        {overnight && <PoolPicker pool={pool} first={accountName(current.id)} blocked={sourceBlocked}/>}
        {waiting && <PendingNight entry={waiting}/>}
        {voice.panel}
        {skills.list}
        <textarea ref={input} {...skills.props} data-file-paste={composerId}
          onPaste={e => {
            if (!e.clipboardData.files?.length) return
            e.preventDefault()
            void addFiles(Array.from(e.clipboardData.files))
          }} aria-label={tr("Message")} maxLength={32000} value={!profile || changed || (current.identity && !account?.identity) ? '' : text}
          placeholder={detached || job?.queued || team?.phase==='running' || awaitingPatch ? tr('Draft for later') : active ? tr("Write a follow-up") : tr("Ask anything")} rows={1} readOnly={sending || voice.locked}
          disabled={!profile || !!changed || !account?.identity} onChange={e => { updateDraft({ text: e.target.value }); skills.inspect(e.currentTarget) }}
          onKeyDown={e => {
            if (voice.locked || e.nativeEvent.isComposing || skills.keyDown(e) || e.repeat) return
            if (e.key === 'Escape' && active && !document.querySelector('.popup, .side-search, dialog[open]')) {
              e.preventDefault()
              stop()
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (!shortcut && job && (e.ctrlKey || e.metaKey)) enqueue()
              else send()
            }
          }} />
        <div className="editor-actions">
          <button className="icon attach" title={tr("Chat context")} aria-label={tr("Context")} disabled={active || !!changed || !account?.ready || loading}
            onClick={() => review(profile)}><Plus />{newer > 0 && <span>{newer}</span>}</button>
          <PickFiles key={key} add={addFiles} disabled={!attachEnabled || !!preparing || sending} />

          {!!seen && <button className="icon reset-session" title={fresh ? tr("Resume session") : tr("New session in this chat")}
            aria-label={tr("New session")} aria-pressed={fresh} disabled={active}
            onClick={() => setBundle({ ...noBundle, scope, fresh: !fresh })}><RotateCcw /></button>}
          {!changed && !fresh && lastReply && <WindowMeter usage={lastReply.contextInfo?.window} />}
          {attachEnabled && <DraftIndicator book={routing.book} draftKey={key} draft={draft} open={manageDrafts} />}
          <ModelPicker speed={speed} chat={chat} models={models} disabled={!!changed || teaming} nextRequest={active}
            verifier={{name:helperLabel, open:()=>showHelper(consultScope)}}
            delegation={!orchestrating && <SubagentToggle {...delegation} disabled={!attachEnabled} />}
            orchestrator={attachEnabled ? { active:orchestrating, count:settings.members.length,
              pending:consultations, open:()=>showTeam(consultScope) } : undefined} />
          {nightReady && !orchestrating && !awaitingPatch && !active && !waiting && <button className="icon subagent-toggle" type="button"
            disabled={!attachEnabled} aria-pressed={overnight} title={tr('Night mode for the next request')}
            aria-label={tr('Night mode for the next request')} onClick={()=>arm(overnight ? '' : consultScope)}><Moon /></button>}

          <AfterTasks key={'after:' + key} chat={chat.id} project={project.id} disabled={!canQueue} enqueue={enqueue} />
          {job && !orchestrating && <button type="button" className="plain enqueue" disabled={!canQueue} onClick={() => enqueue()}
            title={tr('Send after this reply · Ctrl+Enter')} aria-keyshortcuts="Control+Enter Meta+Enter">
            <ListPlus />{tr('Add to queue')}</button>}
          {voice.button}
          {active && teamJob?.phase!=='applying' && <button className="send" aria-label={tr("Stop")} title={tr("Stop · Esc in the message field")} aria-keyshortcuts="Escape" onClick={stop}>
            <Square fill="currentColor" /></button>}
          {(!active || hasInput) && <button className="send" aria-label={tr("Send")} aria-busy={sending}
            title={active ? tr('Send a follow-up now') : tr('Send')} disabled={!canSend} onClick={send}><ArrowUp /></button>}
        </div>
      </div>
      {!chat.turns && !pending && openImport && <button className="plain import-inline" onClick={openImport}><ArrowDownToLine />{tr("Import history")}</button>}
    </div>
    {helperPanel === consultScope && profile && !changed && <HelperPicker key={consultScope}
      scope={consultScope} models={models} main={selection.model?.label ?? chat.model ?? ''}
      linked={linked} close={()=>showHelper('')} />}
    {teamPanel === consultScope && profile && account && data && !changed && <TeamPanel key={consultScope}
      accounts={accounts} input={teamInput} permission={teamPermission} options={pool.options} team={team} name={accountName} project={project.name} close={()=>showTeam('')}
      policy={data.permissions} projectId={project.id} settings={settings} linked={linked} consultations={consultations} consult={()=>{showTeam('');showPanel(consultScope)}}
      ready={canPlan} canApply={teamIdle && !!teamAccountsMatch}/>}
    {panel === consultScope && profile && data && !changed && <Consultations key={consultScope}
      chat={chat.id} scope={consultScope} project={project} revision={data.revision} profiles={choices} accounts={accounts}
      draft={text} parent={profile} ready={!active && !busy && !loading && !!account?.ready}
      refresh={refresh} close={() => showPanel('')} share={text => {
        showPanel('')
        setExtra({key:consultScope,text})
        review(profile)
      }} />}
    {target && targetStatus && !active && !loading && <Handoff chat={chat}
      unsentContext={unsent?.key === scope && unsent.text === text && !changed && !!profile && !attachment && failure
        ? unsent.context : undefined}
      profiles={choices} accounts={accounts} recover={recover} localText={transfer} initial={target.id === profile?.id ? [attachment,extra?.key === consultScope && extra.text].filter(Boolean).join('\n\n') : ''}
      initialSelection={!extra && target.id === profile?.id && attachment ? bundle.selection : undefined} target={target} status={targetStatus} project={project}
      switching={target.id !== profile?.id || !!changed} rows={rows} startFresh={target.id === profile?.id && fresh}
      close={() => review()} accept={accept} />}
  </div>
}
