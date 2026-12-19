import { routeLocal } from './router.js'

const $=id=>document.getElementById(id)
const msg=$('message'), dialog=$('dialog')
const paths={
  plus:'M12 5v14M5 12h14', close:'M6 6l12 12M18 6L6 18', menu:'M3 6h18M3 12h18M3 18h18',
  swap:'M3 8h17l-4-4M21 16H4l4 4',folder:'M3 6a2 2 0 012-2h5l2 3h7a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2Z',
  note:'M6 3h8l5 5v13H5V3h1M14 3v6h5M9 13h6M9 17h4',arrow:'M12 20V4m-7 7 7-7 7 7',stop:'M6 6h12v12H6z',
  paperclip:'M20 11l-9 9a5.6 5.6 0 01-8-8L13 2a4 4 0 016 6L9 18a2.1 2.1 0 01-3-3l9-9',
  shield:'M12 2l8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5zM8 11l3 3 5-5',
  sliders:'M3 7h3m5 0h10M3 17h10m5 0h3M6 5h5v4H6zM13 15h5v4h-5z',
  auto:'M4 5h4c4 0 4 14 8 14h4m-3-3 3 3-3 3M4 19h4c4 0 4-14 8-14h4m-3-3 3 3-3 3',
  ollama:'M5 4h14a2 2 0 012 2v10H3V6a2 2 0 012-2ZM2 20h20M8 9l2 2-2 2m5 0h3',
  codex:'M8 4h8l6 8-6 8H8l-6-8zM8 10l2 2-2 2m4 0h4',
  claude:'M12 2v20M2 12h20M5 5l14 14M5 19L19 5M3 8l18 8M3 16l18-8M8 3l8 18M16 3L8 21',
  refresh:'M20 11a8 8 0 10-1 6M20 4v7h-7', down:'M6 9l6 6 6-6',
  copy:'M9 9h12v12H9zM5 15H3V3h12v2',check:'M4 12l6 6L20 6',dots:'M4 12h1m6 0h1m6 0h1'
}
const icon=k=>`<svg viewBox="0 0 24 24" fill="${k==='stop'?'currentColor':'none'}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const btn=(a,t,cls='',id='',i='')=>`<button data-act="${a}" data-id="${esc(id)}" class="${cls}">${i?icon(i):''}${esc(t)}</button>`
const mini=(a,t,i,id='')=>`<button data-act="${a}" data-id="${esc(id)}" class="mini" aria-label="${esc(t)}" title="${esc(t)}">${icon(i)}</button>`
for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon))
const post=(path,b={})=>fetch('/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Pult':'1'},body:JSON.stringify(b)})
async function api(path,b) {
  const res=await post(path,b)
  if(!res.ok && res.status!==400) throw Error('Нет связи с Пультом. Проверьте локальный сервер.')
  const r=await res.json()
  if(r.error) throw Error(r.error)
  return r
}
let data, active, project=localStorage.getItem('project')||'first', operation, attached='', busyCheck=new Set()
let targetId, targetIdentity, selectedKey='', pollTimer
const drafts=new Map()
const AUTO='auto'
const routing=()=>routeLocal(msg.value,attached,data.profiles,data.turns.at(-1))
const checkingLocal=()=>data.profiles.some(p=>local(p) && busyCheck.has(p.id))
function autoProfile() {
  const available=data.profiles.filter(p=>local(p) && p.enabled && p.ready && p.identity)
  return {id:AUTO,provider:AUTO,name:'Авто',enabled:true,ready:available.length>0,seen:0,
    reason:'Включите Fast или Coding',model:available.map(p=>p.name).join(' · ')}
}
const profile=id=>id===AUTO?autoProfile():data.profiles.find(p=>p.id===id)
const current=()=>profile(active)
const local=p=>p.provider==='ollama'
const provider=p=>({codex:'Codex',claude:'Claude Code',ollama:'Ollama'})[p.provider]
const checking=p=>p.id===AUTO?'Проверяю модели…':local(p)?'Проверяю модель…':'Проверяю вход…'
const plan=p=>({prolite:'Pro Lite',promax:'Pro Max'}[p.plan] || (p.plan?p.plan[0].toUpperCase()+p.plan.slice(1):''))
const identity=p=>p.model||[p.user,p.space].filter(Boolean).join(' · ')
const label=p=>local(p)?'Ollama · локально':[provider(p),plan(p)].filter(Boolean).join(' · ')
const info=p=>!p.enabled?'Выключен':busyCheck.has(p.id)?checking(p):p.ready?p.model||label(p):p.login?'Требуется вход':p.reason
const avatar=p=>`<span class="avatar ${p.provider}">${icon(p.provider)}</span>`
const dot=p=>`<i class="dot ${p.ready?'online':p.enabled && !busyCheck.has(p.id)?'needs':''}"></i>`
const stack=(a,b)=>`<span class="stack"><span>${esc(a)}</span><small title="${esc(b)}">${esc(b)}</small></span>`
const clock=t=>new Date(t).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'})
const size=n=>n.toLocaleString('ru')+' зн.'
const keyOf=p=>[project,p.id,p.identity||''].join('/')
const bottom=()=>{$('scroll').scrollTop=$('scroll').scrollHeight}
function show(text='',action='',name='') {
  $('status').innerHTML=esc(text)+(action?btn(action,name,'link'):'')
  if(dialog.open && text) $('issue').textContent=text
}
function edit() {
  msg.style.height='auto'
  msg.style.height= Math.min(msg.scrollHeight,innerHeight*.25)+'px'
  const p=current()
  const auto=active===AUTO
  const waiting=auto?checkingLocal():busyCheck.has(active)
  $('route').hidden=!auto
  if(auto && !operation) {
    const {target,reason}=routing()
    const hasInput=!!(msg.value.trim() || attached)
    const title=waiting?checking(p):!target?reason:hasInput?target.name:'Автовыбор'
    const hint=!target || waiting?'':hasInput?reason:'Только локальные модели'
    $('route').innerHTML='<b>'+esc(title)+'</b>'+esc(hint)+(!target && !waiting?btn('auto-setup','Настроить','link'):'')
    $('recipient').textContent=target && !waiting && msg.value.trim()?'Авто → '+target.name:'Авто · локально'
  }
  $('send').disabled=!operation && (!msg.value.trim() || !p?.ready || !!data.busy || waiting)
  $('send').innerHTML=icon(operation?'stop':'arrow')
  $('send').classList.toggle('stop',!!operation)
  $('send').title=operation?'Остановить ответ':'Отправить · Enter'
  $('send').ariaLabel=operation?'Остановить ответ':'Отправить'
}
function compose() {
  const p=current(), key=keyOf(p)
  if (selectedKey!==key) {
    if(selectedKey) drafts.set(selectedKey,msg.value)
    msg.value=drafts.get(key)||''
    attached=''
    selectedKey=key
  }
  if(p.id!==AUTO) $('recipient').textContent=p.ready?[p.name,local(p)?'локально':plan(p)].filter(Boolean).join(' · '):p.name
  msg.placeholder=p.id===AUTO?'Задайте вопрос или вставьте код…':p.enabled?'Сообщение для '+p.name+'…':'Аккаунт выключен'
  $('attachment').innerHTML=attached?btn('context','Приложено · '+size(attached.length),'','','note')+mini('detach','Убрать контекст','close'):''
  $('attach').disabled=!!operation || !p.ready
  msg.disabled=!!operation || !p.enabled
  edit()
}
function quota(w) {
  const period=w.minutes===10080?'Неделя':w.minutes%60===0?w.minutes/60+' ч':w.minutes+' мин'
  const title=w.reset?'Сброс '+new Date(w.reset*1000).toLocaleString('ru'):'Остаток'
  return `<div class="quota" title="${esc(title)}"><div class="line"><span class="muted">${esc(period)}</span><b class="good">${esc(w.left)}%</b></div><meter value="${Number(w.left)}" max="100" aria-label="Остаток"></meter></div>`
}
function renderNav() {
  const p=current()
  $('project').textContent=data.project.name
  document.title=data.project.name+' · Пульт'
  $('projects').innerHTML=data.projects.map(x=>`<button data-act="project" data-id="${x.id}" class="${x.id===project?'selected':''}">${icon('folder')}<span class="truncate">${esc(x.name)}</span></button>`).join('')
  const row=x=>`<button class="${p.id===x.id?'selected':''}" data-act="pick" data-id="${x.id}" title="${esc(x.ready?identity(x):info(x))}">${avatar(x)}${stack(x.name,info(x))}${dot(x)}</button>`
  $('profiles').innerHTML=data.profiles.filter(x=>!local(x)).map(row).join('')+
    '<div class="section">Локальные модели</div>'+row(autoProfile())+data.profiles.filter(local).map(row).join('')
  $('target').innerHTML=`<button class="account plain" data-act="accounts">${avatar(p)}${stack(p.name,identity(p)||info(p))}${icon('down')}</button><div class="spacer"></div>`+
    (p.id===AUTO?btn('auto-setup','Настроить','plain'):p.ready?`<small class="optional">${esc(label(p))} · ${p.seen?'Сессия сохранена':'Новая сессия'}</small>`+(p.windows||[]).map(quota).join(''):p.login?btn('login','Войти','',p.id):'')+
    mini('refresh','Обновить статус','refresh',p.id)
  $('target').querySelector('.mini').disabled=p.id===AUTO?checkingLocal():busyCheck.has(p.id) || !p.enabled
  compose()
}
const drawing=`<svg viewBox="0 0 148 76" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M11 21h35q15 0 24 17t24 17h40M11 55h35q15 0 24-17t24-17h40" stroke="#424c49" stroke-width="1.8"/>
  <path d="M33 21h13q15 0 24 17t24 17h23" stroke="#71deb0" stroke-width="2.4"/>
  <circle cx="31" cy="21" r="13" fill="#192b24" stroke="#71deb0" stroke-width="1.6"/>
  <path d="M26 18h10m-10 5h6" stroke="#71deb0" stroke-width="2"/>
  <circle cx="115" cy="55" r="13" fill="#71deb0"/><path d="m110 55 4 4 6-8" stroke="#15261e" stroke-width="2.2"/>
  <circle cx="31" cy="55" r="4" fill="#161719" stroke="#59605f" stroke-width="1.6"/>
  <circle cx="115" cy="21" r="4" fill="#161719" stroke="#59605f" stroke-width="1.6"/>
