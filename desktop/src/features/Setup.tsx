import { statusText, tr } from '../i18n'
import { useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ArrowRight, Check, Copy, Download, ExternalLink, RefreshCw, SquareTerminal } from 'lucide-react'
import type { Profile } from '../ipc/workspace'
import { Avatar } from './Dialogs'
import { recipient, shouldOfferReauthentication, type Accounts, type Status } from './Usage'
import { useAgents } from '../state/agents'
import { useConsultations } from '../state/consultations'
import { useStreams } from '../state/streams'
import { usePendingTeam } from '../state/team'
import { useWorkspace } from '../state/workspace'

function Command({ text }: { text: string }) {
  const [result, setResult] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setResult(tr("Copied"))
    } catch {
      setResult(tr("Select the command and copy it manually."))
    }
  }
  return <>
    <div className="setup-command">
      <code dir="ltr">{text}</code>
      <button className="plain" onClick={copy} type="button"><Copy />{tr("Copy")}</button>
    </div>
    {result && <small role="status">{result}</small>}
  </>
}

type InstallProgress = { stage: 'download', bytes: number, total: number | null } | { stage: 'unpack' | 'verify' }

type CliUpdate = { current: string, latest: string, available: boolean }

// Keep the download alive when the user changes profiles or leaves the guide.
export function useCliInstall(refresh: () => void, inspecting = false) {
  const current = useRef<Channel<InstallProgress> | null>(null)
  const [progress, setProgress] = useState<InstallProgress>()
  const [error, setError] = useState('')
  const [checked, setChecked] = useState<CliUpdate & { checkedAt: number }>()
  const [checking, setChecking] = useState(false)
  const [updated, setUpdated] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const querying = useRef(false)
  async function check() {
    if (current.current || querying.current) return
    querying.current = true
    setChecking(true)
    setUpdateError('')
    setUpdated(false)
    setChecked(undefined)
    try {
      const checkedAt = Date.now() / 1000
      setChecked({ ...await invoke<CliUpdate>('check_codex_update'), checkedAt })
    } catch (e) {
      setUpdateError(typeof e === 'string' ? statusText(e) : tr("Could not check for updates. Try again."))
    } finally {
      querying.current = false
      setChecking(false)
    }
  }
  async function download(request: CliUpdate | { project: string, profile: string }) {
    if (current.current || querying.current) return
    const upgrade = 'latest' in request
    setUpdateError('')
    setUpdated(false)
    const channel = new Channel<InstallProgress>()
    current.current = channel
    channel.onmessage = event => {
      if (current.current === channel) setProgress(event)
    }
    setError('')
    setProgress({ stage: 'download', bytes: 0, total: null })
    try {
      if (upgrade) {
        const { current, latest } = request
        await invoke('update_codex_cli', { current, latest, progress: channel })
        setChecked({ current: latest, latest, available: false, checkedAt: Date.now() / 1000 })
        setUpdated(true)
      } else {
        await invoke('install_codex_cli', { ...request, progress: channel })
        setChecked(undefined)
      }
      refresh()
    } catch (e) {
      const problem = typeof e === 'string' ? statusText(e) : tr("Could not install Codex CLI. Try again or install it manually.")
      if (upgrade) setUpdateError(problem)
      else setError(problem)
    } finally {
      current.current = null
      setProgress(undefined)
    }
  }
  return {
    install: (project: string, profile: string) => download({ project, profile }),
    upgrade: () => { if (checked?.available) void download(checked) },
    check, checked, checking, inspecting, updated, updateError, progress, error, clear: () => setError(''),
  }
}

