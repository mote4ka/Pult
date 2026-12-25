import { WebChat, type Connection } from './WebChat'
import { tr } from '../i18n'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ExternalLink, House, RefreshCw } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { remember, remembered, sites, type Site } from './CodexWeb'
import './webChats.css'

// All mounts control ONE native child. Never let a late open outlive pause,
// or an old project's pause hide the new project.
let operations = Promise.resolve()
function serial(run: () => Promise<void>) {
  operations = operations.then(run).catch(() => {})
}

let verificationPage = false
let retainedProject: string | undefined
let release: ReturnType<typeof setTimeout> | undefined
async function discard() {
  await invoke('web_chat', {slot:0,service:'codex'})
  verificationPage = false
  retainedProject = undefined
}

export function viewport(node: HTMLElement) {
  const box = node.getBoundingClientRect()
  const { innerWidth:w, innerHeight:h } = window
  if (w <= 0 || h <= 0 || box.width < 2 || box.height < 2 || box.top <= 0) return
  const left = Math.max(0,box.left / w), top = box.top / h
  const right = Math.min(1,box.right / w), bottom = Math.min(1,box.bottom / h)
  if (right > left && bottom > top) return {left,top,right,bottom}
}

type Props = { connection?:Connection, forceCodex?:boolean, project:string, initialSlot?:number, suspended?:boolean, close:()=>void, clearRequest?:()=>void }

export function WebChats({project,initialSlot,suspended,close,connection,forceCodex,clearRequest}: Props) {
  const [{service,slot},select] = useState(() => {
    const saved = remembered(project,initialSlot)
    return forceCodex ? {...saved, service:'codex' as const} : saved
  })
  const device = connection?.login.device
  const verifying = !!device?.code && device.project === project && service === 'codex'
  const locked = !!device && device.project === project
  const host = useRef<HTMLDivElement>(null)
  const [error,warn] = useState('')
  const [browserError,browserWarn] = useState('')
  const [attempt,retry] = useState(0)
  useLayoutEffect(() => {
    const node = host.current!
    let live = true, active = false, queued = false, failed = false
    let previous = ''
    clearTimeout(release)
    warn('')
    browserWarn('')
    function update() {
      if (queued || failed || !live) return
      queued = true
      serial(async () => {
        queued = false
        if (!live || failed) return
        const blocked = suspended || document.querySelector('dialog[open],.popup,[aria-modal="true"]:not(dialog)')
        const bounds = !blocked && viewport(node)
        try {
          if (!bounds) {
            if (active) await invoke('pause_web_chat')
            active = false
            return
          }
          const size = JSON.stringify(bounds)
          if (!active) {
            if (retainedProject && retainedProject !== project) await discard()
            await invoke('web_chat',{service,slot,bounds})
            if (verifying !== verificationPage) {
              if (service === 'codex') await invoke('web_action',{service,slot,action:verifying ? 'device' : 'home'})
              verificationPage = verifying
            }
            retainedProject = project
            if (live) remember(project,{service,slot})
            active = true
          } else if (previous !== size) {
            await invoke('resize_web_chat',{bounds})
          }
          previous = size
        } catch (err) {
          failed = true
          if (live) warn(typeof err === 'string' ? err : 'Не удалось открыть сайт. Попробуйте браузер.')
          await discard()
        }
      })
    }
    const resize = new ResizeObserver(update)
    resize.observe(node)
    const changes = new MutationObserver(update)
    changes.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','aria-modal']})
    window.addEventListener('resize',update)
    update()
    return () => {
      live = false
      resize.disconnect()
      changes.disconnect()
      window.removeEventListener('resize',update)
      serial(async () => { if (active) await invoke('pause_web_chat').catch(discard) })
      // Brief returns resume the same page. Release idle WebKit memory while
      // retaining the site's signed-in profile on disk.
      release = setTimeout(() => serial(discard), 90000)
    }
  },[project,service,slot,suspended,attempt,verifying])

  function navigate(action: 'reload' | 'home') {
    serial(async () => {
      try { await invoke('web_action',{service,slot,action}) }
      catch { warn(tr('Could not open Codex Web inside Pult.')) }
    })
  }
  async function browser() {
    browserWarn('')
    try { await invoke('open_codex_web',{target:'browser',service}) }
    catch { browserWarn('Не удалось открыть браузер.') }
  }

  return <section className="web-workspace" aria-label="Веб-чат">
    <div className="web-tools">
      <button className="icon" aria-label="Вернуться в чат Pult" title="Вернуться в чат Pult" onClick={close}><ArrowLeft/></button>
      <select disabled={locked} aria-label="Веб-сервис" value={service}
        onChange={e=>select({service:e.target.value as Site,slot})}>
        {Object.entries(sites).map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select>
      <select disabled={locked} aria-label="Веб-профиль" title="Отдельные входы на сайте. Для Web 2–9 на Mac нужна macOS 14 или новее."
        value={slot} onChange={e=>{ clearRequest?.(); select({service,slot:Number(e.target.value)}) }}>
        {Array.from({length:9},(_,i)=><option key={i} value={i+1}>Web {i+1}</option>)}
      </select>
      <small className="truncate">История на сайте</small>
      <button className="icon" disabled={locked} aria-label={tr('Codex Web home')} onClick={()=>navigate('home')}><House/></button>
      <button className="icon" aria-label={tr('Reload page')} onClick={()=>navigate('reload')}><RefreshCw/></button>
      <button className="icon" disabled={locked} aria-label="Открыть сайт в браузере" title="Открыть сайт в браузере с его отдельным входом" onClick={()=>void browser()}><ExternalLink/></button>
    </div>
    {service === 'codex' && connection && <WebChat key={slot + ':' + (connection.requested ?? '')} {...connection} slot={slot}/>}
    {browserError && <p className="warning" role="alert">{browserError}</p>}
    {error && <div className="web-issue"><p className="warning" role="alert">{error}</p>
      <button onClick={()=>retry(n=>n+1)}>Повторить</button></div>}
    <div className="web-viewport" ref={host}/>
  </section>
}
