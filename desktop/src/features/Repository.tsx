import { tr } from '../i18n'
import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { FolderGit2, Unlink } from 'lucide-react'
import type { Project, Snapshot } from '../ipc/workspace'
import { describe, workingFolders } from '../ipc/workspace'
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
  const paths = workingFolders(project)
  async function change(action: 'replace' | 'append' | number) {
    if (!data || busy || choosing) return
    choose(true)
    fail('')
    try {
      const args = { project: project.id, revision: data.revision }
      const result = typeof action === 'number'
        ? await invoke<Snapshot>('detach_folder', { ...args, slot: action })
        : await invoke<Snapshot | null>('link_files', { ...args, append: action === 'append' })
      if (result) publish(result)
    } catch (e) { fail(describe(e)) }
    finally { choose(false) }
  }
  return <section className="work-folder">
    <strong>{project.name}</strong>
    {paths.map((path, i) => <div key={path} className="flex items-center gap-2">
      <p className="file-path min-w-0 grow">{i + 1} · {path}</p>
      {paths.length > 1 && <button className="icon" type="button" disabled={busy || choosing}
        aria-label={tr("Disconnect folder") + ' ' + path} title={tr("Disconnect folder")}
        onClick={() => void change(i + 1)}><Unlink /></button>}
    </div>)}
    <p>{tr("You can select several folders at once. The first is the default.")}</p>
    <p>{paths.length ? tr("Added folders use this project's permissions. Replacing the list resets permissions to the defaults.") :
      tr("Linking a folder applies the default agent permissions. Tools may run programs and send their output to the chosen account. Review Agent permissions in Settings first.")}</p>
    <p>{tr("Choose a folder without secrets. Changing or disconnecting the folder starts a new session. Chat history stays in Pult.")}</p>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={busy || choosing} onClick={() => void change(paths.length ? 'append' : 'replace')}>
        {choosing ? tr("Choosing folder…") : paths.length ? tr("Add folders") : tr("Choose folder")}
      </button>
      {paths.length > 0 && <>
        <button className="plain" type="button" disabled={busy || choosing} onClick={() => void change('replace')}>
          {paths.length > 1 ? tr("Replace all") : tr("Change folder")}
        </button>
        <button className="plain" type="button" disabled={busy || choosing}
          onClick={() => { fail(''); void save({ type: 'unlinkFiles', project: project.id }) }}><Unlink />
          {paths.length > 1 ? tr("Disconnect all folders") : tr("Disconnect")}
        </button>
      </>}
    </div>
    {error && <p role="alert" className="warning">{error}</p>}
  </section>
}
