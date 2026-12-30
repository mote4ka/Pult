import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { Bell, Check, Copy, Folder, Languages, RefreshCw, Send, ShieldCheck } from 'lucide-react'
import { languages, tr, type MessageKey } from '../i18n'
import { useWorkspace } from '../state/workspace'
import './telegram.css'

type Access = { projects: string[], limits: boolean, history: boolean, answers: boolean, control: boolean }
type BotLanguage = keyof typeof languages
type View = {
  language: BotLanguage, protect: boolean,
  bot: string, running: boolean, active: boolean, persistent: boolean, health: string,
  code: string, expires: number, candidate: string | null, owner: string | null, scope: string,
  access: Access, notices: string[],
}
const accessLabels = {
  limits: 'Account names, quotas and subscription dates',
  history: 'Read chat titles and messages with /history',
  answers: 'Include answer text in completion alerts',
  control: 'Send requests, choose an account and model, manage subagents and stop tasks',
} as const
const noticeGroups = [
  { title: 'Task alerts', items: {
    done: 'Task completed', failed: 'Task failed', stopped: 'Task stopped',
    permission: 'Permission required on this computer', schedule: 'Scheduled task started',
  }},
  { title: 'Account limits', items: {
    warning: '20% remaining', critical: '5% remaining', forecast: 'Quota may run out within an hour',
    exhausted: 'Quota exhausted (0%)', reset: 'Quota window reset', recovery: 'Quota available again',
  }},
  { title: 'Subscription', items: { subscription: 'Three days before the subscription date' }},
] as const
const noticeCount = noticeGroups.reduce((sum, group) => sum + Object.keys(group.items).length, 0)
const health: Record<string, MessageKey> = {
  online: 'Bot connected', starting: 'Starting bot…', connecting: 'Starting bot…',
  token: 'Invalid or revoked bot token.', network: 'Telegram is unreachable. Check your connection.',
  blocked: 'Unblock the bot in Telegram.', slow: 'Telegram requested a pause. Pult will retry.',
  conflict: 'Another service is using this bot. Use a separate bot without a webhook.',
}
const failed: MessageKey = 'Could not update Telegram settings. Check the connection and retry.'
const toggle = (list: string[], key: string) => list.includes(key) ? list.filter(v => v !== key) : list.concat(key)
type Action = { type: 'status' | 'start' | 'stop' | 'pair' | 'forget' } |
  { type: 'confirm', candidate: string } | { type: 'connect', token: string } |
  { type: 'preferences', scope: string, language?: BotLanguage, protect?: boolean } |
  { type: 'configure', scope: string, access: Access, notices: string[] }

