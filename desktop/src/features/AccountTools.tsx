import { createContext, useContext, useState, type ReactNode } from 'react'
import { ArrowRightLeft, RefreshCw, X } from 'lucide-react'
import { quotaText, tr } from '../i18n'
import type { Forecasts } from './forecast'
import type { Conversation, Profile, Project, Turn } from '../ipc/workspace'
import { canUse, useWorkspace } from '../state/workspace'
import { useLinks, webBadge } from './webLinks'
import type { Target } from '../state/routing'
import type { Accounts, Model } from './Usage'
import { effortName, generation } from './ModelPicker'
import { nextAccount, projected, verified } from './accountChoice'
import './account-tools.css'

type Pool = { project: Project, profiles: Profile[], accounts: Accounts }

const Suggestions = createContext<{ hidden: ReadonlySet<string>, dismiss: (key: string) => void } | null>(null)

export function AccountSuggestions({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(() => new Set<string>())
  const dismiss = (key: string) => setHidden(previous => new Set(previous).add(key))
  return <Suggestions.Provider value={{ hidden, dismiss }}>{children}</Suggestions.Provider>
}

export function AccountSuggestion({ project, profiles, accounts, chat, current, review, disabled, images, above = 0, forecasts = {}, rows, compare }: Pool & {
  forecasts?: Forecasts, rows?: Turn[], compare?: boolean,
  chat: Conversation, current: Target, review: (p: Profile) => void, disabled: boolean, images?: boolean, above?: number,
}) {
  const suggestions = useContext(Suggestions)!
  const scope = useWorkspace(s => s.data?.draftScope)
  const links = useLinks(scope, project.id)
  const best = nextAccount(project, chat, profiles, accounts, current, Math.floor(Date.now() / 1000), images, forecasts, rows, above)
  const active = accounts[current.id]
  if (!best || (compare && active && best.score <= projected(active, forecasts[current.id]))) return null
  const { profile, model, effort, left, label } = best
  const key = JSON.stringify([project.id, chat.id, current.id, profile.id, active?.windows.map(w => w.reset)])
  if (suggestions.hidden.has(key)) return null
  const remaining = left < 1 ? '<1' : Math.floor(left)
  return <div className="account-suggestion">
    <ArrowRightLeft aria-hidden="true" />
    <div>
      <strong>{tr('Suggested account')} · {profile.name}{webBadge(links, profile.id, accounts[profile.id]?.identity)}</strong>
      <small>{model.label}{effort && ' · ' + effortName(effort)} · {tr('{0}% left · {1}', remaining, quotaText(label))}</small>
      {best.resume && <small>{tr('This account has context from this chat.')}</small>}
      {best.score < left && <small>{tr('Estimated minimum before reset or in one hour · {0}%', Math.floor(best.score))}</small>}
    </div>
    <button className="plain" disabled={disabled} onClick={() => review(profile)}
      aria-label={tr('Review switch to {0}', profile.name)}>{tr('Review switch')}</button>
    <button className="icon" aria-label={tr('Dismiss account suggestion')} title={tr('Dismiss account suggestion')}
      onClick={() => suggestions.dismiss(key)}><X /></button>
  </div>
}

export function ModelComparison({ project, profiles, accounts, chat, refresh, checking, pending }: Pool & {
  chat?: Conversation, refresh: (id: string) => void, checking: ReadonlySet<string>, pending?: string,
}) {
  const [picked, pick] = useState('')
  const [open, setOpen] = useState(false)
  const now = Math.floor(Date.now() / 1000)
  const catalog = new Map<string, Model>()
  if (open) {
    for (const p of profiles) {
      const status = accounts[p.id]
      if (!p.enabled || !verified(status, now)) continue
      for (const model of status.models) catalog.set(model.id, model)
    }
  }
  const selected = catalog.has(picked) ? picked : chat?.model ?? Array.from(catalog.values()).find(m => m.default)?.id
    ?? catalog.keys().next().value ?? ''
  return <details className="quota-settings model-comparison" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{tr('Model availability')}</summary>
    {open && <>
      <div className="quota-tools">
        <label>{tr('Compare model')}
          <select value={selected} disabled={!catalog.size} onChange={event => pick(event.target.value)}>
            {!catalog.has(selected) && <option value={selected}>{selected || tr('No verified models')}</option>}
            {Array.from(catalog.values(), m => <option value={m.id} key={m.id}>{m.label}</option>)}
          </select>
        </label>
        {chat?.model && selected === chat.model && <small>
          {tr('Current chat')}{chat.effort && ' · ' + effortName(chat.effort)}
        </small>}
      </div>
      <small>{tr('Codex reports models for each signed-in account. Checking again also refreshes its limits.')}</small>
      <ul className="model-rows">
        {profiles.map(p => {
          const status = accounts[p.id]
          const loading = checking.has(p.id)
          const ready = p.enabled && verified(status, now)
          const model = ready ? status.models.find(m => m.id === selected) : undefined
          const matches = model && selected === chat?.model && generation(chat, [model]).allowed
          const note = !p.enabled ? tr('Disabled') : p.id === pending ? tr('Continue sign-in')
            : loading || !status ? tr('Checking…') : !ready ? tr('Model list unverified')
            : !model ? tr('Model unavailable') : chat?.model === selected && !matches
              ? tr('Reasoning effort unavailable') : tr('Available')
          return <li key={p.id}>
            <div>
              <strong>{p.name}</strong>
              {!canUse(project, p.id) && <small>{tr('No access')}</small>}
            </div>
            <div>
              <span className={model && !loading && (chat?.model !== selected || matches) ? 'model-available' : ''}>{note}</span>
              {model && <small>
                {model.efforts.map(effortName).join(' · ')}
                {model.efforts.length ? ' · ' : ''}
                {model.images === false ? tr('Text only') : tr('Supports images')}
              </small>}
            </div>
            <button className="icon" aria-label={tr('Check models for {0}', p.name)} title={tr('Check again')}
              disabled={!p.enabled || p.id === pending || loading} onClick={() => refresh(p.id)}>
              <RefreshCw />
            </button>
          </li>
        })}
      </ul>
    </>}
  </details>
}
