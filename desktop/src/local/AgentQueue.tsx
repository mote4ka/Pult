import { MemoryPanel, MemoryPicker, type Selection } from './Memory'
import { statusText, tr } from '../i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpen, ListChecks, Play, Plus, Square } from 'lucide-react'
import { Answer } from '../features/Message'
import { generate, useDocument } from './client'
import { forReview, prepare, prompt, Queue, restore, states, task, type Plan, type Task } from './queue'
import { same, type LocalModel } from './routing'

type Props = { project: string, models: LocalModel[], review: (text: string) => ReactNode }

export function Agents({ project, models, review }: Props) {
  const { data, save, stage, error } = useDocument(project, 'agents', restore)
  const [busy, lock] = useState(false)
  const [clear, confirmClear] = useState(false)
  const [note, write] = useState<string>()
  const [delta, show] = useState('')
  const runner = useRef<Queue | null>(null)
  useEffect(() => () => runner.current?.stop(), [])
  if (!data) return <p role="status">{error || 'Загружаем очередь…'}</p>
  const { goal, memory, tasks } = data
  const queue = tasks.filter(t => t.state === 'queued')
  const done = tasks.filter(t => t.state === 'done')
  const valid = (t: Task) => t.input.trim() && t.expected.trim() && models.some(m => same(m, t.model))
  function update(patch: Partial<Plan>, typing = false) {
    if (!data || runner.current) return
    confirmClear(false)
    if (typing) return stage({ ...data, ...patch })
    void save({ ...data, ...patch }).catch(() => {})
  }
  function change(t: Task, patch: Partial<Task>) {
    update({ tasks: tasks.map(item => t === item ? { ...item, ...patch } : item) }, patch.input !== undefined || patch.expected !== undefined)
  }
  async function start(retry?: Task, reviewed?: { text: string, memory: Selection }) {
    if (!data || runner.current || error) return
    const plan: Plan = retry ? { ...data, tasks: tasks.map(t => t === retry
      ? { ...t, state: 'queued', error: '', answer: '' } : t) } : data
    const next = new Queue(plan, models, save, (model, text, signal) => {
      show('')
      return generate(model, [{ role: 'user', content: reviewed?.text ?? text }], signal, chunk => show(prev => prev + chunk), reviewed?.memory)
    })
    confirmClear(false)
    runner.current = next
    lock(true)
    try { await next.start(retry?.id) }
    catch { /* useDocument reports checkpoint failures */ }
    finally { runner.current = null; lock(false); show('') }
  }
  return <>
    {error && <p className="warning" role="alert">{error}</p>}
    <MemoryPanel busy={busy} />
    <div id="agent-memory" className="local-card" data-hold-navigation={busy || note !== undefined}>
      <div className="local-row"><BookOpen /><h2>{tr('Project note')}</h2>
        {note === undefined && <button className="plain" disabled={busy} onClick={() => write(memory)}>Изменить</button>}
      </div>
      {note === undefined ? <p className="local-text">{memory || 'Здесь можно сохранить решения, правила и важные факты для агентов.'}</p> : <>
        <label>Заметка для агентов
          <textarea value={note} onChange={e => write(e.target.value)} maxLength={8000} />
        </label>
        <div className="local-row">
          <button disabled={note.length > 8000} onClick={() => { update({ memory: note }); write(undefined) }}>Сохранить память</button>
          <button className="plain" onClick={() => write(undefined)}>Отмена</button>
          <small>{note.length} / 8000</small>
        </div>
      </>}
      <small>Заметка хранится в SQLite на устройстве. Для передачи выберите шаг ниже. Ответы могут содержать выдержки из заметки.</small>
    </div>
    <div className="local-card">
      <label>Цель работы
        <textarea disabled={!!tasks.length || busy} value={goal} onChange={e => update({ goal: e.target.value }, true)}
          maxLength={6000} placeholder="Что нужно получить в итоге?" />
      </label>
      {!tasks.length ? <div className="local-row">
        <button className="primary" disabled={!goal.trim() || !models.length || !!error}
          onClick={() => update({ tasks: prepare(goal, models) })}><ListChecks />Составить план</button>
        <small>Анализ, решение и проверка. До запуска запросов к моделям нет.</small>
      </div> : <>
        <div className="local-row">
          <h2>Готово {done.length} из {tasks.length}</h2>
          {busy ? <button onClick={() => runner.current?.stop()}><Square />Остановить очередь</button>
            : <button className="primary" disabled={!queue.length || !queue.every(valid) || !!error || note !== undefined}
              onClick={() => void start()}><Play />Запустить очередь ({queue.length})</button>}
          {!busy && (clear ? <>
            <button onClick={() => update({ goal: '', tasks: [] })}>Удалить план и ответы</button>
            <button className="plain" onClick={() => confirmClear(false)}>Отмена</button>
          </> : <button className="plain" onClick={() => confirmClear(true)}>Новый план</button>)}
        </div>
        <small>По одному шагу сверху вниз. Ошибка или выход из раздела остановит очередь. Возобновление вручную. При повторе шага последующие ответы не меняются.</small>
      </>}
    </div>
    {tasks.map((t, i) => {
      const editable = !busy && t.state !== 'done'
      const available = models.some(m => same(m, t.model))
      return <article className="local-card" key={t.id}>
        <div className="local-row">
          <h2>{i + 1}. {t.role}</h2><strong>{states[t.state]}</strong>
          {(t.state === 'queued' || (busy && t.state === 'running')) && <button className="plain"
            onClick={() => runner.current ? runner.current.cancel(t.id) : change(t, { state: 'cancelled' })}>Отменить шаг</button>}
        </div>
        {editable ? <>
          <label>Модель шага {i + 1}
            <select value={available ? t.model.name : ''} onChange={e => {
              const model = models.find(m => m.name === e.target.value)
              if (model) change(t, { model })
            }}>
              {!available && <option value="" disabled>{t.model.name} · выберите модель заново</option>}
              {models.map(m => <option key={m.name}>{m.name}</option>)}
            </select>
          </label>
          <label>Входные данные
            <textarea maxLength={12000} value={t.input} onChange={e => change(t, { input: e.target.value })} />
          </label>
          <label>Ожидаемый результат
            <input maxLength={1000} value={t.expected} onChange={e => change(t, { expected: e.target.value })} />
          </label>
          <div className="local-row">
            <label><input type="checkbox" checked={t.memory} onChange={e => change(t, { memory: e.target.checked })} /> {tr('Project note')}</label>
            {!!i && <label><input type="checkbox" checked={t.previous} onChange={e => change(t, { previous: e.target.checked })} />Готовые ответы выше</label>}
          </div>
          <details><summary>Предпросмотр запроса</summary>
            <p className="local-text">{prompt(data, t)}</p>
            {t.previous && <small>При запуске добавятся ответы завершённых предыдущих шагов.</small>}
          </details>
          <MemoryPicker key={JSON.stringify([t.model.name, t.model.digest])} model={t.model.name}
            base={prompt(data, t)} recipient={'Ollama · ' + t.role} local disabled={!valid(t) || !!error || note !== undefined}>
            {(text, memory) => <button disabled={!valid(t) || !!error || note !== undefined} className="primary"
              onClick={() => memory && void start(t, { text, memory })}>{tr('Confirm and run only this step')}</button>}
          </MemoryPicker>
        </> : <>
          <small>{t.model.name} · {t.expected}</small>
          <details><summary>Входные данные</summary><p className="local-text">{t.input}</p></details>
        </>}
        {t.error && <p className="warning">{statusText(t.error)}</p>}
        {t.state === 'running' && <div className="local-text">{delta || 'Ждём ответ Ollama…'}</div>}
        {t.state === 'done' && <>
          <Answer text={t.answer} />
          <div className="local-row">
            <button disabled={busy || note !== undefined} onClick={() => {
              write([memory, t.answer].filter(Boolean).join('\n\n'))
              document.getElementById('agent-memory')?.scrollIntoView?.({ block: 'start' })
            }}>Добавить в память</button>
            <button disabled={busy || tasks.length >= 12} onClick={() => update({ tasks: [...tasks,
              { ...t, id: crypto.randomUUID(), state: 'queued', answer: '', previous: false, memory: false }] })}>Повторить как новый шаг</button>
          </div>
        </>}
        {editable && t.state !== 'queued' && <div className="local-row">
          <button disabled={!valid(t) || !!error || note !== undefined} onClick={() => void start(t)}>Повторить только этот шаг</button>
          <button onClick={() => change(t, { state: 'queued', error: '' })}>Вернуть в очередь</button>
        </div>}
      </article>
    })}
    {!!tasks.length && !busy && <button disabled={tasks.length >= 12 || !models.length} onClick={() => {
      if (models[0]) update({ tasks: [...tasks, task('Исполнитель', '', '', models[0])] })
    }}><Plus />Добавить шаг</button>}
    {!!done.length && !busy && review(forReview(data))}
  </>
}
