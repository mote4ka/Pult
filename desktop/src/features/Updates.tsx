import { usePendingTeam } from '../state/team'
import { locale, statusText, tr } from '../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { ArrowDownToLine, RefreshCw } from 'lucide-react'
import { useAgents } from '../state/agents'
import { useConsultations } from '../state/consultations'
import { useStreams } from '../state/streams'
import { useWorkspace } from '../state/workspace'
import { ReleaseNotes } from './ReleaseNotes'
import { AppIcon } from './AppIcon'

export const localUpdates = /windows/i.test(navigator.userAgent)
type LocalBuild = { name: string, version: string, sha256: string, installer: boolean }

const interval = 6 * 60 * 60 * 1000
type AvailableUpdate = { version: string, blocked: string | null }
type Progress = { stage: 'download', percent: number } | { stage: 'verify' | 'backup' | 'install' | 'pickLocal' | 'confirmLocal' }
const label = (version: string) => version.replace('-beta.', tr(" · Beta "))
export const currentBuild = () => label(import.meta.env.VITE_PULT_VERSION)

export function useUpdates(automatic: boolean) {
  const [scheduled, schedule] = useState('')
  const [local, setLocal] = useState<LocalBuild>()
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const available = update?.version ?? null
  const locationError = update?.blocked ? statusText(update.blocked) : ''
  const [checked, setChecked] = useState<Date>()
  const [checking, setChecking] = useState(false)
  const [progress, setProgress] = useState<Progress>()
  const [error, setError] = useState('')
  const active = useRef(false)
  const last = useRef(0)
  const check = useCallback(async () => {
    if (active.current) return
    active.current = true
    last.current = Date.now()
    setChecking(true)
    setError('')
    try {
      setUpdate(await invoke<AvailableUpdate | null>('check_update'))
      setChecked(new Date())
    } catch (e) {
      setError(typeof e === 'string' ? statusText(e) : tr("Could not check for updates. Try again."))
    } finally {
      active.current = false
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    if (!automatic || !isTauri()) return
    function due() {
      if (!document.hidden && Date.now() - last.current >= interval) void check()
    }
    const initial = setTimeout(due, 8000)
    const timer = setInterval(due, 60_000)
    document.addEventListener('visibilitychange', due)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', due)
    }
  }, [automatic, check])

  async function install() {
    if (active.current || !available || locationError) return
    schedule('')
    active.current = true
    setError('')
    setProgress({ stage: 'download', percent: 0 })
    const progress = new Channel<Progress>()
    progress.onmessage = setProgress
    try {
      await invoke('install_update', { expectedVersion: available, progress })
    } catch (e) {
      setError(typeof e === 'string' ? statusText(e) : tr("Could not install the update. Try again."))
    } finally {
      progress.onmessage = () => {}
      active.current = false
      setProgress(undefined)
    }
  }
  async function localAction(build?: LocalBuild) {
    if (active.current) return
    active.current = true
    setError('')
    schedule('')
    setProgress({ stage: build ? 'confirmLocal' : 'pickLocal' })
    try {
      if (build) {
        await invoke('install_local_update', { sha256: build.sha256 })
      } else {
        schedule('')
        setLocal(undefined)
        const chosen = await invoke<LocalBuild | null>('pick_local_update')
        if (chosen) setLocal(chosen)
      }
    } catch (e) {
      setError(typeof e === 'string' ? statusText(e) : tr("Could not install the update. Try again."))
    } finally {
      active.current = false
      setProgress(undefined)
    }
  }
  const target = local?.sha256 || (!locationError && available) || ''
  return { scheduled: !!scheduled && scheduled === target, target, schedule, available, checking, checked, error, locationError, progress, check, install, local, localAction, setLocal }
}
export type Updates = ReturnType<typeof useUpdates>

function stageName(progress: Progress) {
  switch (progress.stage) {
    case 'pickLocal': return tr('Select a local build')
    case 'confirmLocal': return tr('Confirm the local update in the system dialog.')
    case 'download': return progress.percent ? tr("Downloaded {0}%", progress.percent) : tr("Downloading update…")
    case 'verify': return tr("Verifying package signature…")
    case 'backup': return tr("Creating backup…")
    case 'install': return tr("Installing update…")
  }
}

