import { Study } from './Study'
import { MemoryProvider } from './Memory'
import { LocalSkills, usePacks } from '../features/SkillLibrary'
import { Economy } from './Economy'
import { Agents } from './AgentQueue'
import type { PlanHost } from './CodexStep'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Cpu, RefreshCw, Send, Square } from 'lucide-react'
import { Answer } from '../features/Message'
import { describe } from '../ipc/workspace'
import { conversation, generate, useDocument, type LocalTurn } from './client'
import { route, type LocalModel } from './routing'
import './local.css'

function readChat(body: string): LocalTurn[] {
  const { rows = [] } = JSON.parse(body)
  if (!Array.isArray(rows) || rows.some(r => typeof r?.text !== 'string' || typeof r.answer !== 'string'
    || typeof r.model?.name !== 'string' || typeof r.model.digest !== 'string')) throw 'Не удалось прочитать локальный чат.'
  return rows
}

function decode(body: string) { return { rows: readChat(body) } }

function LocalChat({ project, models }: { project: string, models: LocalModel[] }) {
  const { data, save, error } = useDocument(project, 'chat', decode)
  const { packs, error: skillError } = usePacks()
  const [choice, select] = useState('')
  const [text, edit] = useState('')
  const [pending, setPending] = useState<LocalTurn>()
  const [problem, warn] = useState('')
  const [clear, confirmClear] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const rows = data?.rows ?? []
  const { model, reason } = route(models, choice, text, rows.at(-1)?.model)
  const messages = model ? conversation(rows, model, text) : []
  async function send() {
    if (!data || !model || !text.trim() || active.current) return
    const request = new AbortController()
    active.current = request
    setPending({ text, model, answer: '' })
    warn('')
    confirmClear(false)
    try {
      const answer = await generate(model, messages, request.signal, delta => {
        setPending(prev => prev && { ...prev, answer: prev.answer + delta })
      }, undefined, undefined, { personal:true })
      await save({ rows: [...rows.slice(-23), { model, text, answer }] })
      edit('')
    } catch (e) {
      warn(request.signal.aborted ? 'Остановлено. Текст сохранён в поле ввода.' : describe(e))
    } finally {
      active.current = null
      setPending(undefined)
    }
  }

  return <>
    {error && <p className="warning" role="alert">{error}</p>}
    <div className="local-card" data-hold-navigation={!!pending || !!text}>
      <label>Модель
        <select value={choice} disabled={!!pending} onChange={e => select(e.target.value)}>
          <option value="">Авто · Fast / Coding</option>
          {choice && !model && <option value={choice}>{choice} · недоступна</option>}
          {models.map(m => <option key={m.name}>{m.name}</option>)}
        </select>
      </label>
      {skillError && <small className="warning">{skillError}</small>}
      {!pending && <LocalSkills text={text} insert={edit} packs={packs} />}
      <label>Сообщение для Ollama
        <textarea value={text} onChange={e => edit(e.target.value)} maxLength={32000} disabled={!!pending}
          placeholder="Задайте вопрос или вставьте код" />
      </label>
      {model && <small>{reason} → <strong>{model.name}</strong> · Пар сообщений из истории — {(messages.length - 1) / 2}</small>}
      <div className="local-row">
        {pending ? <button onClick={() => active.current?.abort()}><Square />Остановить</button>
          : <button className="primary" disabled={!data || !text.trim() || !model || !!error} onClick={() => void send()}><Send />Отправить локально</button>}
        <small>При выходе из раздела запрос остановится.</small>
      </div>
      {problem && !error && <p className="warning" role="alert">{problem}</p>}
    </div>
    {pending && <div className="local-card"><strong>Ollama · {pending.model.name}</strong>
      <div className="local-text">{pending.answer || 'Модель готовит ответ…'}</div></div>}
    {!!rows.length && <div className="local-row">
      <h2>История проекта</h2><small>Последние 24 ответа</small>
      {clear ? <>
        <button disabled={!!pending} onClick={() => { void save({ rows: [] }).catch(() => {}); confirmClear(false) }}>Удалить историю</button>
        <button className="plain" onClick={() => confirmClear(false)}>Отмена</button>
      </> : <button className="plain" disabled={!!pending} onClick={() => confirmClear(true)}>Очистить</button>}
    </div>}
    {rows.slice().reverse().map((turn, i) => <article key={rows.length - i} className="local-card">
      <p className="local-text">{turn.text}</p>
      <small>Ollama · {turn.model.name} · {turn.model.digest.slice(0, 10)}</small>
      <Answer text={turn.answer} />
    </article>)}
  </>
}

export function Local({ project, review, host }: { project: string, review: (text: string) => ReactNode, host?:PlanHost }) {
  const [agents, toggle] = useState(false)
  const [models, list] = useState<LocalModel[]>([])
  const [problem, warn] = useState('')
  const [loading, setLoading] = useState(false)
  async function refresh() {
    setLoading(true)
    warn('')
    try {
      list(await invoke<LocalModel[]>('ollama_models'))
    } catch (e) {
      list([])
      warn(describe(e))
    } finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [])
  return <section className="local" aria-label="Локальные модели">
    <div className="local-row">
      <h1><Cpu /> Ollama</h1>
      <small>127.0.0.1:11434 · Моделей — {models.length}</small>
      <button className="plain" disabled={loading} onClick={() => void refresh()}><RefreshCw />Обновить модели</button>
    </div>
    <Economy />
    <Study key={project}/>
    {problem && <p className="warning" role="alert">{problem}</p>}
    {!loading && !models.length && <p>Нет доступных локальных моделей GGUF. Запустите <code>ollama serve</code> и установите локальную модель по вашему выбору.{host && ' В очереди можно назначить шаг Codex без Ollama.'}</p>}
    <div className="local-row">
      <button aria-pressed={!agents} onClick={() => toggle(false)}>Локальный чат</button>
      <button aria-pressed={agents} onClick={() => toggle(true)}>Очередь агентов</button>
    </div>
    {agents ? <MemoryProvider key={project} project={project}><Agents project={project} models={models} review={review} host={host} /></MemoryProvider> : <LocalChat project={project} models={models} />}
  </section>
}
