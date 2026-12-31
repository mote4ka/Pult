import type { ImportDecision } from './transfer'
import { PlanTransfer } from './PlanTransfer'
import { PlanBudget } from './PlanBudget'
import { PlanRouting } from './PlanRouting'
import { assignLocal, reassign } from './assignments'
import { blockedByBudget,localProfiles,usage } from './budget'
import { MemoryPanel, MemoryPicker, useStepMemory, useProjectMemory, type Entry, type Selection } from './Memory'
import { PlanDraft } from './PlanDraft'
import { StepFiles } from './StepFiles'
import { PlanProgress } from './PlanProgress'
import { CodexPreview, StepPicker, destination, modelLabel, sendStep, type PlanHost } from './CodexStep'
import { statusText, tr } from '../i18n'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpen, ListChecks, Play, Plus, Square } from 'lucide-react'
import { LocalSkills, usePacks } from '../features/SkillLibrary'
import { Answer } from '../features/Message'
import { duration } from '../features/Activity'
import { generate, useDocument } from './client'
import { dependencies, editPlan, forReview, prepare, prepareParallel, prompt, Queue, reopen, replySelection, replySources, restore, states, task, waitingFor, type Plan, type Task } from './queue'
import { same, type LocalModel } from './routing'

type Props = { project: string, models: LocalModel[], review: (text: string) => ReactNode, host?:PlanHost }