export function CliUpdatePanel({ installer, accounts, busy }: {
  installer: ReturnType<typeof useCliInstall>, accounts: Accounts, busy: boolean,
}) {
  const { checking, updated, updateError, progress, upgrade, check } = installer
  const background = useAgents(s => s.tasks.length > 0)
  const consulting = useConsultations(s => s.jobs.some(j => j.status === 'running'))
  const pendingTeam = usePendingTeam()
  const running = useStreams(s => Object.values(s.jobs).some(Boolean))
  const workspaceBusy = useWorkspace(s => s.busy)
  const blocked = busy || installer.inspecting || workspaceBusy || running || consulting || pendingTeam || background
  const statuses = Object.values(accounts)
  const latestProbe = statuses.filter((a): a is Status => !!a?.version && !a.inspectionFailed && !a.stale)
    .sort((a, b) => b.checkedAt - a.checkedAt)[0]
  // A later inspection can observe a system CLI upgrade outside Pult.
  const result = installer.checked
  const checked = result && latestProbe && latestProbe.checkedAt > result.checkedAt &&
    latestProbe.version !== result.current ? undefined : result
  const version = checked?.current ?? latestProbe?.version
  if (!progress && !version && statuses.some(a => a?.missingCli)) return null
  return <section className="cli-update" aria-label="Codex CLI">
    <div className="cli-update-row">
      <strong><SquareTerminal />Codex CLI{version && <bdi>{version}</bdi>}</strong>
      {!progress && <div className="account-actions">
        <button className="plain" disabled={checking} onClick={() => void check()}>
          <RefreshCw />{checking ? tr("Checking for updates…") : tr("Check for CLI updates")}
        </button>
        {checked?.available && <button disabled={blocked} onClick={upgrade}>
          <Download />{tr("Update CLI to {0}", checked.latest)}
        </button>}
      </div>}
    </div>
    {progress ? <InstallStatus progress={progress} /> : checked?.available ? <>
      <small>{tr("All Pult profiles will use this copy. The system CLI stays unchanged.")}</small>
      {blocked && <small className="warning">{tr("Wait for active operations to finish.")}</small>}
    </> : checked && <small role="status">{updated ? tr("CLI updated for all Pult profiles.") :
      tr("No newer stable CLI version is available.")}</small>}
    {updateError && <small className="warning" role="alert">{updateError}</small>}
  </section>
}

function InstallStatus({ progress }: { progress: InstallProgress }) {
  if (progress.stage !== 'download') return <p role="status">
    {progress.stage === 'unpack' ? tr("Extracting Codex CLI…") : tr("Checking that Codex CLI starts…")}
  </p>
  const mib = (bytes: number) => Math.round(bytes / 1048576)
  const { bytes, total } = progress
  return <>
    <p role="status">{tr("Downloading Codex CLI…")}</p>
    <div className="setup-progress">
      <progress aria-label={tr("Codex CLI download")} value={total ? bytes : undefined} max={total ?? undefined} />
      {bytes > 0 && <small>{mib(bytes)}{total ? tr(" of ") + mib(total) : ''} {tr("MiB")}</small>}
    </div>
  </>
}

function ManualInstallation() {
  const mac = /Mac/i.test(navigator.platform)
  const windows = /Win/i.test(navigator.platform)
  const npm = 'npm install -g @openai/codex'
  const brew = 'brew install --cask codex'
  return <details>
    <summary>{tr("Install manually")}</summary>
    {mac && <><p>{tr("If you use Homebrew, open Terminal and run this command.")}</p><Command text={brew} /></>}
    <p>{mac ? tr("You can also install Codex CLI with npm.") : windows ? tr("Open PowerShell.") : tr("Open a terminal.")} {tr("This command requires Node.js and npm.")}</p>
    <Command text={npm} />
    <p>{tr("Check the CLI version. If you see a version number, click Check installation.")}</p>
    <Command text="codex --version" />
    <p>{tr("If Pult still can't find Codex CLI, quit and reopen Pult.")}</p>
  </details>
}

function VerificationHelp() {
  return <details>
    <summary>{tr("OpenAI asks for a phone number")}</summary>
    <p>{tr("OpenAI may require separate phone verification. An authenticator app code won't work for this step.")}</p>
    <p>{tr("If phone verification fails, stop signing in. Your profile will be saved. Visit help.openai.com for help.")}</p>
  </details>
}

