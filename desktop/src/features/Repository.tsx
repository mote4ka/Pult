import { tr } from '../i18n'
import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { FolderGit2, Unlink } from 'lucide-react'
import type { Project, Snapshot } from '../ipc/workspace'
import { describe } from '../ipc/workspace'
import { publish, useWorkspace } from '../state/workspace'

export function Repository({ project }: { project: Project }) {
  const { busy, save, data } = useWorkspace()
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  async function connect() {
    if (!data || busy || choosing) return
    setError('')
    setChoosing(true)
    try {
      const result = await invoke<Snapshot | null>('link_repository', { project: project.id, revision: data.revision })
      if (result) publish(result)
    } catch (e) { setError(describe(e)) }
    finally { setChoosing(false) }
  }
  return <section className="repository">
    <div className="flex items-center gap-2">
      <FolderGit2 />
      <strong>{tr("Git working tree")}</strong>
      <button className="plain ml-auto" type="button" disabled={busy || choosing} onClick={() => void connect()}>
        {choosing ? tr("Choosing folder…") : project.folder ? tr("Edit") : tr("Connect folder")}
      </button>
      {project.folder && <button className="icon" type="button" aria-label={tr("Disconnect folder")} title={tr("Disconnect folder")}
        disabled={busy || choosing} onClick={() => { setError(''); void save({ type: 'unlinkRepository', project: project.id }) }}><Unlink /></button>}
    </div>
    {project.folder && <div className="truncate path" title={project.folder}>{project.folder}</div>}
    <small>{tr("Choose the repository root for local checks during handoff. The link is saved immediately. The path and files stay on this device.")}</small>
    {error && <p role="alert" className="warning">{error}</p>}
  </section>
}

export function WorkFolder({ project }: { project: Project }) {
  const { busy, save, data } = useWorkspace()
  const [choosing, choose] = useState(false)
  const [error, fail] = useState('')
  async function connect() {
    if (!data || busy || choosing) return
    choose(true)
    fail('')
    try {
      const result = await invoke<Snapshot | null>('link_files', { project: project.id, revision: data.revision })
      if (result) publish(result)
    } catch (e) { fail(describe(e)) }
    finally { choose(false) }
  }
  return <section className="work-folder">
    <strong>{project.name}</strong>
    {project.files && <p className="file-path">{project.files}</p>}
    <p>{tr("Linking a folder applies the default agent permissions. Tools may run programs and send their output to the chosen account. Review Agent permissions in Settings first.")}</p>
    <p>{tr("Choose a folder without secrets. Changing or disconnecting the folder starts a new session. Chat history stays in Pult.")}</p>
    <div className="flex items-center gap-2">
      <button type="button" disabled={busy || choosing} onClick={() => void connect()}>
        {choosing ? tr("Choosing folder…") : project.files ? tr("Change folder") : tr("Choose folder")}
      </button>
      {project.files && <button className="plain" type="button" disabled={busy || choosing}
        onClick={() => { fail(''); void save({ type: 'unlinkFiles', project: project.id }) }}><Unlink />{tr("Disconnect")}</button>}
    </div>
    {error && <p role="alert" className="warning">{error}</p>}
  </section>
}
