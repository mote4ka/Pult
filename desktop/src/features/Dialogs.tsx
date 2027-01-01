import { locale, tr } from '../i18n'
import { invoke } from '@tauri-apps/api/core'
import { describe } from '../ipc/workspace'
import { syncSharedSkills } from './SkillLibrary'
import { currentBuild } from './Updates'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Check, FolderOpen, SquareTerminal, Trash2, X } from 'lucide-react'
import type { Change, ChatFolder, Conversation, EventKind, Profile, Project, Snapshot } from '../ipc/workspace'
import { ProxyEditor, proxyDraft, proxySettings } from './ProxyEditor'
import { Repository, WorkFolder } from './Repository'
import { canUse, useWorkspace } from '../state/workspace'

export function Avatar() {
  return <span className="avatar"><SquareTerminal /></span>
}

export type Dialog =
  | { kind: 'newGroup', project: string }
  | { kind: 'renameGroup', group: ChatFolder, remove?: boolean }
  | { kind: 'files' | 'deleteProject' | 'renameProject' | 'note' | 'access', project?: string }
  | { kind: 'task' | 'renameChat' | 'moveChat' | 'deleteChat', chat: Conversation }
  | { kind: 'newProject' | 'newProfile' | 'import' | 'about' }
  | { kind: 'renameProfile' | 'deleteProfile' | 'pool' | 'subscription' | 'proxy', profile: Profile }

const titles = {
  deleteProfile: "Delete profile?", deleteChat: "Delete chat?", deleteProject: "Delete project?",
  files: "Working folder", newGroup: "New chat folder", renameGroup: "Edit folder", moveChat: "Move chat",
  task: "Task card",
  renameChat: "Chat name",
  newProject: "New project", renameProject: "Project name",
  newProfile: "New profile", renameProfile: "Profile name",
  pool: "Disable profile?", access: "Project access",
  proxy: "Profile proxy", subscription: "Subscription date", note: "Project note",
  import: "Import chat history", about: "About Pult",
} as const

interface Props { proxyChanged?: (id:string) => void, model: Dialog, data: Snapshot, project: Project, close: () => void, created: (profile: string) => void }

