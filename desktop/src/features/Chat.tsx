import { useEffect, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, ArrowUp, MessageSquare, Paperclip, Square, X } from 'lucide-react'
import { describe, history } from '../ipc/workspace'
import type { Profile, Project, Turn } from '../ipc/workspace'
import { available, useWorkspace } from '../state/workspace'
import { recipient, Usage } from './Usage'
import type { Accounts } from './Usage'

type Props = {
  initialProfile?: string, project: Project, profiles: Profile[], accounts: Accounts, refresh: () => void,
  active: boolean, setActive: (value: boolean) => void, openImport: (() => void) | undefined,
}

function excerpt(rows: Turn[], seen: number) {
  let text = ''
  for (const turn of rows.slice().reverse()) {
    if (turn.state !== 'done' || turn.id <= seen) continue
    const pair = `Вы: ${turn.text}\nОтвет: ${turn.answer}\n\n`
    if (text.length + pair.length > 24000) break
    text = pair + text
  }
  return text.trim()
}

export function Chat({ initialProfile, project, profiles, accounts, refresh, active, setActive, openImport }: Props) {
  const { data, load, busy } = useWorkspace()
  const choices = profiles.filter(p => available(project, p))
  const [selected, select] = useState(initialProfile ?? project.pinned ?? choices[0]?.id ?? '')
  const profile = choices.find(p => p.id === selected)
  const account = profile && accounts[profile.id]
  const [rows, setRows] = useState<Turn[]>([])
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [attachment, attach] = useState('')
  const [target, setTarget] = useState('')
  const [fresh, setFresh] = useState(false)
  const [pending, setPending] = useState('')
  const [answer, setAnswer] = useState('')
  const op = useRef('')
  const log = useRef<HTMLElement>(null)
  const seen = account?.seen[project.id] ?? 0
  const context = excerpt(rows, fresh ? 0 : seen)
  const wrongTarget = !!target && target !== account?.identity
  const canSend = !active && !busy && account?.ready && !wrongTarget && !!text.trim()

  useEffect(() => {
    let current = true
    if (project.turns > 0) {
      void history(project.id).then(result => { if (current) setRows(result) })
        .catch(e => { if (current) setError(describe(e)) })
    }
    return () => { current = false }
  }, [project.id, project.turns])

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [rows, pending, answer])

  function changeProfile(id: string) {
    select(id)
    setText('')
    attach('')
    setTarget('')
    setFresh(false)
    setError('')
  }

  function edit(value: string) {
    attach(value)
    setTarget(value ? account?.identity ?? '' : '')
  }

  async function send() {
    if (!canSend || op.current || !data || !account || !profile) return
    // Custom WebKit schemes may lack randomUUID even when getRandomValues is available.
    const operation = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('')
    op.current = operation
    setActive(true)
    setError('')
    setPending(text)
    setAnswer('')
    try {
      const stream = new Channel<string>()
      stream.onmessage = part => { if (op.current === operation) setAnswer(prev => prev + part) }
      await invoke('send_message', { stream, request: {
        operation, revision: data.revision, profile: profile.id, project: project.id,
        text, identity: account.identity, context: attachment, fresh,
      } })
      setText('')
      setFresh(false)
      edit('')
    } catch (e) {
      setError(describe(e))
    } finally {
      op.current = ''
      await load()
      refresh()
      setPending('')
      setActive(false)
    }
  }

  return <div className="chat">
    <div className="route">
      <select aria-label="Получатель" disabled={active} value={profile?.id ?? ''} onChange={e => changeProfile(e.target.value)}>
        {!profile && <option value="" disabled>Выберите профиль</option>}
        {choices.map(p => <option value={p.id} key={p.id}>{p.name}{p.id === project.pinned && ' · закреплён'}</option>)}
      </select>
      {profile ? <Usage compact status={account} /> : <small className="warning">
        {choices.length ? 'Закреплённый профиль недоступен. Выберите получателя.' : 'Включите профиль и разрешите ему доступ к проекту.'}
      </small>}
    </div>
    <section className="archive" ref={log} aria-label="История чата">
      {!project.turns && !pending && <div className="empty">
        <MessageSquare /><h2>История пока пуста</h2>
        <p>Задайте вопрос. Заметку и сообщения других профилей можно приложить вручную.</p>
        {openImport && <button onClick={openImport}><ArrowDownToLine />Импортировать</button>}
      </div>}
      {rows.map(t => <article key={t.id}>
        <small>Вы · {new Date(t.created).toLocaleString('ru')}</small>
        <p>{t.text}</p>
        {t.context && <details><summary>Контекст</summary><p>{t.context}</p></details>}
        <b>{profiles.find(p => p.id === t.profile)?.name}</b>
        <p>{t.answer}</p>
        {t.state !== 'done' && <p className="warning">{t.error || 'Неполный ответ'}</p>}
      </article>)}
      {pending && <article aria-live="polite">
        <small>Вы</small><p>{pending}</p><b>{profile?.name}</b><p>{answer || 'Жду ответ…'}</p>
      </article>}
    </section>
    <div className="compose">
      {error && <p role="alert" className="warning">{error}</p>}
      {attachment && <div className="attachment">
        <div className="flex items-center justify-between">
          <small>{wrongTarget ? 'Проверьте получателя или уберите контекст' : 'Передать вместе с сообщением · ' + (account && recipient(account))}</small>
          <button disabled={active} className="icon" aria-label="Убрать контекст" onClick={() => edit('')}><X /></button>
        </div>
        <textarea disabled={active || wrongTarget} aria-label="Контекст" value={attachment} onChange={e => edit(e.target.value)} maxLength={24000} />
      </div>}
      <textarea aria-label="Сообщение" maxLength={32000} value={active ? '' : text}
        placeholder={active ? 'Получаю ответ…' : 'Сообщение · Shift + Enter для новой строки'}
        disabled={active || !profile} onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
        }} />
      <div className="flex items-center gap-2 flex-wrap">
        {project.note && <button className="plain" disabled={active || !account?.ready} onClick={() => edit(project.note)}><Paperclip />Заметка</button>}
        {context && <button className="plain" disabled={active || !account?.ready} onClick={() => edit(context)}><Paperclip />История</button>}
        {!!seen && <label className="flex items-center gap-2"><input type="checkbox" checked={fresh} disabled={active}
          onChange={e => { setFresh(e.target.checked); edit('') }} />Новая сессия</label>}
        {active ? <button className="ml-auto" onClick={() => void invoke('cancel_turn', { operation: op.current }).catch(e => setError(describe(e)))}>
          <Square />Остановить</button> :
          <button className="primary ml-auto" disabled={!canSend} onClick={() => void send()}><ArrowUp />Отправить</button>}
      </div>
    </div>
  </div>
}
