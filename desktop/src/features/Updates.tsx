import { locale, statusText, tr } from '../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { ArrowDownToLine, RefreshCw } from 'lucide-react'
import { useStreams } from '../state/streams'
import { useWorkspace } from '../state/workspace'
import mark from '../../mark.svg'

const interval = 6 * 60 * 60 * 1000
type AvailableUpdate = { version: string, blocked: string | null }
type Progress = { stage: 'download', percent: number } | { stage: 'verify' | 'backup' | 'install' }
const label = (version: string) => version.replace('-beta.', tr(" · Beta "))
export const currentBuild = () => label(import.meta.env.VITE_PULT_VERSION)

export function useUpdates(automatic: boolean) {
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
  return { available, checking, checked, error, locationError, progress, check, install }
}
export type Updates = ReturnType<typeof useUpdates>

function stageName(progress: Progress) {
  switch (progress.stage) {
    case 'download': return progress.percent ? tr("Downloaded {0}%", progress.percent) : tr("Downloading update…")
    case 'verify': return tr("Verifying package signature…")
    case 'backup': return tr("Creating backup…")
    case 'install': return tr("Installing update…")
  }
}

export function UpdatePanel({ updates, drafts, signingIn, canRestart }: {
  updates: Updates, drafts: boolean, signingIn: boolean, canRestart?: () => boolean,
}) {
  const { available, checked, checking, progress, error, locationError, check, install } = updates
  const running = useStreams(s => Object.values(s.jobs).some(Boolean))
  const busy = useWorkspace(s => s.busy)
  const blocked = running || signingIn || busy ? tr("Wait for active operations to finish.") :
    drafts || document.querySelector('.compose .attachment') ? tr("Save or clear unsaved drafts and remove attachments before installing.") : ''
  return <section className="update-panel">
    <div className="update-version">
      <img src={mark} width={42} height={42} alt="" />
      <div><h4>Pult</h4><small>{tr("Version")} {currentBuild()}</small></div>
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
    {error && <p className="warning" role="alert">{error}</p>}
    {available && !checking && !progress && (locationError ? <p className="warning" role="status">{locationError}</p> : <>
      <p>{tr("Pult will verify the signature, back up your data and restart after installation.")}</p>
      {blocked && <p className="warning">{blocked}</p>}
      <button className="primary" disabled={!!blocked} onClick={() => {
        if (canRestart && !canRestart()) return
        void install()
      }}><ArrowDownToLine />{tr("Install")}</button>
    </>)}
  </section>
}
