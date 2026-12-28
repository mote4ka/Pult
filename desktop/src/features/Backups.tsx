import { usePendingTeam } from '../state/team'
import { locale, tr } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { useAgents } from '../state/agents'
import { useStreams } from '../state/streams'

type Backup = { id: string, created: number, bytes: number }

function label(copy: Backup) {
  const date = new Date(copy.created).toLocaleString(locale)
  return tr("{0} · {1} KiB · {2}", date, Math.ceil(copy.bytes / 1024), copy.id.slice(0, 6))
}

export function Backups({ pending, setPending, drafts }: {
  pending: boolean, setPending: (busy: boolean) => void, drafts: boolean,
}) {
  const revision = useWorkspace(s => s.data?.revision)
  const service = useAgents(s => s.tasks.length > 0)
  const pendingTeam = usePendingTeam()
  const running = useStreams(s => Object.values(s.jobs).some(Boolean)) || pendingTeam || service
  const [copies, setCopies] = useState<Backup[]>([])
  const [selected, select] = useState('')
  const [review, setReview] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const chosen = copies.find(c => c.id === selected)

  async function run(action: 'list_backups' | 'backup_workspace' | 'restore_workspace') {
    if (pending) return
    setMessage('')
    setError('')
    setPending(true)
    setReview(false)
    try {
      if (action === 'restore_workspace') {
        if (!chosen || running || drafts || revision === undefined) return
        await invoke(action, { id: chosen.id, revision })
        window.location.reload()
      } else {
        const list = await invoke<Backup[]>(action)
        setCopies(list)
        select(list[0]?.id ?? '')
        if (action === 'backup_workspace') setMessage(tr("Backup saved and verified."))
      }
    } catch (e) {
      setError(describe(e))
    } finally {
      setPending(false)
    }
  }

  const requested = useRef(false)
  useEffect(() => {
    if (requested.current) return
    requested.current = true
    void run('list_backups')
  }, [])

  return <div className="backups">
    <p>{tr("Pult saves unencrypted chats, projects and profile lists on this device. Backups exclude Codex sign-ins, drafts and project files.")}</p>
    <button className="plain" disabled={pending || running} onClick={() => void run('backup_workspace')}>{tr("Create backup")}</button>
    {copies.length > 0 && <>
      <label htmlFor="backup-select">{tr("Saved backups")}</label>
      <select id="backup-select" disabled={pending} value={selected} onChange={e => {
        select(e.target.value)
        setReview(false)
        setMessage('')
        setError('')
      }}>
        {copies.map(copy => <option key={copy.id} value={copy.id}>{label(copy)}</option>)}
      </select>
      {drafts ? <p>{tr("Send or clear drafts in all chats before restoring.")}</p> :
        review && chosen ? <>
          <p>{tr("Replace the current database with the backup from {0}? Pult will back up the current database first, then reload the window. Your next message will start a new Codex session.", label(chosen))}</p>
          <div className="flex items-center justify-end gap-2">
            <button className="plain" disabled={pending} onClick={() => setReview(false)}>{tr("Cancel")}</button>
            <button className="primary" disabled={pending || running} onClick={() => void run('restore_workspace')}>{tr("Replace database")}</button>
          </div>
        </> : <button className="plain" disabled={pending || running} onClick={() => setReview(true)}>{tr("Restore…")}</button>}
    </>}
    {running && <p>{tr("Wait for all replies to finish.")}</p>}
    {error && <p className="warning" role="alert">{error}</p>}
    {(pending || message) && <p role="status">{pending ? tr("Checking data…") : message}</p>}
  </div>
}
