import { MemoryPanel, MemoryPicker, type Selection } from './Memory'
import { statusText, tr } from '../i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpen, ListChecks, Play, Plus, Square } from 'lucide-react'
import { Answer } from '../features/Message'
import { generate, useDocument } from './client'
import { dependencies, forReview, prepare, prepareParallel, prompt, Queue, restore, states, task, waitingFor, type Plan, type Task } from './queue'
import { same, type LocalModel } from './routing'

type Props = { project: string, models: LocalModel[], review: (text: string) => ReactNode }

export function Agents({ project, models, review }: Props) {
  const { data, save, stage, error } = useDocument(project, 'agents', restore)
  const [busy, lock] = useState(false)
  const [clear, confirmClear] = useState(false)
  const [note, write] = useState<string>()
  const [delta, show] = useState<Record<string,string>>({})
  const runner = useRef<Queue | null>(null)
  useEffect(() => () => runner.current?.stop(), [])
  if (!data) return <p role="status">{error || 'Загружаем очередь…'}</p>
  const { goal, memory, tasks, parallelism = 1 } = data
  const queue = tasks.filter(t => t.state === 'queued')
  const done = tasks.filter(t => t.state === 'done')
  const running = tasks.filter(t => t.state === 'running').length
  const ready = queue.filter(t => !waitingFor(data,t).length)
  const valid = (t: Task) => t.role.trim() && t.input.trim() && t.expected.trim() && models.some(m => same(m, t.model))
  function update(patch: Partial<Plan>, typing = false) {
    if (!data || runner.current) return
    confirmClear(false)
    if (typing) return stage({ ...data, ...patch })
    void save({ ...data, ...patch }).catch(() => {})
  }
  function change(t: Task, patch: Partial<Task>) {
    update({ tasks: tasks.map(item => t === item ? { ...item, ...patch } : item) }, patch.input !== undefined || patch.expected !== undefined || patch.role !== undefined)
  }
  function create(parallel: boolean) {
    const steps = parallel ? prepareParallel(goal, models) : prepare(goal, models)
    update({ parallelism: parallel ? 2 : 1, tasks: steps.map((step, index) => ({
      ...step, dependsOn: step.dependsOn ?? (step.previous ? steps.slice(0, index).map(t => t.id) : []),
    })) })
  }
  async function start(retry?: Task, reviewed?: { text: string, memory: Selection }) {
    if (!data || runner.current || error) return
    const plan: Plan = retry ? { ...data, tasks: tasks.map(t => t === retry
      ? { ...t, state: 'queued', error: '', answer: '' } : t) } : data
    const group = !retry && parallelism > 1 ? { id: crypto.randomUUID(), limit: parallelism } : undefined
    const next = new Queue(plan, models, save, (model, text, signal, id) =>
      generate(model, [{ role: 'user', content: reviewed?.text ?? text }], signal,
        chunk => show(prev => ({ ...prev, [id]: (prev[id] ?? '') + chunk })), reviewed?.memory, group))
    confirmClear(false)
    runner.current = next
    lock(true)
    try { await next.start(retry?.id) }
    catch { /* useDocument reports checkpoint failures */ }
    finally { runner.current = null; lock(false); show({}) }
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
          onClick={() => create(false)}><ListChecks />Составить план</button>
        <button disabled={!goal.trim() || !models.length || !!error}
          onClick={() => create(true)}>Два агента и редактор</button>
        <small>Обычный план идёт по порядку. В параллельном плане аналитик и исполнитель работают независимо, затем редактор объединяет оба ответа. До запуска запросов к моделям нет.</small>
      </div> : <>
        <div className="local-row plan-controls">
          <label>Одновременно
            <select disabled={busy} value={parallelism} onChange={e => update({ parallelism: Number(e.target.value) })}>
              {[1,2,3,4].map(n => <option key={n} value={n}>{n} {n === 1 ? 'шаг' : 'шага'}</option>)}
            </select>
          </label>
          <small role="status">В работе {running} · готовы к запуску {ready.length} · ждут {queue.length - ready.length}</small>
        </div>
        {parallelism > 1 && <small>Параллельные запросы требуют больше памяти. Ollama может выполнять их по очереди.</small>}
        <div className="local-row">
          <h2>Готово {done.length} из {tasks.length}</h2>
          {busy ? <button onClick={() => runner.current?.stop()}><Square />Остановить очередь</button>
            : <button className="primary" disabled={!ready.length || !queue.every(valid) || !!error || note !== undefined}
              onClick={() => void start()}><Play />Запустить очередь ({queue.length})</button>}
          {!busy && (clear ? <>
            <button onClick={() => update({ goal: '', tasks: [] })}>Удалить план и ответы</button>
            <button className="plain" onClick={() => confirmClear(false)}>Отмена</button>
          </> : <button className="plain" onClick={() => confirmClear(true)}>Новый план</button>)}
        </div>
        <small>При ошибке новые шаги не запускаются. Выход останавливает работу. Возобновление вручную, готовые ответы сохраняются.</small>
        {!busy && !!queue.length && !ready.length && <p className="warning">Нет доступных шагов. Верните в очередь прерванные шаги или измените зависимости.</p>}
      </>}
    </div>
    {tasks.map((t, i) => {
      const editable = !busy && t.state !== 'done'
      const sources = dependencies(data,t)
      const waiting = waitingFor(data,t)
      const blocked = !!waiting.length || !valid(t) || !!error || note !== undefined
      const available = models.some(m => same(m, t.model))
      return <article className="local-card" key={t.id}>
        <div className="local-row">
          <h2>{i + 1}. {t.role}</h2><strong>{t.state === 'queued' && waiting.length ? 'Ожидает' : states[t.state]}</strong>
          {(t.state === 'queued' || (busy && t.state === 'running')) && <button className="plain"
            onClick={() => runner.current ? runner.current.cancel(t.id) : change(t, { state: 'cancelled' })}>Отменить шаг</button>}
        </div>
        {!!waiting.length && t.state !== 'done' && <small>Ждёт завершения шагов {waiting.map(dep => tasks.indexOf(dep)+1).join(', ')}</small>}
        {editable ? <>
          <label>Роль шага {i + 1}
            <input maxLength={80} value={t.role} onChange={e => change(t, {role: e.target.value})} />
          </label>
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
          {!!i && <fieldset className="step-deps">
            <legend>Запустить после</legend>
            {tasks.slice(0, i).map((dep, j) => <label key={dep.id}>
              <input type="checkbox" aria-label={`Шаг ${i+1} ждёт шаг ${j+1}`} checked={sources.includes(dep)}
                onChange={e => {
                  const ids = sources.filter(s => s.id !== dep.id).map(s => s.id)
                  if (e.target.checked) ids.push(dep.id)
                  change(t, { dependsOn: ids, previous: !e.target.checked && !!ids.length && t.previous })
                }} />
              {j+1}. {dep.role}
            </label>)}
            {!sources.length && <small>Этот шаг независим.</small>}
          </fieldset>}
          <div className="local-row">
            <label><input type="checkbox" checked={t.memory} onChange={e => change(t, { memory: e.target.checked })} /> {tr('Project note')}</label>
            {!!sources.length && <label><input type="checkbox" checked={t.previous} onChange={e =>
              change(t, { dependsOn: sources.map(s => s.id), previous: e.target.checked })} />Передать ответы выбранных шагов</label>}
          </div>
          <details><summary>Предпросмотр запроса</summary>
            <p className="local-text">{prompt(data, t)}</p>
            {t.previous && !!waiting.length && <small>При запуске добавятся ответы выбранных шагов.</small>}
          </details>
          <MemoryPicker key={JSON.stringify([t.model.name, t.model.digest])} model={t.model.name}
            base={prompt(data, t)} recipient={'Ollama · ' + t.role} local disabled={blocked}>
            {(text, memory) => <button disabled={blocked} className="primary"
              onClick={() => memory && void start(t, { text, memory })}>{tr('Confirm and run only this step')}</button>}
          </MemoryPicker>
        </> : <>
          <small>{t.model.name} · {t.expected}</small>
          <details><summary>Входные данные</summary><p className="local-text">{t.input}</p></details>
        </>}
        {t.error && <p className="warning">{statusText(t.error)}</p>}
        {t.state === 'running' && <div className="local-text">{delta[t.id] || 'Ждём ответ Ollama…'}</div>}
        {t.state === 'done' && <>
          <Answer text={t.answer} />
          <div className="local-row">
            <button disabled={busy || note !== undefined} onClick={() => {
              write([memory, t.answer].filter(Boolean).join('\n\n'))
              document.getElementById('agent-memory')?.scrollIntoView?.({ block: 'start' })
            }}>Добавить в память</button>
            <button disabled={busy || tasks.length >= 12} onClick={() => update({ tasks: [...tasks,
              { ...t, id: crypto.randomUUID(), state: 'queued', answer: '', dependsOn: [], previous: false, memory: false }] })}>Повторить как новый шаг</button>
          </div>
        </>}
        {editable && t.state !== 'queued' && <div className="local-row">
          <button disabled={blocked} onClick={() => void start(t)}>Повторить только этот шаг</button>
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
