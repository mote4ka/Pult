import { useEffect, useState } from 'react'
import { ArrowRight, Download, Link2 } from 'lucide-react'
import type { Profile } from '../ipc/workspace'
import { statusText, tr } from '../i18n'
import type { useCliInstall, useLogin } from './Setup'
import { recipient, type Accounts } from './Usage'

export interface Connection {
  project: string
  profiles: Profile[]
  accounts: Accounts
  preferred: string
  login: ReturnType<typeof useLogin>
  installer: ReturnType<typeof useCliInstall>
  busy: boolean
  error: string
  refresh: (id: string) => void
  open: (profile: Profile) => Promise<void>
  manage: () => void
  autoOpen: boolean
}

export function WebChat({ project, profiles, accounts, preferred, login, installer,
  busy, error, refresh, open, manage, autoOpen }: Connection) {
  const [selection, select] = useState(preferred)
  const [confirmed, confirm] = useState<string>()
  const device = login.device?.project === project ? login.device : undefined
  const profile = profiles.find(p => p.id === (device?.profile ?? selection)) ?? profiles[0]
  const account = profile && accounts[profile.id]
  const waiting = !!device && profile?.id === device.profile
  const locked = busy || !!login.pending || !!installer.progress

  // Only the tab that initiated sign-in can advance, after a fresh CLI check.
  // Never switch a conversation that has history, drafts or a running request.
  useEffect(() => {
    if (!confirmed || login.pending || !account) return
    confirm(undefined)
    if (profile?.id === confirmed && account.ready && autoOpen && !busy) void open(profile)
  }, [confirmed, login.pending, account, profile, autoOpen, busy, open])

  if (!profile) return <section className="web-connect">
    <small>{tr("No accounts available. Enable a profile in the pool or check project access.")}</small>
    <button onClick={manage}>{tr('Accounts')}</button>
  </section>

  const problem = error || (login.error?.id === profile.id && login.error.text) ||
    (account?.missingCli && installer.error)
  return <section className="web-connect" aria-label={tr('Pult chat')}>
    <select aria-label={tr('Chat profile')} disabled={locked} value={profile.id}
      onChange={e => { confirm(undefined); login.clear(); select(e.target.value) }}>
      {profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    {waiting ? <>
      {device.code ? <>
        <small>{tr('Enter this code only at auth.openai.com/codex/device')}</small>
        <code dir="ltr">{device.code}</code>
      </> : <small role="status">{tr('Requesting device code…')}</small>}
      <button className="plain" onClick={login.stop}>{tr('Stop sign-in')}</button>
    </> : login.pending ? <button onClick={manage}>{tr('Return to current sign-in')}</button>
      : !account ? <small role="status">{tr('Checking profile…')}</small>
      : account.missingCli ? <>
        <small>{tr('Pult chat requires Codex CLI.')}</small>
        <button disabled={locked} onClick={() => void installer.install(project, profile.id)}>
          <Download />{installer.progress ? tr('Downloading Codex CLI…') : tr('Install Codex CLI now')}
        </button>
      </> : account.ready ? <>
        <small className="truncate" title={recipient(account)}>{recipient(account)}</small>
        <button className="primary" disabled={locked} onClick={() => void open(profile)}>
          {tr('Open chat')}<ArrowRight />
        </button>
      </> : account.login && !account.identity ? <>
        <small>{tr('Confirm your ChatGPT account for Pult chat.')}</small>
        <button className="primary" disabled={locked} onClick={async () => {
          if (await login.signIn(project, profile.id, 'device')) confirm(profile.id)
        }}><Link2 />{tr('Connect chat')}</button>
      </> : <>
        <small className="warning">{statusText(account.reason) || tr('Could not verify profile')}</small>
        <button disabled={locked} onClick={() => { login.clear(); refresh(profile.id) }}>{tr('Check again')}</button>
      </>}
    {problem && <small role="alert" className="warning">{problem}</small>}
  </section>
}