export function PendingUpdate({ updates, ready }: { updates: Updates, ready: () => boolean }) {
  const tasks = useAgents(s => s.tasks.length)
  const consulting = useConsultations(s => s.jobs.some(j => j.status === 'running'))
  const pendingTeam = usePendingTeam()
  const running = useStreams(s => Object.values(s.jobs).some(Boolean)) || pendingTeam || consulting
  const busy = useWorkspace(s => s.busy)
  useEffect(() => {
    if (!updates.scheduled || tasks || running || busy || updates.checking || updates.progress) return
    const timer = setTimeout(() => {
      if (!ready() || document.querySelector('.compose .attachment')) return
      updates.schedule('')
      if (updates.local) void updates.localAction(updates.local)
      else void updates.install()
    }, 750)
    return () => clearTimeout(timer)
  }, [updates, ready, tasks, running, busy])
  if (!updates.scheduled) return null
  return <div className="reminder" role="status">
    <strong>{tr('Update queued · Keep Pult open')} · {updates.local?.version ?? updates.available}</strong>
    <button onClick={() => updates.schedule('')}>{tr('Cancel')}</button>
  </div>
}

export function UpdatePanel({ updates, drafts, signingIn, canRestart }: {
  updates: Updates, drafts: boolean, signingIn: boolean, canRestart?: () => boolean,
}) {
  const [notes, show] = useState(false)
  const { available, checked, checking, progress, error, locationError, check, install, local, localAction } = updates
  const background = useAgents(s => s.tasks.length > 0)
  const consulting = useConsultations(s => s.jobs.some(j => j.status === 'running'))
  const pendingTeam = usePendingTeam()
  const running = useStreams(s => Object.values(s.jobs).some(Boolean)) || pendingTeam || consulting || background
  const busy = useWorkspace(s => s.busy)
  const blocked = running || signingIn || busy ? tr("Wait for active operations to finish.") :
    drafts || document.querySelector('.compose .attachment') ? tr("Save or clear unsaved drafts and remove attachments before installing.") : ''
  return <section className="update-panel">
    <div className="update-version">
      <AppIcon size={42} />
      <div><h4>Pult</h4><small>{tr("Version")} {currentBuild()}</small></div>
      <button className="plain" onClick={() => show(true)}>{tr("What's new")}</button>
      {notes && <ReleaseNotes close={() => show(false)} />}
      <button disabled={checking || !!progress} onClick={() => void check()}><RefreshCw />{tr("Check now")}</button>
    </div>
    <div role="status">
      <strong>{progress ? stageName(progress) : checking ? tr("Checking for updates…") :
        available ? tr("Available version ") + label(available) : error ? tr("Check incomplete") :
        checked ? tr("You're up to date") : tr("No checks yet")}</strong>
      {progress ? <progress aria-label={tr("Installing an update")} max={100}
        value={progress.stage === 'download' && progress.percent ? progress.percent : undefined} /> :
        checked && !checking && <small>{tr("Last checked ·")} {checked.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}</small>}
    </div>
    {updates.target && !progress && (running || updates.scheduled) && <button
      disabled={checking} onClick={() => updates.schedule(updates.scheduled ? '' : updates.target)}>
      {updates.scheduled ? tr('Cancel') : tr('Update after tasks finish')}</button>}
    {error && <p className="warning" role="alert">{error}</p>}
    {(localUpdates || local) && <div className="local-update">
      <h4>{tr('Local update')}</h4>
      <small>{tr('Choose a trusted Pult installer for an installed copy or a portable EXE for a portable copy. Publisher verification is unavailable for local builds.')}</small>
      <div className="flex items-center flex-wrap gap-2">
        <button disabled={checking || !!progress} onClick={() => void localAction()}>{tr('Select a local build')}</button>
        {local && <button className="plain" disabled={!!progress} onClick={() => updates.setLocal(undefined)}>{tr('Cancel')}</button>}
      </div>
      {local && <>
        <strong>{currentBuild()} → {local.version} · {local.name}</strong>
        <small className="break-all">SHA-256 · {local.sha256}</small>
        <small>{tr('Pult will check the selected file again, back up your database and restart.')}</small>
        {blocked && <p className="warning">{blocked}</p>}
        <button className="primary" disabled={!!blocked || checking || !!progress} onClick={() => {
          if (!canRestart || canRestart()) void localAction(local)
        }}><ArrowDownToLine />{tr('Update and restart')}</button>
      </>}
    </div>}
    {available && !local && !checking && !progress && (locationError ? <p className="warning" role="status">{locationError}</p> : <>
      <p>{tr("Pult will verify the signature, back up your data and restart after installation.")}</p>
      {blocked && <p className="warning">{blocked}</p>}
      <button className="primary" disabled={!!blocked} onClick={() => {
        if (canRestart && !canRestart()) return
        void install()
      }}><ArrowDownToLine />{tr("Install")}</button>
    </>)}
  </section>
}
