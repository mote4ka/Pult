import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { tr, type MessageKey } from '../i18n'
import mark from '../../mark.svg'

const key = 'pult.release.seen'
const version = import.meta.env.VITE_PULT_VERSION
const changes: [string, MessageKey][] = [
  ['0.38.0', 'Preview pinned notes when switching Web accounts and attach them to a linked Pult chat.'],
  ['0.37.2', 'Save chat replies to project memory and review optional local summaries from Ollama.'],
  ['0.37.1', 'Share the project note and all saved entries with every step in an agent plan.'],
  ['0.37.0', 'Share selected project notes between Web accounts and agents, with a preview before copying.'],
  ['0.36.6', 'Switch between Web accounts in the same window and use linked profiles in project chat.'],
  ['0.36.5', 'Match plan steps to local models and review optional Codex suggestions against your budget.'],
  ['0.36.4', "Choose decisions and notes for an encrypted transfer and review conflicts before saving."],
  ['0.36.3', 'Choose which replies a step receives and copy a diagnostic log without message text.'],
  ['0.36.2', "Review files from one answer separately and test selected Python modules together in Docker."],
  ['0.36.1', "Review plan attempts by model and study PDF extracts with page references and flashcards."],
  ['0.36.0', "Transfer an encrypted plan and keep both versions locally when they conflict."],
  ['0.35.0', "Search a linked folder, review edits, test Python drafts and undo individual file changes."],
  ['0.34.0', "Set time and Codex token thresholds for a plan or choose Ollama only."],
  ['0.33.0', "Check a proposed Python file offline in Docker and review failed attempts."],
  ['0.32.6', 'Review step answers as separate Git copies and apply one file at a time.'],
  ['0.32.5', 'Watch a plan in another window, pause after active steps and copy selected results as Markdown.'],
  ['0.32.4', 'Assign a plan step to Codex and review its input before sending.'],
  ['0.32.3', 'Draft a plan with Ollama or by hand, pin decisions to steps and review each attempt.'],
  ['0.32.2', "Pult Service keeps night tasks running after you close the app."],
  ['0.32.2', "Subagents can read project files. Set their limit in General and see active time in chat."],
  ['0.32.2', "Night mode can resume a task once after a verified quota reset on the same account."],
  ['0.32.1', 'When an Ollama model changes, earlier messages stay visible and are left out of new requests.'],
  ['0.32.0', 'Run independent Ollama agents together and let an editor wait for their replies.'],
  ['0.31.2', 'On Mac, use the Go menu to switch views. Link a Web profile from the chat recipient list.'],
  ['0.31.1', 'Open Codex Web in the workspace or choose Ollama in a project chat.'],
  ['0.31.0', 'Save decisions with sources and choose which ones to share with one agent or Codex.'],
  ['0.30.5', 'After a request finishes, you can back up the workspace even if a child process still has the lock file open.'],
  ['0.30.4', 'Chat tabs now share the project toolbar. Quotas refresh during tasks, and you can choose the Telegram bot language.'],
  ['0.30.3', 'Drag chat tabs to split the workspace. Subagent settings stay on for each chat and account.'],
  ['0.30.3', 'See monthly token usage, statistics, quota history and forecasts in Accounts.'],
  ['0.30.2', 'The Telegram bridge keeps running when the Pult window closes. Manage it in Settings → Telegram.'],
  ['0.30.1', 'Choose a project and chat, send requests and stop background tasks from your private bot.'],
  ['0.30.0', 'Telegram alerts for project tasks, quota changes and subscription dates.'],
  ['0.29.1', 'Choose, preview or mute the task completion sound in Settings → Notifications.'],
  ['0.29.0', "Recover partial replies and review interrupted tasks with another account."],
  ['0.28.2', "Run independent Codex subagents with their own account, model and reasoning effort."],
  ['0.28.1', "See connection stages, proxy latency and periods without Codex activity."],
  ['0.28.0', 'Delegate work to Codex subagents and follow their activity on the right.'],
  ['0.27.2', 'Schedule one-time, daily or weekly tasks with your approval.'],
  ['0.27.1', 'Link tasks and check for conflicting file edits across agents.'],
  ['0.27.0', 'Queue messages while Codex works. Edit, reorder or pause them before they are sent.'],
  ['0.26.11', 'Codex uses the profile proxy before the system proxy. SOCKS5 connections are checked before sending.'],
  ['0.26.10', 'Paste a proxy line, review the login and password, and measure TCP latency to the proxy.'],
  ['0.26.9', 'Set a proxy for each Codex profile and check its outgoing IP and location.'],
  ['0.26.9', 'Link multiple folders, change permissions during a reply and pick the next model. Full access now includes external local paths.'],
  ['0.26.4', "Toggle speed without changing the model or reasoning effort. The slider follows your theme's accent color."],
  ['0.26.0', 'Browse files, review diffs, commit or push from the project toolbar. Open two chats side by side to work in parallel.'],
  ['0.25.0', 'Reconnect to active agents, review their progress and send follow-ups after reopening Pult.'],
  ['0.24.1', 'Updates can wait for active tasks. On Windows, Pult checks the new launch and can restore the previous EXE.'],
]

function parts(v: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(v)
  return match ? [...match.slice(1,4).map(Number), Number(match[4] ?? Infinity)] : []
}
export function newer(a: string, b: string) {
  const x = parts(a), y = parts(b)
  if (!x.length || !y.length) return false
  const i = x.findIndex((value, index) => value !== y[index])
  return i >= 0 && x[i]! > y[i]!
}

export function Startup({ fresh }: { fresh: boolean }) {
  const [previous] = useState(() => {
    try { return localStorage.getItem(key) } catch { return version }
  })
  const [open, show] = useState(() => !fresh && (previous ? newer(version, previous) : true))
  useEffect(() => {
    if (isTauri()) void invoke('startup_ready').catch(() => {})
    if (!open) {
      try { localStorage.setItem(key, version) } catch { /* Optional local preference. */ }
    }
  }, [open])
  return open ? <ReleaseNotes previous={previous} close={() => show(false)} /> : null
}

export function ReleaseNotes({ close, previous }: { close: () => void, previous?: string | null }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={dialog} className="release-notes" aria-labelledby="release-title" onCancel={close}>
    <img src={mark} width="44" height="44" alt="" />
    <h2 id="release-title">{tr("What's new")} · Pult {version}</h2>
    {changes.filter(([v]) => !previous || v === version.split('-')[0] || newer(v,previous)).map(([v, item]) =>
      <p key={item}><strong>{v}</strong> {tr(item)}</p>)}
    <button className="primary" autoFocus onClick={close}>{tr('Done')}</button>
  </dialog>
}