// The browser flow outlives the guide. Navigating away must keep cancellation available.
export function useLogin() {
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<{ id: string, text: string }>()
  const current = useRef<Channel<string> | null>(null)
  const [url, setUrl] = useState('')
  const [copied, mark] = useState(false)
  async function copy(attempt = current.current, address = url, id = pending) {
    if (!attempt || !address || attempt !== current.current) return
    try {
      await navigator.clipboard.writeText(address)
      if (attempt === current.current) { mark(true); setError(undefined) }
    } catch {
      if (attempt === current.current) setError({ id: id ?? '', text: tr("Could not copy the link. Try again.") })
    }
  }
  async function signIn(project: string, profile: string, copyOnly = false, reauth = false) {
    if (pending || current.current) return
    const link = new Channel<string>()
    current.current = link
    mark(false)
    link.onmessage = value => {
      if (link !== current.current) return
      setUrl(value)
      if (copyOnly) void copy(link, value, profile)
    }
    setPending(profile)
    setError(undefined)
    try {
      await invoke('login_profile', { project, profile, copyOnly, link, ...(reauth ? { reauth: true } : {}) })
    } catch (e) {
      setError({ id: profile, text: typeof e === 'string' ? statusText(e) : tr("Sign-in incomplete. Use the terminal command.") })
    } finally {
      current.current = null
      setUrl('')
      mark(false)
      setPending(undefined)
    }
  }
  async function stop() {
    if (!pending) return
    try {
      await invoke('cancel_turn', { operation: 'login:' + pending })
    } catch {
      setError({ id: pending, text: tr("Could not stop sign-in. Wait for this attempt to finish.") })
    }
  }
  return { pending, error, signIn, stop, copied, canCopy: !!url, copy: () => copy(), clear: () => setError(undefined) }
}

interface Props {
  profiles: Profile[]
  profile: Profile
  status: Status | undefined
  allowed: boolean
  busy: boolean
  project: string
  login: ReturnType<typeof useLogin>
  installer: ReturnType<typeof useCliInstall>
  choose: (profile: string) => void
  close: () => void
  refresh: () => void
  enable: () => void
  access: () => void
  proxy: () => void
  hasProxy: boolean
  chat: () => void
}

