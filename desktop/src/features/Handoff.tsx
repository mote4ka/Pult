import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe, lastSeen } from '../ipc/workspace'
import { ArrowRight, GitBranch, X } from 'lucide-react'
import type { Conversation, Profile, Project, Revision, Turn } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { Usage } from './Usage'
import type { Status } from './Usage'

type Props = {
  chat: Conversation, initial: string, project: Project, target: Profile, status: Status, rows: Turn[], switching: boolean,
  startFresh: boolean, close: () => void,
  accept: (context: string, fresh: boolean, pin: boolean, stamp: string | null, revision: number) => Promise<void>,
}

const pair = (row: Turn) => `Вы: ${row.text}\nОтвет: ${row.answer}`
const max = 24000

export function Handoff({ chat, initial, project, target, status, rows, switching, startFresh, close, accept }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const { busy: saving, error, data, clearError } = useWorkspace()
  const [revision] = useState(data!.revision)
  const [recipient] = useState({ identity: status.identity, version: status.version })
  const drift = !status.ready || status.identity !== recipient.identity || status.version !== recipient.version
  const [confirming, setConfirming] = useState(false)
  const [git, setGit] = useState<Revision>()
  const [problem, setProblem] = useState('')
  const [verify, retry] = useState(0)
  const [includeGit, setGitIncluded] = useState(false)
  const [includeTask, setTask] = useState(false)
  const allowed = !project.blocked.includes(target.id)
  const busy = saving || confirming
  const seen = lastSeen(rows, target.id, status.identity)
  const task = [['Цель', chat.task.goal], ['Решения и ограничения', chat.task.decisions], ['Следующий шаг', chat.task.next]]
    .filter(([, value]) => value?.trim()).map(([label, value]) => label + '\n' + value).join('\n\n')
  const gitText = git && `Git · ${git.branch} · ${git.head} · Изменено файлов ${git.changes}`
  useEffect(() => {
    if (!project.folder || !allowed) return
    let cancelled = false
    setGit(undefined)
    setProblem('')
    void invoke<Revision>('repository_status', { project: project.id })
      .then(result => { if (!cancelled) setGit(result) })
      .catch(e => { if (!cancelled) setProblem(describe(e)) })
    return () => { cancelled = true }
  }, [project.id, project.folder, allowed, verify])
  async function confirm(text: string) {
    setConfirming(true)
    try { await accept(text, fresh, pin, git?.stamp ?? null, revision) }
    finally { setConfirming(false) }
  }
  const completed = rows.filter(t => t.state === 'done')
  function recent(fresh: boolean) {
    const ids: number[] = []
    let size = 0
    for (const t of completed.slice().reverse()) {
      if (!fresh && t.id <= seen) break
      size += pair(t).length + (ids.length ? 2 : 0)
      if (size > max) break
      ids.push(t.id)
    }
    return ids
  }
  const [fresh, setFresh] = useState(startFresh)
  const [selected, select] = useState(() => recent(startFresh))
  const [note, setNote] = useState(false)
  const [pin, setPin] = useState(false)
  const [edited, edit] = useState<string | null>(initial || null)
  const preview = !allowed ? '' : edited ?? [note ? project.note : '', includeTask ? task : '', includeGit ? gitText : '', ...completed.filter(t => selected.includes(t.id)).map(pair)]
    .filter(Boolean).join('\n\n')
  const over = preview.length > max
  useEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={box} className="handoff" aria-labelledby="handoff-title"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="truncate" id="handoff-title">{switching ? 'Перейти в ' : 'Контекст для '}{target.name}</h2>
      <button className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X /></button>
    </div>
    <Usage compact status={status} />
    {drift && <p className="warning" role="alert">Получатель изменился или недоступен. Закройте окно и проверьте аккаунт.</p>}
    <fieldset disabled={busy || drift}>
      {seen > 0 ? <label className="check"><input type="checkbox" checked={fresh}
        onChange={e => { setFresh(e.target.checked); select(recent(e.target.checked)); edit(null) }} />
        Начать новую сессию</label> : <p>Откроется новая сессия.</p>}
      {seen > 0 && !fresh && <small>Продолжим с последнего ответа этого аккаунта.</small>}
      {switching && project.pinned !== target.id && <label className="check">
        <input type="checkbox" checked={pin} onChange={e => setPin(e.target.checked)} />Закрепить в проекте
      </label>}
      {!allowed ? <p>Передача контекста этому профилю отключена в разделе «Доступ». Можно продолжить без вложения.</p> : <>
      {project.folder && <div className="git-state">
        <GitBranch />
        {git ? <span className="truncate" title={git.head}>{git.branch} · {git.head.slice(0, 8)} · Правок {git.changes}</span>
          : <span className={problem ? 'warning' : ''}>{problem || 'Сверяю рабочую копию…'}</span>}
        {(problem || git) && <button className="plain ml-auto" onClick={() => { setGitIncluded(false); retry(v => v + 1); clearError() }}>Сверить</button>}
      </div>}
      {(project.note || task || git || completed.length > 0) && <>
        <div className="flex items-center justify-between">
          <strong>Что передать</strong>
          <button className="plain" onClick={() => { select([]); setNote(false); setTask(false); setGitIncluded(false); edit(null) }}>Снять выбор</button>
        </div>
        <div className="checklist">
          {project.note && <label className="check">
            <input type="checkbox" checked={note} onChange={e => { setNote(e.target.checked); edit(null) }} />Заметка проекта
          </label>}
          {task && <label className="check"><input type="checkbox" checked={includeTask}
            onChange={e => { setTask(e.target.checked); edit(null) }} />Карточка задачи</label>}
          {git && <label className="check"><input type="checkbox" checked={includeGit}
            onChange={e => { setGitIncluded(e.target.checked); edit(null) }} />Ветка, коммит и число правок</label>}
          {completed.slice().reverse().map(t => <label key={t.id} className="check">
            <input type="checkbox" checked={selected.includes(t.id)} onChange={e => {
              select(e.target.checked ? [...selected, t.id] : selected.filter(id => id !== t.id))
              edit(null)
            }} />
            <span className="truncate">{t.text}</span>{t.id > seen && <small>Новое</small>}
          </label>)}
        </div>
      </>}
      <textarea aria-label="Предпросмотр контекста" rows={4} value={preview}
        placeholder="Добавьте контекст или оставьте поле пустым" onChange={e => edit(e.target.value)} />
      <small className={over ? 'warning' : ''}>{preview.length} / {max} · Текст уйдёт только со следующим сообщением.</small>
      {edited !== null && !!(project.note || task || git || completed.length) && <small className="block">Изменение набора реплик заменит ваши правки.</small>}
      </>}
    </fieldset>
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="actions flex justify-end items-center gap-2 flex-wrap">
      {switching && preview && <button className="plain" disabled={busy || drift}
        onClick={() => void confirm('')}>Без контекста</button>}
      <button className="primary" disabled={busy || drift || over || (!!preview && !!project.folder && !git)}
        onClick={() => void confirm(preview)}>
        {busy ? 'Проверяю…' : switching ? (preview ? 'Перейти с контекстом' : 'Перейти') : 'Применить'}<ArrowRight />
      </button>
    </div>
  </dialog>
}
