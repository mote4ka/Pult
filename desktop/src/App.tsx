import { useEffect, useState } from 'react'
import { ArrowDownToLine, CalendarDays, Check, ChevronRight, CircleHelp, Database, FileText,
  Folder, FolderLock, History, Layers3, LockKeyhole, Pencil, Pin, PinOff, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react'
import mark from '../mark.svg'
import { history, describe } from './ipc/workspace'
import type { Profile, Project, Turn } from './ipc/workspace'
import { available, canUse, until, useWorkspace } from './state/workspace'
import { Avatar, Dialogs, service } from './features/Dialogs'
import type { Dialog } from './features/Dialogs'

const dateLabel = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('ru', {
  day: 'numeric', month: 'short', year: 'numeric',
})
const eventLabel = (p: Profile) => p.eventKind === 'end' ? 'Окончание' : 'Продление'

function Archive({ project, profiles, openImport }: {
  project: Project, profiles: Profile[], openImport?: () => void,
}) {
  const [rows, setRows] = useState<Turn[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    if (project.turns > 0) {
      void history(project.id).then(result => { if (current) setRows(result) })
        .catch(e => { if (current) setError(describe(e)) })
    }
    return () => { current = false }
  }, [project.id, project.turns])

  if (!project.turns) return <div className="empty">
    <History /><h2>История пока пуста</h2>
    <p>{openImport ? 'Перенесите переписку из локального прототипа.' : 'Здесь появятся сообщения, перенесённые из прототипа. Для нового диалога используйте Пульт этапа 0.'}</p>
    {openImport && <button onClick={openImport}><ArrowDownToLine />Импортировать</button>}
  </div>
  if (error) return <p role="alert" className="warning">{error}</p>
  return <section className="archive">
    <div className="flex items-center justify-between"><h2>История чата</h2><small>Только чтение</small></div>
    {!rows.length && <p>Открываю историю…</p>}
    {rows.map(t => <article key={t.id}>
      <small>Вы · {new Date(t.created).toLocaleString('ru')}</small>
      <p>{t.text}</p>
      {t.context && <details><summary>Контекст</summary><p>{t.context}</p></details>}
      <b>{profiles.find(p => p.id === t.profile)?.name}</b>
      <p>{t.answer}</p>
      {t.state !== 'done' && <p className="warning">{t.error || 'Неполный ответ'}</p>}
    </article>)}
  </section>
}

function Account({ p, project, open, now }: {
  p: Profile, project: Project, open: (model: Dialog) => void, now: Date,
}) {
  const { save, busy } = useWorkspace()
  const pin = project.pinned === p.id
  const allowed = canUse(project, p.id)
  const pinLabel = pin ? 'Открепить' : 'Закрепить'
  return <div className="account grid-row">
    <div className="identity flex items-center gap-3 min-w-0">
      <Avatar provider={p.provider} />
      <div className="min-w-0"><strong title={p.name} className="block truncate">{p.name}</strong>
        <small className="block truncate">{service[p.provider]}{p.id.startsWith('legacy:') && ' · Этап 0'}</small></div>
      <button className="icon edit" title="Переименовать" aria-label={'Переименовать ' + p.name}
        onClick={() => open({ kind: 'renameProfile', profile: p })}><Pencil /></button>
    </div>
    <button className="plain cell date" aria-label={'Подписка ' + p.name} onClick={() => open({ kind: 'subscription', profile: p })}>
      {p.eventDate ? <span><span className="block">{eventLabel(p)} · {until(p.eventDate, now).toLowerCase()}</span>
        <small>{dateLabel(p.eventDate)}</small></span> : <><CalendarDays />Указать дату</>}
    </button>
    <div>
      {!allowed ? <button className="plain cell" onClick={() => open({ kind: 'access' })}><LockKeyhole />Нет доступа</button> :
        pin || p.enabled ? <button className={`plain cell ${pin ? 'pinned' : ''}`}
          aria-label={pinLabel + ' ' + p.name} aria-pressed={pin}
          disabled={busy} onClick={() => void save({ type: 'pin', project: project.id, profile: pin ? null : p.id })}>
          {pin ? <Pin /> : <PinOff />}
          <span>{pin ? (p.enabled ? 'Закреплён' : 'Приостановлен') : 'Закрепить'}</span>
        </button> : <small>Вне пула</small>}
    </div>
    <div className="flex justify-center">
      <button className="toggle" role="switch" aria-label={p.name + ' в пуле'} aria-checked={p.enabled} disabled={busy}
        onClick={() => p.enabled ? open({ kind: 'pool', profile: p }) : void save({ type: 'pool', profile: p.id, enabled: true })}>
        <span />
      </button>
    </div>
  </div>
}