export function Dialogs({ model, data, project, close, created, proxyChanged }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const { busy: saving, error, save } = useWorkspace()
  const [system, setSystem] = useState(false)
  const [picked, setPicked] = useState<{ token: string, paths: string[] }>()
  const [choosing, choose] = useState(false)
  const busy = saving || choosing
  const deleting = model.kind === 'deleteProfile' || model.kind === 'deleteChat' || model.kind === 'deleteProject'
  async function pickFolder() {
    choose(true)
    useWorkspace.getState().clearError()
    try {
      const next = await invoke<{ token: string, paths: string[] } | null>('pick_project_folder')
      if (next) {
        const previous = picked?.paths[0]?.split(/[\\/]/).at(-1)?.slice(0, 60)
        if (!name.trim() || name === previous) setName(next.paths[0]?.split(/[\\/]/).at(-1)?.slice(0, 60) ?? '')
        setPicked(next)
      }
    } catch (e) { useWorkspace.setState({ error: describe(e) }) }
    finally { choose(false) }
  }
  const profile = 'profile' in model ? model.profile : undefined
  const savedProxy = model.kind === 'proxy' ? data.proxies?.[model.profile.id] : undefined
  const [proxy, editProxy] = useState(() => proxyDraft(savedProxy))
  const hiddenName = model.kind === 'renameProfile' && useWorkspace.getState().data?.profiles.find(p => p.id === profile?.id)?.name !== profile?.name
  const [destination, move] = useState(model.kind === 'moveChat' ? model.chat.group ?? '' : '')
  const [remove, setRemove] = useState(model.kind === 'renameGroup' && !!model.remove)
  const [name, setName] = useState(hiddenName ? '' : profile?.name ?? (model.kind === 'renameGroup' ? model.group.name : model.kind === 'renameChat' ? model.chat.title : model.kind === 'renameProject' ? project.name : ''))
  const [restricted, restrict] = useState(project.restricted)
  const [task, setTask] = useState(model.kind === 'task' ? model.chat.task : { goal: '', decisions: '', next: '' })
  const [blocked, block] = useState(project.blocked)
  const [allowed, allow] = useState(project.allowed)
  const [text, setText] = useState(project.note)
  const [event, setEvent] = useState<EventKind>(profile?.eventKind ?? 'renewal')
  const [date, setDate] = useState(profile?.eventDate ?? '')
  useEffect(() => {
    const node = box.current!
    node.showModal()
    if (deleting || remove) node.querySelector<HTMLButtonElement>('.cancel')?.focus()
    else node.querySelector<HTMLInputElement | HTMLTextAreaElement>('input[type=text],textarea')?.focus()
    return () => node.close()
  }, [])

  async function submit(change: Change) {
    if (!await save(change)) return
    close()
    if (change.type === 'setProxy') proxyChanged?.(change.profile)
    if (change.type === 'createProfile' || change.type === 'restoreSystemProfile') {
      const added = useWorkspace.getState().data?.profiles.find(p => !data.profiles.some(old => old.id === p.id))
      if (added) {
        created(added.id)
        // The account is already saved. A repair failure must never resubmit it.
        void syncSharedSkills(added.id).catch(e => {
          if (!useWorkspace.getState().error) useWorkspace.setState({ error: tr('Check shared skills in Settings. {0}', describe(e)) })
        })
      }
    }
  }
  function change(): Change | null {
    switch (model.kind) {
      case 'newGroup': return { type: 'newGroup', project: model.project, name }
      case 'renameGroup': return remove ? { type: 'removeGroup', id: model.group.id } : { type: 'renameGroup', id: model.group.id, name }
      case 'moveChat': return destination === 'new'
        ? { type: 'newGroup', project: model.chat.project, name, chat: model.chat.id }
        : { type: 'moveChat', id: model.chat.id, group: destination || null }
      case 'files': return null
      case 'renameChat': return { type: 'renameChat', id: model.chat.id, name }
      case 'deleteProject': return { type: 'deleteProject', id: project.id }
      case 'deleteChat': return { type: 'deleteChat', id: model.chat.id }
      case 'newProject': return { type: 'createProject', name, ...(picked ? { folder: picked.token } : {}) }
      case 'renameProject': return { type: 'renameProject', id: project.id, name }
      case 'proxy': return { type: 'setProxy', profile: model.profile.id, proxy: proxySettings(proxy, savedProxy) }
      case 'deleteProfile': return { type: 'deleteProfile', id: model.profile.id }
      case 'newProfile': return system ? { type: 'restoreSystemProfile', name } : { type: 'createProfile', provider: 'codex', name, ...(proxy.enabled ? {proxy: proxySettings(proxy)!} : {}) }
      case 'renameProfile': return { type: 'renameProfile', id: model.profile.id, name }
      case 'pool': return { type: 'pool', profile: model.profile.id, enabled: false }
      case 'task': return { type: 'taskCard', id: model.chat.id, task }
      case 'access': return { type: 'access', project: project.id, restricted, allowed, blocked }
      case 'note': return { type: 'note', project: project.id, text }
      case 'subscription': return { type: 'subscription', profile: model.profile.id, event: date ? { kind: event, date } : null }
      case 'import': return { type: 'import' }
      case 'about': return null
    }
  }

  const affected = profile ? data.projects.filter(p => canUse(p, profile.id)) : []
  const pinLost = restricted && project.pinned && !allowed.includes(project.pinned)
  const kind = model.kind
  const confirm = kind === 'deleteProfile' ? tr("Delete profile") : deleting ? (kind === 'deleteChat' ? tr("Delete chat") : tr("Delete project")) : remove ? tr("Delete folder") : kind === 'moveChat' ? tr("Move") : kind === 'files' ? tr("Done") : kind === 'pool' ? tr("Disable") : kind === 'import' ? tr("Import data")
    : kind === 'newProfile' ? tr("Continue") : kind === 'about' ? tr("Got it") : kind.startsWith('new') ? tr("Create") : tr("Save")

  return <dialog ref={box} aria-labelledby="modal-title" onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <form onSubmit={e => {
      e.preventDefault()
      const edit = change()
      if (edit) void submit(edit)
      else close()
    }}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="modal-title">{remove ? tr("Delete folder?") : tr(titles[kind])}</h2>
        <button type="button" className="icon" aria-label={tr("Close")} onClick={close} disabled={busy}><X /></button>
      </div>
      {model.kind === 'deleteProfile' && <>
        <p>{tr('Remove “{0}” from Pult? Its chats will stay, but its proxy, project access and active session links will be removed.', model.profile.name)}</p>
        <p className="warning">{tr("This does not sign out of Codex or delete CLI files. Unsent drafts for this profile may become inaccessible.")}</p>
      </>}
      {kind === 'newProfile' && <>
        {!data.profiles.some(p => p.id === 'codex') && <label className="check">
          <input type="checkbox" checked={system} onChange={e => setSystem(e.target.checked)} />
          {tr('Reconnect the system Codex profile')}
        </label>}
        <p>{tr("Name your profile, for example “Study”. Next, sign in to ChatGPT in your browser. You don't need a password here.")}</p>

      </>}
      {kind === 'files' && <WorkFolder project={project} />}
      {model.kind === 'moveChat' && <label>{tr("Chat folder")}
        <select value={destination} onChange={e => move(e.target.value)}>
          <option value="">{tr("No folder")}</option>
          {data.projects.find(p => p.id === model.chat.project)?.groups?.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          <option value="new">{tr("New folder…")}</option>
        </select>
      </label>}
      {model.kind === 'renameGroup' && remove && <p>{tr("Folder “{0}” will be removed. Its chats will stay in the project outside any folder.", model.group.name)}</p>}
      {!remove && (destination === 'new' || kind === 'newGroup' || kind === 'renameGroup' || kind === 'renameChat' || kind === 'newProject' || kind === 'renameProject' || kind === 'newProfile' || kind === 'renameProfile') &&
        <label>{tr("Name")}<input type="text" maxLength={60} required pattern=".*\S.*" value={name}
          placeholder={kind === 'newProfile' ? tr("Work") : tr("Name")} onChange={e => setName(e.target.value)} /></label>}
      {model.kind === 'proxy' && <p>{model.profile.name}</p>}
      {(kind === 'proxy' || (kind === 'newProfile' && !system)) && <ProxyEditor profile={profile?.id} saved={savedProxy} draft={proxy} change={editProxy} />}
      {kind === 'newProject' && <div className="folder-picker">
        <label>{tr("Working folder")} <small>{tr("optional")}</small></label>
        <div className="flex items-center gap-2">
          <button type="button" className="folder-choice" disabled={busy} onClick={() => void pickFolder()}>
            <FolderOpen />{choosing ? tr("Choosing folder…") : picked ? tr("Change folder") : tr("Choose folder")}
          </button>
          {picked && <button type="button" className="plain" disabled={busy} onClick={() => setPicked(undefined)}>{tr("Remove")}</button>}
        </div>
        <small>{tr("You can select several folders at once. The first is the default.")}</small>
        {picked?.paths.map((path, i) => <p key={path} className="file-path">{i + 1} · {path}</p>)}
        <p>{tr("The default agent permissions apply to all allowed profiles. Check Settings → Agent permissions before linking a folder.")}</p>
      </div>}
      {model.kind === 'deleteChat' && <p>{tr("Chat “{0}” and its history will be deleted from Pult. You can't undo this.", model.chat.title || tr("New chat"))}</p>}
      {kind === 'deleteProject' && <>
        <p>{tr("Project “{0}” and all its chats, including archived chats, will be deleted from Pult. You can't undo this.", project.name)}</p>
        <p>{tr("Your local folder, files and accounts will stay intact.")}</p>
        {data.projects.length === 1 && <small>{tr("Pult will open an empty project called “My project”.")}</small>}
      </>}
      {kind === 'access' && <>
        <p>{tr("Choose which profiles can chat in “{0}”.", project.name)}</p>
        <label className="check"><input type="radio" name="mode" checked={!restricted} onChange={() => restrict(false)} />{tr("All profiles, including new ones")}</label>
        <label className="check"><input type="radio" name="mode" checked={restricted} onChange={() => restrict(true)} />{tr("Selected profiles only")}</label>
        {restricted && <div className="checklist">{data.profiles.map(p => <label className="check" key={p.id}>
          <input type="checkbox" checked={allowed.includes(p.id)} onChange={e => allow(e.target.checked ? [...allowed, p.id] : allowed.filter(id => id !== p.id))} />
          <span className="truncate">{p.name}</span><small>Codex CLI{!p.enabled && tr(" · disabled")}</small>
        </label>)}</div>}
        {restricted && !allowed.length && <p className="warning">{tr("No profiles will have access.")}</p>}
        <fieldset className="sharing">
          <legend>{tr("Allow context sharing")}</legend>
          <small>{tr("You can attach a note, task card or chat excerpt for the selected profiles. You review the text each time.")}</small>
          {data.profiles.filter(p => !restricted || allowed.includes(p.id)).map(p => <label key={p.id} className="check">
            <input type="checkbox" checked={!blocked.includes(p.id)} aria-label={tr("Share context with ") + p.name}
              onChange={e => block(e.target.checked ? blocked.filter(id => id !== p.id) : [...blocked, p.id])} />
            <span className="truncate">{p.name}</span>
          </label>)}
        </fieldset>
        {pinLost && <p className="warning">{tr("The current pin will be removed.")}</p>}
      </>}
      {kind === 'pool' && <>
        <p>{tr("“{0}” will be unavailable in all projects. History and settings will be kept. Pult won't select another profile automatically.", name)}</p>
        {affected.length > 0 && <div className="checklist">{affected.map(p =>
          <div className="check" key={p.id}><span className="truncate">{p.name}</span>
            {p.pinned === profile?.id && <small className="warning">{tr("Pinning will be paused")}</small>}</div>)}</div>}
      </>}
      {model.kind === 'task' && <div className="task-card">
        <p>{tr("For chat “{0}”. Attach the card with the + button next to the message field.", model.chat.title || tr("New chat"))}</p>
        {([['goal', tr("Goal"), tr("What outcome do you need?")], ['decisions', tr("Decisions and constraints"), tr("What have you chosen and checked?")],
          ['next', tr("Next step"), tr("Where should we pick up?")]] as const).map(([field, label, placeholder]) =>
          <label key={field}>{label}<textarea rows={3} maxLength={4000} value={task[field]} placeholder={placeholder}
            onChange={e => setTask({ ...task, [field]: e.target.value })} /></label>)}
      </div>}
      {kind === 'note' && <>
        <p>{tr("Shared note for all chats in “{0}”. Attach it with the + button next to the message field.", project.name)}</p>
        <textarea rows={9} aria-label={tr("Note text")} maxLength={12000} value={text} placeholder={tr("Goal, decisions and next step")} onChange={e => setText(e.target.value)} />
        <small>{text.length.toLocaleString(locale)} / 12 000</small>
        <Repository project={project} />
      </>}
      {kind === 'subscription' && <>
        <p>{tr("Enter the billing date for “{0}”. Quota resets are tracked separately.", name)}</p>
        <label>{tr("Event")}<select value={event} onChange={e => setEvent(e.target.value as EventKind)}>
          <option value="renewal">{tr("Renews")}</option><option value="end">{tr("Access ends")}</option>
        </select></label>
        <label>{tr("Date")}<input type="date" min="0001-01-01" max="9999-12-31" required value={date} onChange={e => setDate(e.target.value)} /></label>
      </>}
      {kind === 'import' && !data.sourceAvailable && <p>{tr("Stage 0 database not found. Run npm start from the project root, then refresh this list.")}</p>}
      {kind === 'import' && data.sourceAvailable && <>
        <p>{tr("Copy projects, profiles, notes and chats from the local Stage 0 chat? Finish the conversation in the prototype before importing.")}</p>
        <p>{data.revision === 0 ? tr("Imported data will replace the initial “My project” and Codex entries.") :
          tr("New entries will be added to existing ones. Profiles with the same name will stay separate.")}</p>
        <p>{tr("You can import once. Imported projects stay closed until you grant access. CLI sign-ins aren't transferred.")}</p>
      </>}
      {kind === 'about' && <>
        <p>Pult · {currentBuild()}</p>
        <p>{tr("Manage projects, profiles and subscription dates. Data is stored locally in SQLite without encryption.")}</p>
        <p>{tr("Chat uses the installed Codex CLI. The selected service receives your message and any attached context. Extra charges depend on your subscription settings with the provider.")}</p>
      </>}
      {error && <p role="alert" className="warning">{error}</p>}
      <div className="actions flex flex-wrap items-center justify-end gap-2">
        {model.kind === 'proxy' && savedProxy && <button className="plain mr-auto" type="button" disabled={busy}
          onClick={() => void submit({type:'setProxy', profile:model.profile.id, proxy:null})}>{tr('Remove proxy')}</button>}
        {model.kind === 'subscription' && model.profile.eventDate && <button className="plain mr-auto" type="button"
          disabled={busy} onClick={() => void submit({ type: 'subscription', profile: model.profile.id, event: null })}>{tr("Clear date")}</button>}
        {kind === 'renameGroup' && !remove && <button type="button" className="plain mr-auto" disabled={busy} onClick={() => setRemove(true)}>{tr("Delete folder…")}</button>}
        {kind !== 'files' && kind !== 'about' && <button type="button" className="plain cancel" onClick={close} disabled={busy}>{tr("Cancel")}</button>}
        <button type="submit" className={deleting || remove ? 'confirm-delete' : 'primary'} disabled={busy || (model.kind === 'moveChat' && destination === (model.chat.group ?? '')) || (kind === 'import' && !data.sourceAvailable)}>
          {deleting || remove ? <Trash2 /> : kind === 'import' ? <ArrowDownToLine /> : kind !== 'pool' && <Check />}{confirm}
        </button>
      </div>
    </form>
  </dialog>
}