export function Setup({ profiles, profile, status, allowed, busy, project, login, installer,
  choose, close, refresh, enable, access, chat, proxy, hasProxy }: Props) {
  const waiting = login.pending === profile.id
  const problem = login.error?.id === profile.id && login.error.text
  const [checked, setChecked] = useState(false)
  const step = status?.ready ? 3 : waiting || status?.login || status?.version ? 2 : 1
  const locked = busy || waiting || !!installer.progress || installer.checking
  const retry = (title: string) => <button className="primary" disabled={locked}
    onClick={() => { login.clear(); setChecked(true); refresh() }}><RefreshCw />{title}</button>

  return <section className="setup" aria-label={tr("Connect an account")}>
    <div className="setup-bar">
      <button className="plain" disabled={busy} onClick={close}><ArrowLeft />{tr("All profiles")}</button>
      <label>{tr("Profile")}
        <select value={profile.id} disabled={busy} onChange={e => choose(e.target.value)}>
          {profiles.map(p => <option value={p.id} key={p.id}>{p.name} · ChatGPT{p.enabled ? '' : tr(" · disabled")}</option>)}
        </select>
      </label>
    </div>
    <div className="setup-card">
      <ol aria-label={tr("Connection steps")}>
        {[tr("Installation"), tr("Sign-in"), tr("Chat")].map((title, index) =>
          <li key={title} aria-current={index + 1 === step ? 'step' : undefined} className={index + 1 < step ? 'done' : ''}>
            <span>{index + 1 < step ? <Check /> : index + 1}</span>{title}
          </li>)}
      </ol>
      <div className="setup-body">
        <div className="setup-service"><Avatar />ChatGPT · {profile.name}
          <button type="button" className="plain ml-auto" onClick={proxy} disabled={locked}>{tr('Profile proxy')}</button>
        </div>
        {waiting ? <>
          <h2>{tr("Complete sign-in in your browser")}</h2>
          <p role="status">{tr("Choose the ChatGPT account for “{0}”. Pult waits up to 10 minutes for confirmation. If the link expires sooner, sign in again. Open it in a browser on this computer and keep it private.", profile.name)}</p>
          {problem && <p className="warning" role="alert">{problem}</p>}
          <div className="setup-actions">
            <button disabled={!login.canCopy} onClick={() => void login.copy()}>{login.copied ? <Check /> : <Copy />}{tr("Copy link")}</button>
            <button className="plain" onClick={login.stop}>{tr("Stop sign-in")}</button>
          </div>
          {login.copied && <small role="status">{tr("Link copied")}</small>}
          <VerificationHelp />
        </> : !profile.enabled ? <>
          <h2>{tr("Profile disabled")}</h2>
          <p>{tr("Enable “{0}” to check sign-in. The profile will be available in all projects that allow it.", profile.name)}</p>
          <button className="primary" disabled={locked} onClick={enable}>{tr("Enable profile")}</button>
        </> : !allowed ? <>
          <h2>{tr("Profile unavailable in this project")}</h2>
          <p>{tr("Allow “{0}” in access settings or choose another profile.", profile.name)}</p>
          <button className="primary" disabled={locked} onClick={access}>{tr("Manage access")}</button>
        </> : !status ? <h2 role="status">{tr("Checking profile…")}</h2>
          : status.missingCli ? <>
            <h2>{tr("Set up Codex CLI")}</h2>
            <p>{tr("Codex CLI is required for ChatGPT sign-in and chat. One installation works for all profiles.")}</p>
            {installer.progress ? <InstallStatus progress={installer.progress} /> : <>
              <p>{tr("Pult downloads the OpenAI package from npm, verifies it and saves it in its own folder. No Node.js required.")}</p>
              {installer.error ? <p className="warning" role="alert">{installer.error}</p> :
                checked && <p role="status">{tr("Pult can't find Codex CLI yet. If you installed it manually, restart Pult.")}</p>}
              <div className="setup-actions">
                <button className="primary" disabled={locked || !!login.pending}
                  onClick={() => { setChecked(false); void installer.install(project, profile.id) }}>
                  <Download />{installer.error ? tr("Retry installation") : tr("Install Codex CLI now")}
                </button>
                <button disabled={locked} onClick={() => { installer.clear(); setChecked(true); refresh() }}>
                  <RefreshCw />{tr("Check installation")}
                </button>
              </div>
              <ManualInstallation />
            </>}
          </> : status.login ? <>
            <h2>{tr("Sign in to ChatGPT")}</h2>
            <p>{tr("Choose the account in your browser. Enter your password and verification code only on the provider's website.")}</p>
            {profile.id !== profile.provider && <p>{tr("This profile has its own sign-in. If the browser selected a different account, switch before confirming.")}</p>}
            {problem && <p className="warning" role="alert">{problem}</p>}
            {login.pending && <button className="plain" onClick={() => login.pending && choose(login.pending)}>{tr("Return to current sign-in")}</button>}
            <div className="setup-actions">
              <button className="primary" disabled={locked || !!login.pending} onClick={() => void login.signIn(project, profile.id)}><ExternalLink />{tr("Sign in with ChatGPT")}</button>
              <button disabled={locked || !!login.pending} onClick={() => void login.signIn(project, profile.id, true)}><Copy />{tr("Copy link")}</button>
              <button disabled={locked} onClick={() => { login.clear(); refresh() }}>{tr("Check sign-in")}</button>
            </div>
            <VerificationHelp />
            <details>
              <summary>{tr("Sign in via terminal")}</summary>
              {hasProxy && <p className="warning">{tr("The manual terminal command does not include your profile proxy.")}</p>}
              <p>{tr("Run the entire command in")} {/Win/i.test(navigator.platform) ? 'PowerShell' : tr("the terminal")}{tr(". It applies to “{0}”. Finish in your browser, then click Check sign-in.", profile.name)}</p>
              <Command text={status.login} />
            </details>
          </> : status.ready ? <>
            <h2>{tr("Ready to chat")}</h2>
            <p>{recipient(status)}</p>
            <p>{tr("Check that the right account is selected. You can add the subscription date later.")}</p>
            <button className="primary" disabled={locked} onClick={chat}>{tr("Open chat")} <ArrowRight /></button>
          </> : <>
            <h2>{status.identity ? tr("Signed in, chat unavailable") : tr("Could not verify profile")}</h2>
            {status.user && <p>{recipient(status)}</p>}
            <p role="status">{statusText(status.reason) || tr("Check your connection and CLI version.")}</p>
            {retry(tr("Check again"))}
          </>}
        {!waiting && profile.enabled && allowed && shouldOfferReauthentication(status) && <div className="reauth">
          <small>{tr("Sign back in with the original account to keep using its chats. For a different account, add a profile.")}</small>
          {problem && <p className="warning" role="alert">{problem}</p>}
          <div className="setup-actions">
            <button disabled={locked || !!login.pending} onClick={() => void login.signIn(project, profile.id, false, true)}>
              <ExternalLink />{tr("Sign in again")}
            </button>
            <button className="plain" disabled={locked || !!login.pending} onClick={() => void login.signIn(project, profile.id, true, true)}>
              <Copy />{tr("Copy link")}
            </button>
          </div>
        </div>}
      </div>
    </div>
    <p className="setup-foot"><SquareTerminal />{tr("For another account, choose All profiles → Add profile.")}</p>
  </section>
}
