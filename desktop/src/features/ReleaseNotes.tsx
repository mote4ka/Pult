import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { tr, type MessageKey } from '../i18n'
import { AppIcon } from './AppIcon'

const key = 'pult.release.seen'
const version = import.meta.env.VITE_PULT_VERSION
const changes: [string, MessageKey][] = [
  ['0.39.5', 'Follow system appearance with black and light Codex themes. Attach a selected screen area on Mac.'],
  ['0.39.4', 'Review a fresh project brief when switching Web accounts and requeue interrupted Ollama steps.'],
  ['0.39.3', 'Turn selected Codex Web text into an editable shared memory draft on Mac.'],
  ['0.39.2', 'Fill a shared memory draft from a Pult chat or project and review it before saving.'],
  ['0.39.1', 'The message queue rechecks your account after sleep before sending.'],
  ['0.39.0', 'See linked account limits and switch Web profiles with pinned notes directly in chat.'],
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
  ['0.33.1', "Fixed an Orchestrator crash on send. The leader now sees each quota window and reset time. Earlier transfers keep their labels after interruptions."],
  ['0.33.0', "Check a proposed Python file offline in Docker and review failed attempts."],
  ['0.33.0', "Enable Orchestrator in chat. Your active account decides what to delegate, assigns work in parallel and reviews the changes before you apply them."],
  ['0.32.16', "Right-click the subagents button to set the limit. Context review now selects the latest interruption and saved steps."],
  ['0.32.15', "Install shared skills from a folder, ZIP or TAR archive. Choose an ordered account pool for a night task."],
  ['0.32.14', "See chat, assistant and cache usage in Accounts and under each reply."],
  ['0.32.13', "Save project checks as quick actions and run them locally without a model."],
  ['0.32.12', "Find local Codex skills, group them and compare them with a GitHub repository without moving any files."],
  ['0.32.11', "Install all available skills from a GitHub repository in one click. Shared skills are grouped by repository."],
  ['0.32.10', "GitHub results show a description and skill count. Expand a repository to review its SKILL.md files."],
  ['0.32.9', "Drag the sidebar divider to preview the width. Release it to resize all chats at once."],
  ['0.32.9', "Switch accounts with your draft and files. Restoring a backup now brings back agent images."],
  ['0.32.9', "Filter GitHub repositories by stars, choose a page size and open skills from large repositories."],
  ['0.32.8', "Faster skill search, compact chat indicators and image previews in agent steps and replies."],
  ['0.32.7', "Search GitHub for individual skills and install them for all accounts. New profiles check the shared library automatically."],
  ['0.32.6', 'Review step answers as separate Git copies and apply one file at a time.'],
  ['0.32.6', "In Settings → Skills, browse installed packs and standalone skills. Install individual skills from GitHub for all accounts."],
  ['0.32.5', 'Watch a plan in another window, pause after active steps and copy selected results as Markdown.'],
  ['0.32.5', "Install skills from GitHub once for Codex and Ollama. Browse by repository or group existing skills in Settings."],
  ['0.32.4', 'Assign a plan step to Codex and review its input before sending.'],
  ['0.32.4', "Set a default assistant in Settings and override it for individual chats."],
  ['0.32.4', "Telegram shows quota bars and time to reset, with a single alert when a reset restores access."],
  ['0.32.4', "Snow now scrolls with messages. The shield in the toolbar opens agent permissions."],
  ['0.32.3', 'Draft a plan with Ollama or by hand, pin decisions to steps and review each attempt.'],
  ['0.32.3', "Manage Codex skills by profile in Settings and choose skills in project chats."],
  ['0.32.2', "Pult Service keeps night tasks running after you close the app."],
  ['0.32.2', "Subagents can read project files. Set their limit in General and see active time in chat."],
  ['0.32.2', "Night mode can resume a task once after a verified quota reset on the same account."],
  ['0.32.2', "Manage personal memory in Settings. Choose which chats receive your preferences and review suggestions from Codex."],
  ['0.32.1', 'When an Ollama model changes, earlier messages stay visible and are left out of new requests.'],
  ['0.32.1', "Group usage by model in Accounts to see token totals and shares."],
  ['0.32.1', "Drag the divider between chats to resize them. Double-click it to equalize their widths."],
  ['0.32.1', "Choose an assistant in the model menu to delegate routine checks."],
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
    <AppIcon size={44} />
    <h2 id="release-title">{tr("What's new")} · Pult {version}</h2>
    {changes.filter(([v]) => !previous || v === version.split('-')[0] || newer(v,previous)).map(([v, item]) =>
      <p key={item}><strong>{v}</strong> {tr(item)}</p>)}
    <button className="primary" autoFocus onClick={close}>{tr('Done')}</button>
  </dialog>
}