export function Telegram() {
  const projects = useWorkspace(s => s.data?.projects)
  const [view, set] = useState<View>()
  const [busy, lock] = useState(false)
  const [error, fail] = useState<MessageKey>()
  const [copied, copy] = useState('')
  const [confirm, ask] = useState<'forget' | 'control'>()
  const token = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const saving = useRef(false)

  async function act(action: Action) {
    if (saving.current) return
    const writing = action.type !== 'status'
    const request = ++sequence.current
    if (writing) {
      saving.current = true
      lock(true)
      fail(undefined)
      ask(undefined)
    }
    try {
      const current = await invoke<View>('telegram', { action })
      if (request === sequence.current) {
        set(current)
        if (writing) fail(undefined)
      }
    } catch (reason) {
      if (request === sequence.current) fail(
        reason === 'Telegram token format' || reason === 'Telegram token rejected' ? health.token :
          reason === 'Telegram unavailable' ? health.network : failed)
    } finally {
      if (writing) { saving.current = false; lock(false) }
    }
  }
  useEffect(() => {
    void act({ type: 'status' })
    const timer = setInterval(() => { if (!document.hidden) void act({ type: 'status' }) }, 3000)
    return () => { clearInterval(timer); sequence.current++ }
  }, [])

  if (!view) return error ? <><p role="alert">{tr(error)}</p><button onClick={() => void act({ type: 'status' })}>{tr('Retry')}</button></> :
    <RefreshCw aria-label="Telegram" className="animate-spin" />
  // A deleted project may still be listed in the bridge. Only keep IDs
  // that still exist. A new project with the same name needs its own grant.
  const v = projects ? { ...view, access: { ...view.access,
    projects: view.access.projects.filter(id => projects.some(p => p.id === id)) } } : view
  const configure = (access: Access, flags = v.notices) => void act({ type: 'configure', scope: v.scope, access, notices: flags })
  const status = !v.active ? 'Bot stopped' : !v.running && v.health !== 'starting' ? 'Background process is not responding' :
    health[v.health] ?? 'Starting bot…'
  const code = '/start ' + v.code
  return <div className="tg-settings">
    <div className="tg-card">
      <div className="tg-row">
        <Send aria-hidden />
        <strong>{v.bot ? '@' + v.bot : tr('Telegram bot')}</strong>
        {v.bot && <span role="status" className={v.running && v.health === 'online' ? 'tg-online' : ''}>{tr(status)}</span>}
      </div>
      <small>{tr('The bot runs while the Pult background process is online, even with the window closed. Telegram bot chats are not end-to-end encrypted.')}</small>
      {(!v.bot || (!v.persistent && !v.running)) && <form onSubmit={event => {
        event.preventDefault()
        if (!token.current || busy) return
        const value = token.current.value.trim()
        token.current.value = ''
        if (value) void act({ type: 'connect', token: value })
      }}>
        <label htmlFor="tg-token">{tr('Bot token')}</label>
        <small>{tr('Create a dedicated bot in @BotFather using /newbot. Paste its token here, never in a chat.')}</small>
        <div className="tg-row"><input ref={token} id="tg-token" name="pult-telegram" type="password" maxLength={150}
          required autoComplete="new-password" spellCheck={false} disabled={busy} placeholder="123456789:••••••••" />
          <button type="submit" className="primary" disabled={busy}>{tr('Connect bot')}</button></div>
      </form>}
      <small>{tr(v.persistent ? 'Windows protects the token for this user. Pult starts the bot when you open the app.' :
        'The token stays in memory. After the service stops, connect and pair again.')}</small>
      {v.bot && <div className="tg-row">
        {v.active && <button disabled={busy} onClick={() => void act({ type: 'stop' })}>{tr('Stop')}</button>}
        {v.persistent && (!v.running || !v.active) && <button disabled={busy} onClick={() => void act({ type: 'start' })}>
          {tr(v.active ? 'Restart bot' : 'Start bot')}</button>}
        {confirm === 'forget' ? <>
          <button disabled={busy} onClick={() => void act({ type: 'forget' })}>{tr('Forget bot and revoke access')}</button>
          <button className="plain" onClick={() => ask(undefined)}>{tr('Cancel')}</button>
        </> : <button className="plain" disabled={busy} onClick={() => ask('forget')}>{tr('Disconnect')}</button>}
      </div>}
      {v.owner && <small>{tr('Linked Telegram ID · {0}', v.owner)}</small>}
      {v.bot && <div className="tg-options">
        <div className="tg-row">
          <Languages aria-hidden />
          <label htmlFor="tg-language">{tr('Bot language')}</label>
          <select id="tg-language" disabled={busy} value={v.language} onChange={event =>
            void act({ type:'preferences', scope:v.scope, language:event.currentTarget.value as BotLanguage })}>
            {Object.entries(languages).map(([id,label]) => <option value={id} key={id}>{label}</option>)}
          </select>
        </div>
        <small>{tr('Change menus and notifications here or with /language. Answers keep their original language.')}</small>
        <label className="check"><input type="checkbox" checked={v.protect} disabled={busy}
          onChange={event => void act({ type:'preferences', scope:v.scope, protect:event.currentTarget.checked })} />
          {tr('Block copying and forwarding')}</label>
        <small>{tr('Applies to new bot messages only. When off, Telegram allows both copying and forwarding.')}</small>
      </div>}
    </div>
    {error && <p className="warning" role="alert">{tr(error)}</p>}
    {v.active && !v.owner && <section>
      <h4>{tr('Pair this computer')}</h4>
      {v.candidate ? <><p>{tr('Confirm only your Telegram ID · {0}', v.candidate)}</p>
        <button className="primary" disabled={busy} onClick={() => v.candidate && void act({ type: 'confirm', candidate: v.candidate })}>{tr('Confirm pairing')}</button></> :
        v.code && <><p>{tr('Send this command in a private chat with @{0} within five minutes.', v.bot)}</p>
          <div className="tg-row"><code>{code}</code>
          <button disabled={busy} onClick={async () => {
            try { await navigator.clipboard.writeText(code); copy(code) } catch { copy('') }
          }}>{copied === code ? <Check /> : <Copy />}{tr('Copy')}</button></div></>}
      <button className="plain" disabled={busy} onClick={() => void act({ type: 'pair' })}>{tr('New pairing code')}</button>
    </section>}
    {v.owner && <>
      <section>
        <h4><ShieldCheck aria-hidden />{tr('Telegram access')}</h4>
        <small>{tr('Remote tasks inherit project permissions, including full access if enabled. Answers may reveal earlier context. Only approve actions on this computer.')}</small>
        {(Object.keys(accessLabels) as (keyof typeof accessLabels)[]).map(k =>
          <label className="check" key={k}><input type="checkbox" checked={v.access[k]} disabled={busy}
            onChange={e => k === 'control' && e.currentTarget.checked ? ask('control') :
              configure({ ...v.access, [k]: e.currentTarget.checked })} />{tr(accessLabels[k])}</label>)}
        {confirm === 'control' && <div className="tg-row">
          <button className="primary" disabled={busy} onClick={() => configure({ ...v.access, control: true })}>{tr('Allow remote tasks')}</button>
          <button onClick={() => ask(undefined)}>{tr('Cancel')}</button></div>}
      </section>
      <section>
        <h4><Folder aria-hidden />{tr('Shared projects')}<span>{v.access.projects.length} / {projects?.length ?? 0}</span></h4>
        <small>{tr('Only selected projects share their names, task status and alerts. Use /projects and /chats to choose a chat.')}</small>
        <div className="tg-grid">{projects?.map(p => <label key={p.id} className="check"><input type="checkbox" disabled={busy}
          checked={v.access.projects.includes(p.id)} onChange={() => configure({ ...v.access, projects: toggle(v.access.projects, p.id) })} />{p.name}</label>)}</div>
      </section>
      <section>
        <h4><Bell aria-hidden />{tr('Telegram notifications')}<span>{v.notices.length} / {noticeCount}</span></h4>
        <small>{tr('These switches also appear under /settings in Telegram. They do not change desktop alerts.')}</small>
        {noticeGroups.map(({title, items}) => <fieldset className="tg-group" key={title}>
          <legend>{tr(title)}</legend>
          <div className="tg-grid">{Object.entries(items).map(([id,label]) => <label className="check" key={id}>
            <input type="checkbox" disabled={busy} checked={v.notices.includes(id)}
              onChange={() => configure(v.access, toggle(v.notices, id))} />{tr(label)}</label>)}</div>
          {title === 'Account limits' && <small>{!v.access.limits
            ? tr('Enable quota access to receive these alerts.')
            : tr('A reset that restores an exhausted quota sends one notification even when both options are on.')}</small>}
        </fieldset>)}
      </section>
    </>}
  </div>
}