export default function App() {
  const { data, projectId, select, load, busy, error, clearError } = useWorkspace()
  const [dialog, openDialog] = useState<Dialog | null>(null)
  const [tab, setTab] = useState<'pool' | 'chat'>('pool')
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    void load()
    const refresh = () => setNow(new Date())
    const timer = setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [load])
  const open = (model: Dialog | null) => { clearError(); openDialog(model) }
  const project = data?.projects.find(p => p.id === projectId) ?? data?.projects[0]
  if (!data || !project) return <div className="empty h-screen">
    <img src={mark} width={44} alt="" /><h2>Пульт</h2>
    <p>{error || 'Открываю проекты…'}</p>
    {error && <button onClick={() => void load()}>Повторить</button>}
  </div>

  const profiles = data.profiles
  const count = profiles.filter(p => available(project, p)).length
  const dates = profiles.filter(p => p.enabled && p.eventDate)
    .sort((a,b) => a.eventDate!.localeCompare(b.eventDate!)).slice(0, 2)
  const importReady = data.sourceAvailable && !data.imported
  return <div className="layout">
    <aside>
      <div className="brand flex items-center gap-3"><img src={mark} alt="" width={34} height={34} />Пульт</div>
      <div className="caption flex items-center justify-between">Проекты
        <button className="icon" title="Новый проект" aria-label="Новый проект" onClick={() => open({ kind: 'newProject' })}><Plus /></button>
      </div>
      <nav className="projects" aria-label="Проекты">
        {data.projects.map(p => <button key={p.id} className="plain" aria-current={p.id === project.id ? 'page' : undefined}
          onClick={() => select(p.id)} title={p.id.startsWith('legacy:') ? p.name + ' · Этап 0' : p.name}>
          {p.restricted ? <FolderLock /> : <Folder />}
          <span className="truncate">{p.name}</span>
          {p.id.startsWith('legacy:') && <ArrowDownToLine className="ml-auto" aria-label="Из прототипа" />}
        </button>)}
      </nav>
      {dates.length > 0 && <section className="upcoming">
        <h3 className="caption">Ближайшие даты</h3>
        {dates.map(p => <button className="plain" key={p.id} onClick={() => open({ kind: 'subscription', profile: p })}>
          <CalendarDays /><span className="min-w-0"><span className="block truncate">{p.name}</span>
            <small>{until(p.eventDate!, now)} · {eventLabel(p).toLowerCase()}</small></span></button>)}
      </section>}
      <div className="foot mt-auto">
        <button className="plain" disabled={data.imported} onClick={() => open({ kind: 'import' })}>
          {data.imported ? <Check /> : <ArrowDownToLine />}{data.imported ? 'История перенесена' : 'Импорт истории'}
        </button>
        <button className="plain" onClick={() => open({ kind: 'about' })}><CircleHelp />О приложении</button>
        <div className="local flex items-center gap-2"><Database />Локальная база <span className="ml-auto">0.2.0</span></div>
      </div>
    </aside>
    <main>
      <header className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <small className="crumb flex items-center gap-2"><Layers3 />Проекты<ChevronRight />Рабочая область</small>
          <div className="flex items-center gap-2">
            <h1 className="truncate" title={project.name}>{project.name}</h1>
            <button className="icon" title="Изменить название" aria-label="Переименовать проект" onClick={() => open({ kind: 'renameProject' })}><Pencil /></button>
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={() => open({ kind: 'access' })}><ShieldCheck />Доступ</button>
          <button className="primary" onClick={() => open({ kind: 'newProfile' })}><Plus />Добавить профиль</button>
        </div>
      </header>
      <div className="tabs flex items-center gap-6">
        <button aria-pressed={tab === 'pool'} onClick={() => setTab('pool')}><Users />Аккаунты <span>{profiles.length}</span></button>
        <button aria-pressed={tab === 'chat'} onClick={() => setTab('chat')}><History />История чата {project.turns > 0 && <span>{project.turns}</span>}</button>
        <button className="icon ml-auto" aria-label="Обновить список" title="Обновить список" disabled={busy} onClick={() => void load()}><RefreshCw /></button>
      </div>
      {error && !dialog && <p className="warning my-4" role="alert">{error}</p>}
      {tab === 'pool' ? <>
        <div className="summary flex items-center justify-between gap-3">
          <h2>Пул аккаунтов</h2>
          <small className={count ? '' : 'warning'}>{project.restricted && 'Доступ ограничен · '}Доступно {count} из {profiles.length}</small>
        </div>
        {!count && <div className="notice">Нет доступных аккаунтов. Включите профиль в пуле или проверьте доступ к проекту.</div>}
        <section aria-label="Профили">
          <div className="grid-row columns" aria-hidden="true"><span>Профиль</span><span>Подписка</span><span>В проекте</span><span className="text-center">В пуле</span></div>
          {profiles.map(p => <Account p={p} project={project} open={open} key={p.id} now={now} />)}
        </section>
        <p className="hint">Пул общий для всех проектов. Вход в CLI и проверка лимитов появятся на этапе 2.</p>
        <section className="note">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2"><FileText />Заметка проекта</h2>
            <button className="plain" onClick={() => open({ kind: 'note' })}><Pencil />{project.note ? 'Изменить' : 'Добавить заметку'}</button>
          </div>
          {project.note ? <p>{project.note}</p> : <p className="muted">Запишите цель, принятые решения и следующий шаг.</p>}
        </section>
      </> : <Archive key={project.id} project={project} profiles={profiles} openImport={importReady ? () => open({ kind: 'import' }) : undefined} />}
    </main>
    {dialog && <Dialogs model={dialog} data={data} project={project} close={() => open(null)} />}
  </div>
}
