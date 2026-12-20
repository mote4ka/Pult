import { invoke } from '@tauri-apps/api/core'
import { describe } from '../ipc/workspace'
import { currentBuild } from './Updates'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Check, FolderOpen, SquareTerminal, Trash2, X } from 'lucide-react'
import type { Change, ChatFolder, Conversation, EventKind, Profile, Project, Snapshot } from '../ipc/workspace'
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
  | { kind: 'renameProfile' | 'pool' | 'subscription', profile: Profile }

const titles = {
  deleteChat: 'Удалить чат?', deleteProject: 'Удалить проект?',
  files: 'Рабочая папка', newGroup: 'Новая папка чатов', renameGroup: 'Изменить папку', moveChat: 'Переместить чат',
  task: 'Карточка задачи',
  renameChat: 'Название чата',
  newProject: 'Новый проект', renameProject: 'Название проекта',
  newProfile: 'Новый профиль', renameProfile: 'Название профиля',
  pool: 'Выключить профиль?', access: 'Доступ к проекту',
  subscription: 'Срок подписки', note: 'Заметка проекта',
  import: 'Импорт истории', about: 'О Pult',
}

interface Props { model: Dialog, data: Snapshot, project: Project, close: () => void, created: (profile: string) => void }

export function Dialogs({ model, data, project, close, created }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const { busy: saving, error, save } = useWorkspace()
  const [picked, setPicked] = useState<{ token: string, path: string }>()
  const [choosing, choose] = useState(false)
  const busy = saving || choosing
  const deleting = model.kind === 'deleteChat' || model.kind === 'deleteProject'
  async function pickFolder() {
    choose(true)
    useWorkspace.getState().clearError()
    try {
      const next = await invoke<{ token: string, path: string } | null>('pick_project_folder')
      if (next) {
        const previous = picked?.path.split(/[\\/]/).at(-1)?.slice(0, 60)
        if (!name.trim() || name === previous) setName(next.path.split(/[\\/]/).at(-1)?.slice(0, 60) ?? '')
        setPicked(next)
      }
    } catch (e) { useWorkspace.setState({ error: describe(e) }) }
    finally { choose(false) }
  }
  const profile = 'profile' in model ? model.profile : undefined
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
    if (change.type === 'createProfile') {
      const added = useWorkspace.getState().data?.profiles.find(p => !data.profiles.some(old => old.id === p.id))
      if (added) created(added.id)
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
      case 'newProfile': return { type: 'createProfile', provider: 'codex', name }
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
  const confirm = deleting ? (kind === 'deleteChat' ? 'Удалить чат' : 'Удалить проект') : remove ? 'Удалить папку' : kind === 'moveChat' ? 'Переместить' : kind === 'files' ? 'Готово' : kind === 'pool' ? 'Выключить' : kind === 'import' ? 'Импортировать'
    : kind === 'newProfile' ? 'Продолжить' : kind === 'about' ? 'Понятно' : kind.startsWith('new') ? 'Создать' : 'Сохранить'

  return <dialog ref={box} aria-labelledby="modal-title" onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <form onSubmit={e => {
      e.preventDefault()
      const edit = change()
      if (edit) void submit(edit)
      else close()
    }}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="modal-title">{remove ? 'Удалить папку?' : titles[kind]}</h2>
        <button type="button" className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X /></button>
      </div>
      {kind === 'newProfile' && <>
        <p>Дайте профилю имя, например «Учёба». На следующем шаге войдите в ChatGPT через браузер. Пароль здесь не нужен.</p>

      </>}
      {kind === 'files' && <WorkFolder project={project} />}
      {model.kind === 'moveChat' && <label>Папка чатов
        <select value={destination} onChange={e => move(e.target.value)}>
          <option value="">Без папки</option>
          {data.projects.find(p => p.id === model.chat.project)?.groups?.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          <option value="new">Новая папка…</option>
        </select>
      </label>}
      {kind === 'renameGroup' && remove && <p>Папка «{model.kind === 'renameGroup' && model.group.name}» исчезнет из проекта. Все чаты останутся в проекте без папки.</p>}
      {!remove && (destination === 'new' || kind === 'newGroup' || kind === 'renameGroup' || kind === 'renameChat' || kind === 'newProject' || kind === 'renameProject' || kind === 'newProfile' || kind === 'renameProfile') &&
        <label>Название<input type="text" maxLength={60} required pattern=".*\S.*" value={name}
          placeholder={kind === 'newProfile' ? 'Рабочий' : 'Название'} onChange={e => setName(e.target.value)} /></label>}
      {kind === 'newProject' && <div className="folder-picker">
        <label>Рабочая папка <small>необязательно</small></label>
        <div className="flex items-center gap-2">
          <button type="button" className="folder-choice" disabled={busy} onClick={() => void pickFolder()}>
            <FolderOpen />{choosing ? 'Выбор папки…' : picked ? 'Сменить папку' : 'Выбрать папку'}
          </button>
          {picked && <button type="button" className="plain" disabled={busy} onClick={() => setPicked(undefined)}>Убрать</button>}
        </div>
        {picked && <p className="file-path">{picked.path}</p>}
        <p>После создания проекта все разрешённые профили смогут читать и изменять файлы выбранной папки. По умолчанию доступны все включённые профили.</p>
      </div>}
      {model.kind === 'deleteChat' && <p>Чат «{model.chat.title || 'Новый чат'}» и его история будут удалены из Pult. Отменить удаление нельзя.</p>}
      {kind === 'deleteProject' && <>
        <p>Проект «{project.name}» и все его чаты, включая архивные, будут удалены из Pult. Отменить удаление нельзя.</p>
        <p>Папка на компьютере, её файлы и аккаунты останутся на месте.</p>
        {data.projects.length === 1 && <small>Взамен откроется пустой проект «Мой проект».</small>}
      </>}
      {kind === 'access' && <>
        <p>Выберите, какие профили могут вести чаты в проекте «{project.name}».</p>
        <label className="check"><input type="radio" name="mode" checked={!restricted} onChange={() => restrict(false)} />Все профили, включая новые</label>
        <label className="check"><input type="radio" name="mode" checked={restricted} onChange={() => restrict(true)} />Только выбранные</label>
        {restricted && <div className="checklist">{data.profiles.map(p => <label className="check" key={p.id}>
          <input type="checkbox" checked={allowed.includes(p.id)} onChange={e => allow(e.target.checked ? [...allowed, p.id] : allowed.filter(id => id !== p.id))} />
          <span className="truncate">{p.name}</span><small>Codex CLI{!p.enabled && ' · выключен'}</small>
        </label>)}</div>}
        {restricted && !allowed.length && <p className="warning">Доступ будет закрыт для всех профилей.</p>}
        <fieldset className="sharing">
          <legend>Разрешить передачу контекста</legend>
          <small>Для отмеченных профилей можно приложить заметку, карточку задачи или фрагмент чата. Каждый раз вы подтверждаете текст.</small>
          {data.profiles.filter(p => !restricted || allowed.includes(p.id)).map(p => <label key={p.id} className="check">
            <input type="checkbox" checked={!blocked.includes(p.id)} aria-label={'Передача контекста для ' + p.name}
              onChange={e => block(e.target.checked ? blocked.filter(id => id !== p.id) : [...blocked, p.id])} />
            <span className="truncate">{p.name}</span>
          </label>)}
        </fieldset>
        {pinLost && <p className="warning">Текущее закрепление будет снято.</p>}
      </>}
      {kind === 'pool' && <>
        <p>«{name}» станет недоступен во всех проектах. История и настройки сохранятся. Другой профиль автоматически не выбирается.</p>
        {affected.length > 0 && <div className="checklist">{affected.map(p =>
          <div className="check" key={p.id}><span className="truncate">{p.name}</span>
            {p.pinned === profile?.id && <small className="warning">Закрепление приостановится</small>}</div>)}</div>}
      </>}
      {model.kind === 'task' && <div className="task-card">
        <p>Для чата «{model.chat.title || 'Новый чат'}». Карточку можно приложить через «+» у поля ввода.</p>
        {([['goal', 'Цель', 'Какой результат нужен?'], ['decisions', 'Решения и ограничения', 'Что уже выбрали и проверили?'],
          ['next', 'Следующий шаг', 'С чего продолжить?']] as const).map(([field, label, placeholder]) =>
          <label key={field}>{label}<textarea rows={3} maxLength={4000} value={task[field]} placeholder={placeholder}
            onChange={e => setTask({ ...task, [field]: e.target.value })} /></label>)}
      </div>}
      {kind === 'note' && <>
        <p>Общая заметка для всех чатов проекта «{project.name}». Добавьте её в запрос через «+» у поля ввода.</p>
        <textarea rows={9} aria-label="Текст заметки" maxLength={12000} value={text} placeholder="Цель, решения и следующий шаг" onChange={e => setText(e.target.value)} />
        <small>{text.length.toLocaleString('ru')} / 12 000</small>
        <Repository project={project} />
      </>}
      {kind === 'subscription' && <>
        <p>Укажите дату из раздела оплаты для «{name}». Сброс квоты учитывается отдельно.</p>
        <label>Событие<select value={event} onChange={e => setEvent(e.target.value as EventKind)}>
          <option value="renewal">Продление</option><option value="end">Окончание доступа</option>
        </select></label>
        <label>Дата<input type="date" min="0001-01-01" max="9999-12-31" required value={date} onChange={e => setDate(e.target.value)} /></label>
      </>}
      {kind === 'import' && !data.sourceAvailable && <p>Локальная база этапа 0 не найдена. Запустите прототип из корня проекта через npm start, затем обновите список в этом окне.</p>}
      {kind === 'import' && data.sourceAvailable && <>
        <p>Скопировать проекты, профили, заметки и переписку из локального чата этапа 0? Завершите текущий диалог в прототипе перед импортом.</p>
        <p>{data.revision === 0 ? 'Исходные записи «Мой проект», Codex заменятся импортированными.' :
          'Новые записи добавятся к существующим. Одноимённые профили останутся раздельными.'}</p>
        <p>Перенос выполняется один раз. В импортированных проектах доступ закрыт до вашего выбора. Входы CLI не переносятся.</p>
      </>}
      {kind === 'about' && <>
        <p>Pult · {currentBuild}</p>
        <p>Настройте проекты, профили и сроки подписок. Данные записываются локально в SQLite без шифрования.</p>
        <p>Чат использует установленный Codex CLI. Сообщение и выбранный контекст получает указанный сервис. Дополнительные расходы зависят от настроек подписки у провайдера.</p>
      </>}
      {error && <p role="alert" className="warning">{error}</p>}
      <div className="actions flex items-center justify-end gap-2">
        {model.kind === 'subscription' && model.profile.eventDate && <button className="plain mr-auto" type="button"
          disabled={busy} onClick={() => void submit({ type: 'subscription', profile: model.profile.id, event: null })}>Убрать дату</button>}
        {kind === 'renameGroup' && !remove && <button type="button" className="plain mr-auto" disabled={busy} onClick={() => setRemove(true)}>Удалить папку…</button>}
        {kind !== 'files' && kind !== 'about' && <button type="button" className="plain cancel" onClick={close} disabled={busy}>Отмена</button>}
        <button type="submit" className={deleting || remove ? 'confirm-delete' : 'primary'} disabled={busy || (model.kind === 'moveChat' && destination === (model.chat.group ?? '')) || (kind === 'import' && !data.sourceAvailable)}>
          {deleting || remove ? <Trash2 /> : kind === 'import' ? <ArrowDownToLine /> : kind !== 'pool' && <Check />}{confirm}
        </button>
      </div>
    </form>
  </dialog>
}