</svg>`
function empty() {
  const p=current(), waiting=busyCheck.has(active)
  if(active===AUTO) return `<div class="empty">${drawing}<h2>${p.ready?'Что нужно сделать?':'Подключите Ollama'}</h2>
    <p>Fast отвечает на короткие вопросы. Coding помогает с кодом и сложными задачами. Выбор появится над сообщением. У каждой модели своя история.</p>
    <div class="line">${btn('auto-setup',p.ready?'Настроить модели':'Выбрать модели',p.ready?'':'primary')}</div></div>`
  const title=waiting?checking(p):p.ready?'С чего начнём?':!p.enabled?'Аккаунт выключен':p.login?'Подключите '+provider(p):'Проверьте подключение'
  const hint=waiting?'Подключаю локальный клиент.':p.ready && local(p)?'Ответит '+p.model+' на этом компьютере. Модель видит до 8 последних пар сообщений своей сессии.':p.ready?'История останется в проекте. При смене аккаунта вы сами выберете, что увидит следующий собеседник.':!p.enabled?'Верните аккаунт в пул или выберите другой.':p.login?'Войдите через официальный клиент. Пароль и ключи в Пульте не нужны.':p.reason
  const actions=waiting?'':p.ready?btn('note',data.project.note?'Заметка проекта':'Добавить заметку','','','note')+btn('about','Как устроен чат','plain'):
    p.enabled?(p.login?btn('login','Как войти','primary',active):btn('refresh','Проверить ещё раз','',active))+btn('accounts','Все аккаунты','plain'):btn('accounts','Управление пулом')
  return `<div class="empty">${drawing}<h2>${esc(title)}</h2><p>${esc(hint)}</p><div class="line">${actions}</div></div>`
}
function rich(text) {
  return text.split(/```/).map((part,i)=>i%2?'<pre>'+esc(part.replace(/^[a-z0-9_+#.-]*\r?\n/i,'').trimEnd())+'</pre>':
    esc(part).replace(/`([^`\n]+)`/g,'<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/^#{1,4} (.+)$/gm,'<strong>$1</strong>')).join('')
}
function turn(t) {
  const p=profile(t.profile)
  const file=t.context?`<details><summary>Контекст · ${size(t.context.length)}</summary><div class="context-text">${esc(t.context)}</div></details>`:''
  return `<article class="turn"><div class="human"><div class="meta">Вы · ${clock(t.created)}</div><div class="text">${esc(t.text)}</div>${file}</div>
    <div class="reply"><div class="meta">${avatar(p)}<b>${esc(p.name)}</b>${p.name!==provider(p)?esc(provider(p)):''}${t.answer?mini('copy','Скопировать ответ','copy',t.id):''}</div>
    <div class="answer">${rich(t.answer||'')}</div>${t.state==='pending'?'<small class="muted">Ожидаю ответ…</small>':''}
    ${t.error?`<div class="warn">${esc(t.error)} ${btn('reuse','Вернуть вопрос','link',t.id)}</div>`:''}</div></article>`
}
function render() {
  renderNav()
  $('history').innerHTML=data.turns.length?data.turns.map(turn).join(''):empty()
  bottom()
  if (!operation && data.busy) {
    show('В другой вкладке выполняется запрос.')
    clearTimeout(pollTimer)
    pollTimer=setTimeout(()=>reload().catch(report),1200)
  }
}
let reloadNumber=0
async function reload() {
  const number=++reloadNumber
  const next=await api('state',{project})
  if(number!==reloadNumber || next.project.id!==project) return
  data=next
  if(!profile(active)) active=localStorage.getItem('active/'+project)
  if(!profile(active)) active=data.profiles.find(x=>x.enabled)?.id||'codex'
  render()
}
function report(e){show(e instanceof TypeError?'Нет связи с сервером Пульта. Проверьте запуск приложения.':e.message)}
function modal(title,html) {
  dialog.innerHTML=`<div class="title"><h2 id="modal-title">${esc(title)}</h2>${mini('close','Закрыть','close')}</div>${html}<div id="issue" role="alert" class="warn"></div>`
  if(!dialog.open) dialog.showModal()
  dialog.scrollTop=0
}
function accounts() {
  const count=data.profiles.filter(p=>p.enabled).length
  modal('Управление пулом',`<p>В пуле ${count} из ${data.profiles.length}. Отключение сохранит вход и переписку.</p>`+data.profiles.map(p=>{
    const action=!p.enabled?'':busyCheck.has(p.id)?'':p.login?btn('login','Войти','',p.id):!p.ready?btn(local(p)?'local-setup':'refresh','Проверить','',p.id):p.id===active?
      mini('more','Параметры сессии','dots',p.id):btn('pick','Выбрать','',p.id)
    return `<div class="account">${avatar(p)}<div class="stack"><b>${esc(p.name)}</b><small title="${esc(info(p))}">${esc(info(p))}</small><small title="${esc(identity(p))}">${esc(local(p) && p.ready?label(p):identity(p))}</small></div>
      ${action}<button class="toggle" role="switch" aria-label="${esc(p.name)} в пуле" aria-checked="${!!p.enabled}" data-act="toggle" data-id="${p.id}"></button></div>`
  }).join('')+`<div class="actions">${btn('refresh-all','Обновить','plain','','refresh')}<span class="spacer"></span>${btn('new-profile','Добавить аккаунт','primary','','plus')}</div>`)
  dialog.dataset.mode='accounts'
}
function autoSetup() {
  const models=data.profiles.filter(local)
  const rows=models.map(p=>`<div class="account">${avatar(p)}${stack(p.name,p.model)}
    <button class="toggle" role="switch" aria-label="${esc(p.name)} в пуле" aria-checked="${!!p.enabled}" data-act="auto-toggle" data-id="${p.id}"></button></div>
    ${p.enabled && !p.ready?'<p class="warn">'+esc(info(p))+'</p>':''}`).join('')
  modal('Авто · Ollama',`<p>Выберите локальные модели для пула. Если доступна одна, все вопросы получит она. При сбое Пульт не повторит отправку автоматически.</p>
    ${rows}<p>Чтобы скачать недостающие модели, запустите Ollama и выполните нужную команду в терминале.</p>
    <pre>${models.map(p=>'ollama pull '+esc(p.model)).join('\n')}</pre>
    <div class="actions">${btn('auto-refresh','Проверить','plain','','refresh')}${btn('close','Готово','primary')}</div>`)
  dialog.dataset.mode='auto'
}
async function refreshLocal() {
  await Promise.all(data.profiles.filter(p=>local(p) && p.enabled).map(p=>refresh(p.id)))
  if(dialog.open && dialog.dataset.mode==='auto') autoSetup()
}
function localSetup(p) {
  modal('Ollama · '+p.name,`<p>${p.id==='ollama-fast'?'Для коротких вопросов и учёбы.':'Для задач с кодом.'} Модель работает на этом компьютере без API-ключа.</p>
    <p>Запустите Ollama. Если модели ещё нет, выполните в терминале команду для загрузки.</p>
    <pre id="command">ollama pull ${esc(p.model)}</pre>
    ${p.enabled && !p.ready?'<p class="warn">'+esc(info(p))+'</p>':''}
    <div class="actions">${btn('copy-command','Скопировать','','','copy')}${btn('connect-local',p.enabled?'Проверить':'Включить и проверить','primary',p.id)}</div>`)
}
function login(p) {
  modal('Вход · '+p.name,`<p>Выполните команду в ${data.platform==='win32'?'PowerShell':'Терминале'} и выберите вход через ${p.provider==='codex'?'ChatGPT':'подписку Claude'}. После авторизации вернитесь сюда.</p>
    <pre id="command">${esc(p.loginCommand)}</pre><p>${p.builtin?'Это стандартный профиль CLI. Для дополнительного аккаунта создайте отдельный профиль.':'У этого аккаунта своя папка настроек. Вход в основном клиенте сохранится.'}</p>
    <div class="actions">${btn('copy-command','Скопировать','','','copy')}${btn('verify','Проверить вход','primary',p.id)}</div>`)
}
const sourceTurns=p=>data.turns.filter(t=>t.state==='done' && t.id>p.seen)
function excerpt(p) {
  const lines=sourceTurns(p).map(t=>'Вы\n'+t.text+'\n\n'+(local(profile(t.profile))?profile(t.profile).name:provider(profile(t.profile)))+'\n'+t.answer).join('\n\n')
  const masked=lines.replace(/(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{10,}|Bearer [\w._-]{8,}|(?:api[_-]?key|token|password|пароль)\s*[:=]\s*\S+)/gi,'[скрыто]')
  return masked.length>18000?'… [начало пропущено]\n'+masked.slice(-18000):masked
}
function context(p,reset=false) {
  const switching=p.id!==active, target=reset?{...p,seen:0}:p
  targetId=p.id
  targetIdentity=p.identity
  const txt=(!switching && !reset && attached) || excerpt(target) || data.project.note
  const subtitle=p.id===AUTO?'Пульт выберет Fast или Coding по вопросу и фрагменту. Перед отправкой вы подтвердите получателя.':local(p)?(reset?'Пульт начнёт новую локальную сессию.':target.seen?'Модель получит до 8 последних пар своей сессии. Ниже можно добавить другие реплики.':'Модель получит только вопрос и выбранный фрагмент.'):
    reset?'Прежняя сессия останется в CLI. Пульт начнёт новую при отправке.':
    target.seen?'Пульт продолжит сессию этого аккаунта. Ниже только новые реплики после его последнего ответа.':'Пульт создаст отдельную сессию при первой отправке.'
  modal(reset?'Начать новую сессию':switching?'Сменить аккаунт':'Контекст сообщения',`<div class="account">${avatar(p)}${stack(p.name,identity(p)||label(p))}</div>
    <p>${esc(subtitle)} Проверьте текст и удалите лишнее. Он уйдёт только со следующим сообщением.</p>
    <div class="controls"><div class="line">${btn('excerpt','Реплики · '+sourceTurns(target).length)}${data.project.note?btn('insert-note','Заметка'):''}${btn('clear','Очистить','plain')}</div><small id="count"></small></div>
    <textarea id="handoff" rows="9" maxlength="24000" placeholder="Например, цель проекта и принятые решения" aria-label="Передаваемый контекст">${esc(txt)}</textarea>
    <div class="actions">${btn('without',switching?'Без передачи':'Без вложения','plain')}${btn('apply',switching?'Сменить и приложить':'Приложить','primary')}</div>`)
  dialog.dataset.mode='context'
  dialog.dataset.reset=reset?'1':''
  $('handoff').oninput=count
  count()
}
function count() {
  const n=$('handoff').value.length
  $('count').textContent=size(n)
  dialog.querySelector('[data-act=apply]').disabled=!$('handoff').value.trim()||n>24000
}
function activate(p,txt='') {
  dialog.close()
  active=p.id
  localStorage.setItem('active/'+project,p.id)
  renderNav()
  attached=txt
  compose()
  render()
  show()
  msg.focus()
}
function pick(p) {
  if(p.id===AUTO) {
    if(active!==AUTO) activate(p)
    if(!p.ready) autoSetup()
    else msg.focus()
    return
  }
  if(local(p) && !p.ready) return localSetup(p)
  if(!p.enabled) return accounts()
  if(!p.ready) return p.login?login(p):accounts()
  if(p.id===active) {dialog.close();return msg.focus()}
  if(data.turns.some(t=>t.state==='done') || data.project.note) return context(p)
  activate(p)
}
async function refresh(id) {
  if(busyCheck.has(id)) return
  busyCheck.add(id)
  if(!operation) render()
  if(dialog.open && dialog.dataset.mode==='accounts') accounts()
  try {await api('check',{profile:id})} finally {busyCheck.delete(id)}
  if(operation) return
  const prev=current()?.identity
  await reload()
  if(prev && current().identity!==prev) show('Подключение изменилось. Проверьте получателя и контекст.')
  if(dialog.open && dialog.dataset.mode==='accounts') accounts()
}
async function send(approval) {
  if(operation) {await api('stop',{operation}); return}
  if($('send').disabled) return
  const text=msg.value, context=attached
  const p=active===AUTO?routing().target:current()
  if(!p?.ready) return show('Проверьте доступность модели.')
  if(active===AUTO && context && approval!==keyOf(p)) {
    modal('Подтвердите получателя',`<div class="account">${avatar(p)}${stack(p.name,p.model)}</div>
      <p>Вместе с вопросом модель получит этот фрагмент и историю своей сессии.</p>
      <pre>${esc(context)}</pre>
      <div class="actions">${btn('close','Отмена','plain')}${btn('send-confirmed','Отправить в '+p.name,'primary',keyOf(p))}</div>`)
    return
  }
  operation=crypto.randomUUID()
  const b={project,profile:active,identity:p.identity,revision:data.project.revision,operation,text,context}
  if(active===AUTO) b.target=p.id
  show(checking(p))
  compose()
  let started=false, result=false, problem
  try {
    const res=await post('send',b)
    if(!res.ok) throw Error('Сервер отклонил запрос.')
    const reader=res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer='',answer
    for (;;) {
      const {done,value}=await reader.read()
      if(done) break
      buffer+=value
      const events=buffer.split('\n')
      buffer=events.pop()
      for (const line of events) {
        const e=JSON.parse(line)
        if(e.type==='error') throw Error(e.error)
        if(e.type==='started') {
          started=true
          msg.value=''
          drafts.delete(selectedKey)
          attached=''
          compose()
          show()
          $('history').querySelector('.empty')?.remove()
          $('history').insertAdjacentHTML('beforeend',turn({profile:p.id,created:Date.now(),text,context,state:'pending'}))
          answer=$('history').lastElementChild.querySelector('.answer')
          bottom()
        }
        if(e.type==='delta') {
          const s=$('scroll'),follow=s.scrollHeight-s.scrollTop-s.clientHeight<90
          answer.nextElementSibling?.remove()
          answer.append(e.value)
          if(follow) bottom()
        }
        if(e.type==='done') result=true
      }
    }
    if(!result) throw Error('Соединение прервалось. Проверьте историю перед повтором.')
  } catch(e) {problem=e}
  finally {
    operation=null
    await reload()
    if(problem) {
      if(!started) {
        msg.value=text
        edit()
        show(problem.message,active===AUTO?'auto-refresh':'refresh-all','Обновить статус')
      } else show('Прерванный ответ не войдёт в контекст. Сессия начнётся заново.','context','Выбрать контекст')
    } else {show();msg.focus()}
  }
}
async function action(a,id,el) {
  if(a==='menu') return document.body.classList.toggle('show')
  if(a==='close') return dialog.close()
  if(!data) return
  if(a==='send') return send()
  if(a==='copy') {
    await navigator.clipboard.writeText(data.turns.find(t=>t.id===Number(id)).answer)
    el.innerHTML=icon('check')
    setTimeout(()=>el.innerHTML=icon('copy'),1600)
    return
  }
  if(operation || data.busy) return show('Дождитесь ответа или остановите запрос.')
  document.body.classList.remove('show')
  const p=profile(id)||current()
  if(!['apply','without','excerpt','clear','insert-note','verify','toggle','refresh','refresh-all','copy-command'].includes(a)) dialog.dataset.mode=''
  switch(a) {
    case 'project':
      project=id;active=null; localStorage.setItem('project',id);show(); await reload();break
    case 'new-project':
    case 'new-profile': {
      const isProfile=a==='new-profile'
      modal(isProfile?'Новый аккаунт':'Новый проект', (isProfile?'<label for="provider">Клиент</label><select id="provider"><option value="codex">Codex</option><option value="claude">Claude Code</option></select>':'')+
        `<label for="name">Название</label><input id="name" maxlength="60" placeholder="${isProfile?'Например, Рабочий':'Название проекта'}"><p>${isProfile?'Для входа будет создан отдельный профиль CLI.':'У проекта своя история и заметка. Доступ к файлам не требуется.'}</p><div class="actions">${btn('close','Отмена','plain')}${btn(isProfile?'create-profile':'create-project','Создать','primary')}</div>`)
      $('name').focus();break
    }
    case 'create-project': {
      const r=await api('project',{name:$('name').value})
      dialog.close();await action('project',r.id);break
    }
    case 'create-profile': {
      const r=await api('profile',{provider:$('provider').value,name:$('name').value})
      await reload()
      login(profile(r.id))
      await refresh(r.id)
      break
    }
    case 'accounts': accounts();break
    case 'toggle':
      await api('pool',{profile:id,enabled:!p.enabled})
      await reload(); accounts()
      if(!p.enabled) await refresh(id)
      break
    case 'send-confirmed':dialog.close();return send(id)
    case 'auto-setup':autoSetup();break
    case 'auto-toggle':
      el.disabled=true
      dialog.dataset.mode='auto'
      await api('pool',{profile:id,enabled:!p.enabled})
      await reload()
      if(!p.enabled) await refresh(id)
      if(dialog.open && dialog.dataset.mode==='auto') autoSetup()
      break
    case 'auto-refresh':
      if(dialog.open) dialog.dataset.mode='auto'
      show();await refreshLocal();break
    case 'local-setup':localSetup(p);break
    case 'connect-local':
      el.disabled=true
      el.textContent='Проверяю…'
      try {
        if(!p.enabled) await api('pool',{profile:id,enabled:true})
        await refresh(id)
        if(dialog.open && el.isConnected) pick(profile(id))
      } catch(e) {
        if(dialog.open && el.isConnected) localSetup(profile(id))
        throw e
      }
      break
    case 'login':login(p);break
    case 'copy-command':await navigator.clipboard.writeText($('command').textContent);el.textContent='Скопировано';break
    case 'verify':
      el.textContent='Проверяю…';el.disabled=true
      await refresh(id)
      if(!dialog.open) return
      if(profile(id).ready) pick(profile(id))
      else {login(profile(id));$('issue').textContent=profile(id).reason}
      break
    case 'refresh-all':show(); await Promise.all(data.profiles.filter(p=>p.enabled).map(p=>refresh(p.id)));break
    case 'refresh':show();if(id===AUTO) await refreshLocal();else await refresh(id);break
    case 'pick':pick(p);break
    case 'more':context(p,true);break
    case 'note':
      modal('Заметка проекта',`<p>Цель, решения и следующий шаг. Заметка хранится локально. Добавьте её в контекст, когда захотите передать собеседнику.</p>
        <textarea id="note-text" aria-label="Заметка проекта" rows="8" maxlength="12000">${esc(data.project.note)}</textarea>
        <div class="actions">${btn('save-note','Сохранить','primary')}${p.ready?btn('save-attach','Сохранить и приложить'):''}</div>`)
      $('note-text').focus();break
    case 'save-note':
    case 'save-attach': {
      const text=$('note-text').value
      await api('note',{project,text,revision:data.project.revision})
      dialog.close();await reload()
      if(a==='save-attach') {attached=text;compose();msg.focus()}
      break
    }
    case 'context': if(p.ready) context(p);else accounts();break
    case 'detach':attached='';compose();break
    case 'clear':$('handoff').value=''; count();break
    case 'excerpt':$('handoff').value=excerpt(dialog.dataset.reset?{seen:0}:profile(targetId));count();break
    case 'insert-note':$('handoff').value=data.project.note;count();break
    case 'apply':
    case 'without': {
      const target=profile(targetId)
      if(!target.ready || target.identity!==targetIdentity) throw Error('Получатель изменился. Откройте список аккаунтов заново.')
      const text=a==='apply'?$('handoff').value:''
      if(dialog.dataset.reset) {
        await api('reset',{project,profile:targetId,identity:targetIdentity})
        await reload()
      }
      activate(target,text);break
    }
    case 'reuse': {
      const t=data.turns.find(x=>x.id===Number(id))
      if(t.profile!==active && !(active===AUTO && local(profile(t.profile)))) throw Error('Сначала выберите исходный профиль.')
      msg.value=t.text;edit();msg.focus();break
    }
    case 'about':
      modal('Данные и подписки',`<p>Пульт хранит текст чатов и заметки в локальной базе SQLite. Каждый аккаунт получает отдельную сессию для каждого проекта.</p>
      <p>При смене профиля проверьте фрагмент переписки. Он отправится вместе с вопросом. Внешние файлы и токены Пульт к нему не прикладывает.</p>
      <p>Авто учитывает код, объём текста и количество шагов. Для короткого уточнения Пульт старается сохранить последнюю модель. Для ручного выбора нажмите Fast или Coding.</p>
      <p>Fast и Coding используют локальную Ollama. Пульт передаёт до 8 завершённых пар из той же сессии без старых вложений. При сбое другой профиль автоматически не подключается.</p>
      <p>Работают установленные Codex CLI и Claude Code. Запросы расходуют лимит плана. Если у провайдера включены дополнительные кредиты, возможны списания. Для Claude остаток здесь недоступен.</p>
      <p>Этап 0 · Личный локальный прототип. Чтобы начать заново, откройте управление пулом и нажмите «…» у текущего аккаунта.</p><div class="actions">${btn('quit','Остановить Пульт','plain')}<span class="spacer"></span>${btn('close','Понятно','primary')}</div>`);break
    case 'quit':
      modal('Остановить Пульт?',`<p>История сохранится. Неотправленные черновики вкладки пропадут. Для повторного запуска используйте npm start.</p><div class="actions">${btn('close','Отмена','plain')}${btn('confirm-quit','Остановить','primary')}</div>`);break
    case 'confirm-quit':
      await api('quit')
      document.body.innerHTML='<main><div class="empty"><h2>Пульт остановлен</h2><p>Теперь эту вкладку можно закрыть.</p></div></main>'
      break
  }
}
document.addEventListener('click',e=>{
  const el=e.target.closest('button[data-act]')
  if (el) action(el.dataset.act,el.dataset.id,el).catch(report)
})
msg.oninput=edit
msg.onkeydown=e=>{
  if(e.key==='Enter' && !e.shiftKey && !e.isComposing){e.preventDefault();if(!operation)send().catch(report)}
}
dialog.addEventListener('keydown',e=>{if(e.key==='Enter' && e.target.id==='name')dialog.querySelector('.primary').click()})
document.addEventListener('keydown',e=>{if(e.key==='Escape')document.body.classList.remove('show')})
async function start(){
  try {await reload()} catch(e) {if(project==='first') throw e;project='first';await reload()}
  await action('refresh-all')
}
start().catch(report)
