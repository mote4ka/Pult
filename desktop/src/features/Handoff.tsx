import { useEffect, useRef, useState } from 'react'
import { ArrowRight, X } from 'lucide-react'
import type { Profile, Project, Turn } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { Usage } from './Usage'
import type { Status } from './Usage'

type Props = {
  chatId: string, project: Project, target: Profile, status: Status, rows: Turn[], switching: boolean,
  startFresh: boolean, close: () => void,
  accept: (context: string, fresh: boolean, pin: boolean) => Promise<void>,
}

const pair = (row: Turn) => `Вы: ${row.text}\nОтвет: ${row.answer}`
const max = 24000

export function Handoff({ chatId, project, target, status, rows, switching, startFresh, close, accept }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const { busy, error } = useWorkspace()
  const seen = status.seen[chatId] ?? 0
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
  const [edited, edit] = useState<string | null>(null)
  const preview = edited ?? [note ? project.note : '', ...completed.filter(t => selected.includes(t.id)).map(pair)]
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
    <fieldset disabled={busy}>
      {seen > 0 ? <label className="check"><input type="checkbox" checked={fresh}
        onChange={e => { setFresh(e.target.checked); select(recent(e.target.checked)); edit(null) }} />
        Начать новую сессию</label> : <p>Откроется новая сессия.</p>}
      {seen > 0 && !fresh && <small>Продолжим с последнего ответа этого аккаунта.</small>}
      {switching && project.pinned !== target.id && <label className="check">
        <input type="checkbox" checked={pin} onChange={e => setPin(e.target.checked)} />Закрепить в проекте
      </label>}
      {(project.note || completed.length > 0) && <>
        <div className="flex items-center justify-between">
          <strong>Что передать</strong>
          <button className="plain" onClick={() => { select([]); setNote(false); edit(null) }}>Снять выбор</button>
        </div>
        <div className="checklist">
          {project.note && <label className="check">
            <input type="checkbox" checked={note} onChange={e => { setNote(e.target.checked); edit(null) }} />Заметка проекта
          </label>}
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
      {edited !== null && !!(project.note || completed.length) && <small className="block">Изменение набора реплик заменит ваши правки.</small>}
    </fieldset>
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="actions flex justify-end items-center gap-2 flex-wrap">
      {switching && preview && <button className="plain" disabled={busy}
        onClick={() => void accept('', fresh, pin)}>Без контекста</button>}
      <button className="primary" disabled={busy || over}
        onClick={() => void accept(preview, fresh, pin)}>
        {busy ? 'Проверяю вход…' : switching ? (preview ? 'Перейти с контекстом' : 'Перейти') : 'Применить'}<ArrowRight />
      </button>
    </div>
  </dialog>
}