export function Agents({ project, models, review, host }: Props) {
  const liveHost = useRef(host)
  useLayoutEffect(()=>{liveHost.current=host},[host])
  const decode = useCallback((body:string,active:boolean)=>restore(body,project,active),[project])
  const { data, save, stage, error, watching, runPlan, refresh, importProject } = useDocument(project, 'agents', decode)
  const resolve = useStepMemory(data?.sharedMemory)
  const library=useProjectMemory()
  const [importedCount,showImport]=useState<number>()
  const { packs, error: skillError } = usePacks()
  const [busy, lock] = useState(false)
  const [revising, revise] = useState('')
  const [pausing, pause] = useState(false)
  const [clear, confirmClear] = useState(false)
  const [removing, remove] = useState('')
  const [preview, confirm] = useState<{ plan:Plan, entries:Entry[], step?:Task, hostKey?:string }>()
  const [note, write] = useState<string>()
  const [delta, show] = useState<Record<string,string>>({})
  const runner = useRef<Queue | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; runner.current?.stop() }
  }, [])
  const hostKey = JSON.stringify([host?.revision,host?.chat,host?.project.id,host?.project.policy])
  useLayoutEffect(() => {
    if (!preview) return
    const model = preview.step?.model
    if (preview.plan !== data || preview.entries !== library.entries || library.loading || watching ||
        note !== undefined || error || (model?.provider === 'codex' &&
          (hostKey !== preview.hostKey || !destination(host,model)))) confirm(undefined)
  }, [preview, data, library.entries, library.loading, watching, note, error, host, hostKey])
  if (!data) return <p role="status">{error || 'Загружаем очередь…'}
    {error && <button onClick={refresh}>Обновить очередь</button>}</p>
  const { goal, memory, tasks, parallelism = 1, sharedMemory = false } = data
  if (watching) return <>
    <section className="local-card">
      <div className="local-row">
        <h2>План выполняется в другом окне</h2>
        <button className="plain" onClick={refresh}>Обновить очередь</button>
      </div>
      <small role="status">Здесь можно следить за шагами. Когда работа завершится, редактирование станет доступно автоматически.</small>
      {error && <p className="warning" role="alert">{error}</p>}
      <p className="local-text">{goal}</p>
      <PlanProgress plan={data}/>
    </section>
    {tasks.map((t,i)=><article key={t.id} id={'plan-step-'+t.id} className="local-card" tabIndex={-1}>
      <div className="local-row"><h2>{i+1}. {t.role}</h2><strong>{states[t.state]}</strong></div>
      <small>{modelLabel(t.model,host)}</small>
      {t.state==='done' && <Answer text={t.answer}/>}
      {t.error && <p className="warning">{statusText(t.error)}</p>}
    </article>)}
  </>
  const queued = tasks.filter(t => t.state === 'queued')
  const interrupted = tasks.filter(t => t.state === 'interrupted' && t.model.provider !== 'codex')
  const queue = queued.filter(t=>t.model.provider!=='codex')
  const cloud = queued.filter(t=>t.model.provider==='codex')
  const manual = models[0] ?? {name:'',digest:''}
  const done = tasks.filter(t => t.state === 'done')
  const running = tasks.filter(t => t.state === 'running').length
  const ready = queue.filter(t => !waitingFor(data,t).length)
  const localBlock=blockedByBudget(data,manual)
  const profiles=localProfiles(models)
  const valid = (t: Task) => {
    if(blockedByBudget(data,t.model)) return false
    const memory = resolve(t.records, t.model.name)
    const target = t.model
    const available = target.provider==='codex' ? destination(host,target) : models.some(m=>same(m,target))
    return t.role.trim() && t.input.trim() && t.expected.trim() && !!available
      && !memory.stale && (prompt(data,t) + memory.suffix).length <= 32000
  }
  const pinned = sharedMemory ? queue : queue.filter(t=>t.records?.length)
  const reviewedPlan = preview?.plan === data && preview.entries === library.entries && !library.loading
  const reviewingQueue = reviewedPlan && !preview.step
  async function reviewMemory(step?:Task) {
    if (!data || busy || error || note !== undefined) return
    const entries = sharedMemory ? await library.load() : library.entries
    if (entries && mounted.current) confirm({plan:data,entries,step,hostKey})
  }
  const canStart = !!ready.length && queue.every(valid) && !error && note === undefined
  function update(patch: Partial<Plan>, typing = false) {
    if (!data || runner.current) return
    confirmClear(false)
    remove('')
    confirm(undefined)
    const next = editPlan({...data,spent:usage(data)},patch)
    if (typing) return stage(next)
    void save(next).catch(() => {})
  }
  async function acceptProject(patch:Partial<Plan>,decisions:ImportDecision[]){
    if(!data || runner.current || busy || error || note!==undefined || library.error || library.loading)return
    lock(true)
    showImport(undefined)
    confirmClear(false)
    confirm(undefined)
    remove('')
    revise('')
    try{
      await importProject(editPlan(data,patch),decisions)
      if(mounted.current && await library.load())showImport(decisions.length)
    }catch{
      // The document hook reports the failed transaction and offers a reload.
    }finally{lock(false)}
  }
  function change(t: Task, patch: Partial<Task>) {
    if (!data) return
    if (patch.model) {
      const replacement=reassign(data,t,patch.model,true)
      update({tasks:tasks.map(item=>item===t ? replacement : item)})
      return
    }
    if (patch.dependsOn || patch.input !== undefined || patch.role !== undefined ||
        patch.memory !== undefined || patch.expected !== undefined) patch = {...patch,records:undefined}
    update({ tasks: tasks.map(item => t === item ? { ...item, ...patch } : item) }, patch.input !== undefined || patch.expected !== undefined || patch.role !== undefined)
  }
  function create(parallel: boolean) {
    const steps = parallel ? prepareParallel(goal, models) : prepare(goal, models)
    update({ parallelism: parallel ? 2 : 1, tasks: assignLocal(steps.map((step, index) => ({
      ...step, dependsOn: step.dependsOn ?? (step.previous ? steps.slice(0, index).map(t => t.id) : []),
    })),models) })
  }
  async function start(retry?: Task, reviewed?: { text: string, memory: Selection }, confirmed?:string) {
    if (!data || runner.current || error || busy || note !== undefined || (retry ? !valid(retry) : !canStart)) return
    if (retry && waitingFor(data,retry).length) return
    if (retry?.model.provider==='codex' && (!host || !confirmed || reviewed)) return
    if (!retry && pinned.length && !reviewingQueue) return reviewMemory()
    if (retry && sharedMemory && !(reviewedPlan && preview.step === retry)) return reviewMemory(retry)
    if (retry?.model.provider==='codex' && !(reviewedPlan && preview.step===retry && preview.hostKey===hostKey)) return
    confirm(undefined)
    const plan: Plan = retry ? { ...data, tasks: tasks.map(t => t === retry
      ? { ...t, state: 'queued', error: '', answer: '' } : t) } : data
    const group = !retry && parallelism > 1 ? { id: crypto.randomUUID(), limit: parallelism } : undefined
    confirmClear(false)
    remove('')
    lock(true)
    await runPlan(async token => {
      if (!mounted.current) return
      const next = new Queue(plan, models, snapshot=>save(snapshot,token), (model, text, signal, id, operation) => {
        const step = plan.tasks.find(t=>t.id===id)!
        const memory = resolve(step.records,model.name)
        const content = reviewed?.text ?? text + memory.suffix
        if (memory.stale || content.length > 32000) throw 'Проверьте память и длину запроса.'
        return generate(model, [{ role: 'user', content }], signal,
          chunk => show(prev => ({ ...prev, [id]: (prev[id] ?? '') + chunk })), reviewed?.memory ?? memory.selection, group, {operation,planRun:[project,token]})
      })
      runner.current = next
      await next.start(retry?.id, retry && host && confirmed ? (target,text,signal,id,operation)=>{
        const memory=resolve(retry.records,target.name)
        if (id!==retry.id || memory.stale || confirmed!==text+memory.suffix) throw 'Содержимое шага изменилось.'
        return sendStep(host,()=>liveHost.current,target,{id,revision:plan.revision ?? 0},operation,confirmed,
          memory.selection,signal,chunk=>show(prev=>({...prev,[id]:(prev[id] ?? '')+chunk})),token)
      } : undefined)
    })
    runner.current = null
    lock(false)
    pause(false)
    show({})
  }
  return <>
    {error && <div className="local-card warning" role="alert">{error}
      <small>При обновлении несохранённые изменения будут потеряны.</small>
      <button disabled={busy} onClick={()=>{write(undefined);confirm(undefined);confirmClear(false);remove('');refresh()}}>Загрузить сохранённую очередь</button>
    </div>}
    {!!tasks.length && <section className="local-card">
      <PlanProgress plan={data}/>
      {!!interrupted.length && !busy && !error && note===undefined && <div className="local-row">
        <button onClick={()=>update({tasks:tasks.map(t=>interrupted.includes(t)
          ? {...t,state:'queued',error:'',answer:''} : t)})}>
          {tr('Requeue interrupted Ollama steps ({0})',interrupted.length)}
        </button>
        <small>{tr('Review the queue before starting. Codex steps stay paused.')}</small>
      </div>}
      {!!queued.length && !busy && !error && note===undefined && <PlanRouting plan={data} models={models}
        host={host} apply={tasks=>update({tasks})}/>}
    </section>}
    {host?.project.files && !busy && <StepFiles key={JSON.stringify([project,host.project.files,host.project.policy,data.revision])}
      project={project} folder={host.project.files} tasks={tasks} change={next=>{
        if(next.some((t,i)=>t.state!==tasks[i]?.state)) update({tasks:next})
        else void save({...data,tasks:next}).catch(()=>{})
      }} disabled={!!error || note!==undefined}/>}
    {!busy && !error && note===undefined && <PlanTransfer key={JSON.stringify([project,data.revision,library.entries.map(e=>[e.id,e.version])])} plan={data} update={update}
      entries={library.entries} unavailable={library.loading || !!library.error} receive={acceptProject}/>}
    {importedCount!==undefined && <div className="local-row">
      <small role="status">Импорт завершён. Выбрано записей · {importedCount}. Совпадения не дублируются.</small>
      <button className="plain" onClick={()=>showImport(undefined)}>Скрыть</button>
    </div>}
    <MemoryPanel busy={busy}>
      <div className="local-row">
        <label><input type="checkbox" checked={sharedMemory} disabled={busy || !!error || note!==undefined}
          onChange={e=>update({sharedMemory:e.target.checked || undefined})}/> {tr('Shared memory for all steps')}</label>
      </div>
      <small>{tr('Every step receives the project note and all saved entries, including Web summaries. Review the queue before running. Confirm each Codex request separately.')}</small>
    </MemoryPanel>
    <div id="agent-memory" className="local-card" data-hold-navigation={busy || note !== undefined}>
      <div className="local-row"><BookOpen /><h2>{tr('Project note')}</h2>
        {note === undefined && <button className="plain" disabled={busy} onClick={() => write(memory)}>Изменить</button>}
      </div>
      {note === undefined ? <p className="local-text">{memory || 'Здесь можно сохранить решения, правила и важные факты для агентов.'}</p> : <>
        <label>Заметка для агентов
          <textarea value={note} onChange={e => write(e.target.value)} maxLength={8000} />
        </label>
        <div className="local-row">
          <button disabled={note.length > 8000} onClick={() => { update({ memory: note }); write(undefined) }}>Сохранить память</button>
          <button className="plain" onClick={() => write(undefined)}>Отмена</button>
          <small>{note.length} / 8000</small>
        </div>
      </>}
      <small>Заметка хранится в SQLite на устройстве. {sharedMemory ? 'Она войдёт в запрос каждого шага.' : 'Для передачи выберите шаг ниже.'} Ответы могут содержать выдержки из заметки.</small>
    </div>
    <div className="local-card">
      {skillError && <small className="warning">{skillError}</small>}
      {!tasks.length && !busy && <LocalSkills text={goal} packs={packs} limit={6000}
        insert={goal => update({ goal }, true)} />}
      <label>Цель работы
        <textarea disabled={!!tasks.length || busy} value={goal} onChange={e => update({ goal: e.target.value }, true)}
          maxLength={6000} placeholder="Что нужно получить в итоге?" />
      </label>
      {!tasks.length ? <>
        <div className="local-row">
        <button className="primary" disabled={busy || !goal.trim() || !models.length || !!error}
          onClick={() => create(false)}><ListChecks />Составить план</button>
        <button disabled={busy || !goal.trim() || !models.length || !!error}
          onClick={() => create(true)}>Два агента и редактор</button>
        <button disabled={busy || !goal.trim() || !!error} onClick={()=>
          update({parallelism:1,tasks:[task('Исполнитель',goal,'',manual)]})}><Plus/>Вручную</button>
        <small>Шаблоны и ручной план создаются на устройстве без запросов к моделям.</small>
        </div>
        <PlanDraft models={models} goal={goal} disabled={busy || !!error || note !== undefined}
          lock={lock} checkpoint={()=>save(data)} accept={tasks=>update({tasks:assignLocal(tasks,models),parallelism:2})} />
      </> : <>
        <PlanBudget plan={data} disabled={busy} set={limits=>update({limits,spent:usage(data)})}/>
        {localBlock && <p role="alert" className="warning">{localBlock}</p>}
        <div className="local-row plan-controls">
          <label>Одновременно
            <select disabled={busy} value={parallelism} onChange={e => update({ parallelism: Number(e.target.value) })}>
              {[1,2,3,4].map(n => <option key={n} value={n}>{n} {n === 1 ? 'шаг' : 'шага'}</option>)}
            </select>
          </label>
          <small role="status">В работе {running} · готовы локально {ready.length} · ждут {queue.length-ready.length} · Codex {cloud.length}</small>
        </div>
        {parallelism > 1 && <small>Параллельные запросы требуют больше памяти. Ollama может выполнять их по очереди.</small>}
        <div className="local-row">
          <h2>Готово {done.length} из {tasks.length}</h2>
          {busy ? <>
            {!!running && !!queue.length && (pausing || runner.current?.canPause) && <button disabled={pausing} onClick={()=>{runner.current?.pause();pause(true)}}>
              {pausing ? 'Завершаем текущие шаги…' : 'Пауза после текущих шагов'}
            </button>}
            <button disabled={!runner.current} onClick={() => runner.current?.stop()}><Square />Остановить очередь</button>
          </>
            : reviewingQueue ? <button className="plain" onClick={()=>confirm(undefined)}>Отмена проверки</button>
            : !!queue.length && <button className="primary" disabled={!canStart}
              onClick={() => void start()}><Play />{pinned.length ? 'Проверить память и запустить' : 'Запустить очередь ('+queue.length+')'}</button>}
          {!busy && (clear ? <>
            <button onClick={() => update({ goal: '', tasks: [], spent: undefined, sharedMemory: undefined })}>Удалить план и ответы</button>
            <button className="plain" onClick={() => confirmClear(false)}>Отмена</button>
          </> : <button className="plain" onClick={() => confirmClear(true)}>Новый план</button>)}
        </div>
        {reviewingQueue && !!pinned.length && <section className="plan-draft">
          <h2>Проверка памяти перед запуском</h2>
          {pinned.map(t=><div key={t.id}>
            <strong>{t.role} · {modelLabel(t.model,host)}</strong>
            <p className="local-text memory-preview">{prompt(data,t)+resolve(t.records,t.model.name).suffix}</p>
            {replySources(data,t).some(dep=>dep.state!=='done') && <small>При запуске добавятся ответы отмеченных шагов.</small>}
          </div>)}
          <button className="primary" disabled={!canStart} onClick={()=>void start()}>Подтвердить и запустить очередь</button>
        </section>}
        <small>Версия плана {data.revision ?? 0}. Шаг может ждать только предыдущие шаги, чтобы исключить циклы. При ошибке новые шаги не запускаются. Возобновление вручную.</small>
        {!busy && !queue.every(valid) && <small className="warning">Проверьте модели, память и заполнение полей перед запуском.</small>}
        {!!cloud.length && <p className="cloud-steps">Запуск очереди выполняет только локальные шаги. Подтвердите Codex отдельно после готовности входных данных.
          {cloud.map(t=><button className="plain" key={t.id} onClick={()=>document.getElementById('plan-step-'+t.id)?.scrollIntoView?.({block:'start'})}>
            {tasks.indexOf(t)+1}. {t.role} · {waitingFor(data,t).length ? 'Ждёт результаты' : valid(t) ? 'К проверке' : 'Проверьте настройки'}
          </button>)}
        </p>}
        {!busy && !!queue.length && !ready.length && !cloud.length && <p className="warning">Нет доступных шагов. Верните в очередь прерванные шаги или измените зависимости.</p>}
      </>}
    </div>
    {tasks.map((t, i) => {
      const editable = !busy && t.state !== 'done'
      const sources = dependencies(data,t)
      const replies = replySources(data,t)
      const sourceIds = sources.map(s=>s.id)
      const replyIds = replies.map(s=>s.id)
      const consumers = tasks.filter(s=>dependencies(data,s).includes(t))
      const saved = resolve(t.records,t.model.name)
      const waiting = waitingFor(data,t)
      const blocked = !!waiting.length || !valid(t) || !!error || note !== undefined
      const target = t.model
      const remote = target.provider==='codex'
      const content = prompt(data,t)+saved.suffix
      return <article className="local-card" key={t.id} id={'plan-step-'+t.id} tabIndex={-1}>
        <div className="local-row">
          <h2>{i + 1}. {t.role}</h2><strong>{t.state === 'queued' && waiting.length ? 'Ожидает' : states[t.state]}</strong>
          {(!busy || runner.current) && (t.state === 'queued' || (busy && t.state === 'running')) && <button className="plain"
            onClick={() => runner.current ? runner.current.cancel(t.id) : change(t, { state: 'cancelled' })}>Отменить шаг</button>}
        </div>
        {!!waiting.length && t.state !== 'done' && <small>Ждёт завершения шагов {waiting.map(dep => (tasks.indexOf(dep)+1)+' · '+dep.role+' ('+states[dep.state]+')').join(', ')}</small>}
        {!!t.checks?.length && <details>
          <summary>Проверки · {t.checks.length}</summary>
          {t.checks.map((check,n)=><div key={n}>
            <strong>{check.file} · попытка {check.attempt} · {check.passed?'пройдено':'ошибка'}</strong>
            <pre className="local-text">{check.detail}</pre>
          </div>)}
        </details>}
        {!!t.attempts?.length && <details>
          <summary>Попытки · {t.attempts.at(-1)?.number}</summary>
          <div className="attempts">
            <code>{t.id}</code>
            {t.attempts.slice().reverse().map(a=><div key={a.operation}>
              <p>№{a.number} · {states[a.state]} · {modelLabel(a.model,host)} · версия плана {a.revision} · {new Date(a.started).toLocaleString()}
                {a.ended!==undefined && Number.isSafeInteger(a.ended) && a.ended>=a.started && ' · '+duration(a.ended-a.started)}
                {a.tokens!==undefined && ' · токенов '+a.tokens}</p>
              {a.replySteps && <small>{a.replySteps.length ? 'Для запроса выбраны ответы шагов '+a.replySteps.join(', ') : 'Без ответов других шагов'}</small>}
              <code>{a.operation}</code>
            </div>)}
          </div>
        </details>}
        {editable ? <>
          <label>Роль шага {i + 1}
            <input maxLength={80} value={t.role} onChange={e => change(t, {role: e.target.value})} />
          </label>
          <StepPicker model={target} models={models} host={data.limits?.localOnly?undefined:host} index={i+1} choose={model=>{
            change(t,{model,memory:false})
          }}/>
          {remote && blockedByBudget(data,target) && <small className="warning">{blockedByBudget(data,target)}</small>}
          {!!models.length && <div className="local-row">
            <small>{remote ? 'Локальная замена' : 'Профили Ollama'}</small>
            {Object.entries(profiles).map(([label,choice])=><button key={label} disabled={!choice || (!remote && same(choice,target))}
              onClick={()=>choice && change(t,{model:choice,memory:false})}>
              {label} · {choice?.name ?? 'нет модели'}
            </button>)}
          </div>}
          <LocalSkills text={t.input} packs={packs} limit={12000} insert={input => change(t, { input })} />
          <label>Входные данные
            <textarea maxLength={12000} value={t.input} onChange={e => change(t, { input: e.target.value })} />
          </label>
          <label>Ожидаемый результат
            <input maxLength={1000} value={t.expected} onChange={e => change(t, { expected: e.target.value })} />
          </label>
          {!!i && <fieldset className="step-deps">
            <legend>Запустить после</legend>
            {tasks.slice(0, i).map((dep, j) => <label key={dep.id}>
              <input type="checkbox" aria-label={`Шаг ${i+1} ждёт шаг ${j+1}`} checked={sources.includes(dep)}
                onChange={e => {
                  const ids = sources.filter(s => s.id !== dep.id).map(s => s.id)
                  if (e.target.checked) ids.push(dep.id)
                  change(t, replySelection(ids,replyIds))
                }} />
              {j+1}. {dep.role}
            </label>)}
            {!sources.length && <small>Этот шаг независим.</small>}
          </fieldset>}
          {sharedMemory ? <small>{tr('Shared memory for all steps')} · {library.entries.length} {memory.trim() && ' + '+tr('Project note')}</small>
            : <div className="local-row">
            <label><input type="checkbox" checked={t.memory} onChange={e => change(t, { memory: e.target.checked })} /> {tr('Project note')}</label>
          </div>}
          {!!sources.length && <fieldset className="step-deps step-sharing">
            <legend>Ответы в запросе · {replies.length} из {sources.length}</legend>
            <label><input type="checkbox" checked={replies.length===sources.length}
              ref={box=>{if(box)box.indeterminate=!!replies.length && replies.length<sources.length}}
              onChange={e=>change(t,replySelection(sourceIds,e.target.checked ? sourceIds : []))}/>Передать ответы выбранных шагов</label>
            {sources.length>1 && sources.map(dep=>{
              const n=tasks.indexOf(dep)+1
              return <label key={dep.id}><input type="checkbox" aria-label={`Передать шагу ${i+1} ответ шага ${n}`}
                checked={replies.includes(dep)} onChange={e=>change(t,replySelection(sourceIds,
                  e.target.checked ? [...replyIds,dep.id] : replyIds.filter(id=>id!==dep.id)))}/>{n}. {dep.role}</label>
            })}
            <small>Шаг дождётся всех зависимостей. В запрос попадут только отмеченные ответы.</small>
          </fieldset>}
          <details><summary>Предпросмотр запроса</summary>
            <p className="local-text">{content}</p>
            {replies.some(dep=>dep.state!=='done') && <small>При запуске добавятся ответы отмеченных шагов.</small>}
          </details>
          {!sharedMemory && (t.records?.length ? <div>
            {saved.stale ? <p role="alert" className="warning">Память изменилась или недоступна. Выберите записи заново.</p>
              : <p className="local-text memory-preview">{saved.suffix.trim()}</p>}
            <button className="plain" onClick={()=>change(t,{records:undefined})}>Снять выбор памяти</button>
          </div> : <MemoryPicker key={JSON.stringify([target,t.role,t.input,t.expected,t.memory,t.previous,t.dependsOn,t.shareFrom])} model={t.model.name}
            base={prompt(data, t)} recipient={(remote ? 'Codex' : 'Ollama')+' · '+t.role} local disabled={!valid(t) || !!error || note !== undefined}>
            {(text, memory) => <div className="local-row">
              <button onClick={()=>memory && change(t,{records:memory.records})}>Сохранить выбор для шага</button>
              {!remote && <button disabled={blocked} className="primary" onClick={() => memory && void start(t, { text, memory })}>{tr('Confirm and run only this step')}</button>}
            </div>}
          </MemoryPicker>)}
          {content.length>32000 && <p role="alert" className="warning">Сократите запрос до 32 000 символов или исключите часть контекста.{sharedMemory && ' Чтобы выбрать записи вручную, отключите общую память.'}</p>}
          {remote && host && !blocked && <CodexPreview
            open={reviewedPlan && preview.step===t && preview.hostKey===hostKey}
            show={open=>open ? void reviewMemory(t) : confirm(undefined)}
            host={host} target={target} context={content} send={()=>void start(t,undefined,content)} />}
          {consumers.length ? <small>Перед удалением снимите зависимость в шагах {consumers.map(s=>tasks.indexOf(s)+1).join(', ')}.</small>
            : removing===t.id ? <div className="local-row">
              <button onClick={()=>update({tasks:tasks.filter(s=>s.id!==t.id)})}>Подтвердить удаление шага {i+1}</button>
              <button className="plain" onClick={()=>remove('')}>Отмена</button>
            </div> : <button className="plain" onClick={()=>remove(t.id)}>Удалить шаг {i+1}</button>}
        </> : <>
          <small>{modelLabel(t.model,host)} · {t.expected}</small>
          <details><summary>Входные данные</summary><p className="local-text">{t.input}</p></details>
        </>}
        {t.error && <p className="warning">{statusText(t.error)}</p>}
        {t.state === 'running' && <div className="local-text">{delta[t.id] || (remote ? 'Ждём ответ Codex…' : 'Ждём ответ Ollama…')}</div>}
        {t.state==='stale' && <details><summary>Предыдущий ответ · не передаётся</summary><Answer text={t.answer}/></details>}
        {t.state === 'done' && <>
          <Answer text={t.answer} />
          <div className="local-row">
            <button disabled={busy || note !== undefined} onClick={() => {
              write([memory, t.answer].filter(Boolean).join('\n\n'))
              document.getElementById('agent-memory')?.scrollIntoView?.({ block: 'start' })
            }}>Добавить в память</button>
            {revising===t.id ? <>
              <small>Этот ответ и результаты зависимых шагов станут устаревшими. Для повтора потребуется ваше решение.</small>
              <button disabled={busy} onClick={()=>{update({tasks:reopen(tasks,t.id)}); revise('')}}>Открыть для правки</button>
              <button className="plain" onClick={()=>revise('')}>Отмена</button>
            </> : <button disabled={busy} onClick={()=>revise(t.id)}>Изменить задание</button>}
            <button disabled={busy || tasks.length >= 12} onClick={() => update({ tasks: [...tasks,
              task(t.role,t.input,t.expected,t.model)] })}>Повторить как новый шаг</button>
          </div>
        </>}
        {editable && t.state !== 'queued' && <div className="local-row">
          {!remote && (sharedMemory && reviewedPlan && preview.step===t ? <section className="plan-draft">
            <strong>{t.role} · {modelLabel(t.model,host)}</strong>
            <p className="local-text memory-preview">{content}</p>
            <button disabled={blocked} onClick={()=>void start(t)}>{tr('Confirm and run only this step')}</button>
            <button className="plain" onClick={()=>confirm(undefined)}>{tr('Cancel')}</button>
          </section> : <button disabled={blocked} onClick={() => void start(t)}>Повторить только этот шаг</button>)}
          <button onClick={() => change(t, { state: 'queued', error: '' })}>Вернуть в очередь</button>
        </div>}
      </article>
    })}
    {!!tasks.length && !busy && <button disabled={tasks.length >= 12} onClick={() => {
      update({ tasks: [...tasks, task('Исполнитель', '', '', manual)] })
    }}><Plus />Добавить шаг</button>}
    {!!done.length && !busy && !data.limits?.localOnly && !data.limits?.tokens && !data.limits?.seconds && review(forReview(data))}
  </>
}
