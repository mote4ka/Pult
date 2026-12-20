import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { describe } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { useStreams } from '../state/streams'

type Backup = { id: string, created: number, bytes: number }

function label(copy: Backup) {
  const date = new Date(copy.created).toLocaleString('ru-RU')
  return `${date} · ${Math.ceil(copy.bytes / 1024)} КиБ · ${copy.id.slice(0, 6)}`
}

export function Backups({ pending, setPending, drafts }: {
  pending: boolean, setPending: (busy: boolean) => void, drafts: boolean,
}) {
  const revision = useWorkspace(s => s.data?.revision)
  const running = useStreams(s => Object.values(s.jobs).some(Boolean))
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
        if (action === 'backup_workspace') setMessage('Копия сохранена и проверена.')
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
    <p>Пульт сохраняет чаты, проекты, очередь агентов, локальную память и список профилей на этом устройстве без шифрования. Входы Codex, черновики и файлы проектов в копию не входят.</p>
    <button className="plain" disabled={pending || running} onClick={() => void run('backup_workspace')}>Создать копию</button>
    {copies.length > 0 && <>
      <label htmlFor="backup-select">Сохранённые копии</label>
      <select id="backup-select" disabled={pending} value={selected} onChange={e => {
        select(e.target.value)
        setReview(false)
        setMessage('')
        setError('')
      }}>
        {copies.map(copy => <option key={copy.id} value={copy.id}>{label(copy)}</option>)}
      </select>
      {drafts ? <p>Перед восстановлением сохраните черновики, очистите поля ввода и выйдите из раздела «Ollama и агенты».</p> :
        review && chosen ? <>
          <p>Заменить текущую базу копией от {label(chosen)}? Пульт сначала сохранит текущую базу, затем перезагрузит окно. Следующее сообщение начнёт новую сессию Codex.</p>
          <div className="flex items-center justify-end gap-2">
            <button className="plain" disabled={pending} onClick={() => setReview(false)}>Отмена</button>
            <button className="primary" disabled={pending || running} onClick={() => void run('restore_workspace')}>Заменить базу</button>
          </div>
        </> : <button className="plain" disabled={pending || running} onClick={() => setReview(true)}>Восстановить…</button>}
    </>}
    {running && <p>Дождитесь окончания всех ответов.</p>}
    {error && <p className="warning" role="alert">{error}</p>}
    {(pending || message) && <p role="status">{pending ? 'Проверяю данные…' : message}</p>}
  </div>
}
