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
      <strong>Рабочая копия Git</strong>
      <button className="plain ml-auto" type="button" disabled={busy || choosing} onClick={() => void connect()}>
        {choosing ? 'Выбор папки…' : project.folder ? 'Изменить' : 'Подключить папку'}
      </button>
      {project.folder && <button className="icon" type="button" aria-label="Отключить папку" title="Отключить папку"
        disabled={busy || choosing} onClick={() => { setError(''); void save({ type: 'unlinkRepository', project: project.id }) }}><Unlink /></button>}
    </div>
    {project.folder && <div className="truncate path" title={project.folder}>{project.folder}</div>}
    <small>Выберите корень репозитория для локальной сверки при передаче контекста. Привязка сохраняется сразу. Путь и файлы остаются на устройстве.</small>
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
    <p>После выбора папки Codex сможет читать и изменять текстовые файлы во всех чатах проекта. Для работы модели содержимое открытых файлов передаётся в выбранный аккаунт.</p>
    <p>Выберите папку без секретов. При смене или отключении папки начнётся новая сессия. История чатов останется в Pult.</p>
    <div className="flex items-center gap-2">
      <button type="button" disabled={busy || choosing} onClick={() => void connect()}>
        {choosing ? 'Выбор папки…' : project.files ? 'Сменить папку' : 'Выбрать папку'}
      </button>
      {project.files && <button className="plain" type="button" disabled={busy || choosing}
        onClick={() => { fail(''); void save({ type: 'unlinkFiles', project: project.id }) }}><Unlink />Отключить</button>}
    </div>
    {error && <p role="alert" className="warning">{error}</p>}
  </section>
}
