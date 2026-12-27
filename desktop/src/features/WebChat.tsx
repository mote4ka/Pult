import { useEffect, useState } from 'react'
import { ArrowRight, Download, Link2, Unlink, UserPlus } from 'lucide-react'
import type { Profile } from '../ipc/workspace'
import { statusText, tr } from '../i18n'
import type { useCliInstall, useLogin } from './Setup'
import { recipient, type Accounts } from './Usage'
import { readLinks, saveLink, type WebLink } from './webLinks'

export interface Connection {
  project: string
  scope?: string
  requested?: string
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
  add: () => void
  autoOpen: boolean
}

export function WebChat({ project, scope, slot, requested, profiles, accounts, preferred, login, installer,
  busy, error, refresh, open, manage, add, autoOpen }: Connection & { slot: number }) {
  const [link, setLink] = useState(() => readLinks(scope, project)[slot])
  const [selection, select] = useState(() => {
    const taken=Object.values(readLinks(scope,project)).map(item=>item?.profile)
    const unused=profiles.filter(p=>!taken.includes(p.id))
    return requested || link?.profile || (unused.some(p=>p.id===preferred) ? preferred : unused[0]?.id)
  })
  const [confirmed, confirm] = useState<string>()
  const [storageError, warn] = useState(false)
  const device = login.device?.project === project ? login.device : undefined
  // Never substitute the first account if a saved profile loses project access.
  const profile = profiles.find(p => p.id === (device?.profile ?? selection))
  const account = profile && accounts[profile.id]
  const waiting = !!device && profile?.id === device.profile
  const locked = busy || !!login.pending || !!installer.progress
  const linked = !!link && link.profile === profile?.id && link.identity === account?.identity
  const changed = !!link && link.profile === profile?.id && !!account?.identity && !linked

  function remember(next?: WebLink) {
    const saved = saveLink(scope, project, slot, next)
    warn(!saved)
    if (saved) setLink(next)
    return saved
  }

  // Only the Web slot that initiated a successful device login may auto-open.
  // useAccounts clears the pending profile and inspects it again after login.
  useEffect(() => {
    if (!confirmed || login.pending || !account) return
    confirm(undefined)
    if (profile?.id !== confirmed || !account.ready || !account.identity || account.stale || changed) return
    if (link && link.profile !== confirmed) return
    if (remember({ profile: confirmed, identity: account.identity }) && autoOpen && !busy) void open(profile)
  }, [confirmed, login.pending, account, profile, autoOpen, busy, open, changed, link])

  const problem = error || (login.error?.id === profile?.id && login.error?.text) ||
    (account?.missingCli && installer.error)
  return <section className="web-connect" aria-label={tr('Pult chat')}>
    <select aria-label={tr('Chat profile')} disabled={locked || !profiles.length} value={profile?.id ?? ''}
      onChange={e => { confirm(undefined); warn(false); login.clear(); select(e.target.value) }}>
      {!profile && <option value="" disabled>{tr('Select profile')}</option>}
      {profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    <button className="icon" disabled={locked} title={tr('Add profile')} aria-label={tr('Add profile')} onClick={add}><UserPlus/></button>
    {link && <button className="icon" disabled={locked} title={tr('Unlink Web {0}', slot)}
      aria-label={tr('Unlink Web {0}', slot)} onClick={() => remember()}><Unlink/></button>}
    {!profile ? <>
      <small>{tr('Choose an available profile or create one for this Web account.')}</small>
      <button onClick={manage}>{tr('Accounts')}</button>
    </> : waiting ? <>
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
      </> : account.ready && account.identity && !account.stale ? <>
        <small className="truncate" title={recipient(account)}>{recipient(account)}</small>
        <button className="primary" disabled={locked} onClick={() => {
          if (linked || (storageError && !link)) { void open(profile); return }
          if (remember({ profile: profile.id, identity: account.identity }) && !link) void open(profile)
        }}>
          {linked || (storageError && !link) ? tr('Open chat') : link ? tr('Relink Web {0}', slot) : tr('Link and open chat')}<ArrowRight />
        </button>
        {changed && <small role="alert">{tr('Sign-in changed. Select the recipient again.')}</small>}
      </> : account.login && !account.identity ? <>
        <small>{tr('Confirm your ChatGPT account for Pult chat.')}</small>
        <button className="primary" disabled={locked} onClick={async () => {
          if (await login.signIn(project, profile.id, 'device')) confirm(profile.id)
        }}><Link2 />{tr('Connect chat')}</button>
      </> : <>
        <small className="warning">{statusText(account.reason) || tr('Could not verify profile')}</small>
        <button disabled={locked} onClick={() => { login.clear(); refresh(profile.id) }}>{tr('Check again')}</button>
      </>}
    {storageError && <small role="alert">{tr('Could not save this link on the device.')}</small>}
    {problem && <small role="alert" className="warning">{problem}</small>}
  </section>
}
