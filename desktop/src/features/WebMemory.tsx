import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, BookOpen, Copy, MessageSquare, Pin, PinOff, X } from 'lucide-react'
import { tr } from '../i18n'
import { formatEntries, reference, MemoryPanel, MemoryProvider, useProjectMemory, type Entry, type MemoryDraft } from '../local/Memory'
import { useLinks } from './webLinks'
import type { Profile } from '../ipc/workspace'
import { readPins, stillLinked, switchKey, verifiedProfile, type ChatDestination } from './webTransfer'
import { possibleSecret } from '../local/transfer'
import { estimateSharedTokens } from '../state/contextBudget'
import './webMemory.css'

type Props = {
  initial?:MemoryDraft, sourceChat?:string, choose?:(profile:Profile)=>void,
  scope?:string, switchTo?:number, chatDestination?:ChatDestination,
  project:string, name?:string, slots:number[], active?:number, disabled:boolean,
  close:()=>void, visit:(slot:number)=>void
}

export function WebMemory(props:Props) {
  return createPortal(<MemoryProvider key={switchKey(props.scope,props.project)} project={props.project}>
    <Panel {...props}/>
  </MemoryProvider>,document.body)
}

function current(chosen:Entry[], entries:Entry[]) {
  return chosen.every(e=>entries.some(row=>row.id===e.id && row.version===e.version &&
    row.decision===e.decision && row.source===e.source && row.author===e.author))
}

function Panel({project,name,slots,active,disabled,close,visit,initial,sourceChat,switchTo,scope,chatDestination,choose}:Props) {
  const [draft,seed]=useState(initial)
  const {entries,loading,error,load}=useProjectMemory()
  const dialog=useRef<HTMLDialogElement>(null)
  const [chosen,select]=useState<Entry[]>([])
  const [target,pick]=useState(switchTo ?? active ?? slots[0]!)
  const key=switchKey(scope,project)
  const [pins,setPins]=useState(()=>readPins(key))
  const [pinError,warnPins]=useState(false)
  const prepare=useRef(!!switchTo)
  const [preview,review]=useState(false)
  const [copying,lock]=useState(false)
  const [status,report]=useState('')
  const [discard,ask]=useState(false)
  const stale=!current(chosen,entries)
  const busy=loading || copying || disabled || !slots.includes(target)
  const links=useLinks(scope,project)
  const profile=chatDestination && verifiedProfile(links[target],chatDestination.profiles,chatDestination.accounts)
  const account=profile && chatDestination?.accounts[profile.id]
  const pinned=!!pins?.length && pins.length===chosen.length && pins.every((p,i)=>
    p.id===chosen[i]?.id && p.version===chosen[i]?.version)
  const outdated=pins && (!pins.length || pins.some(p=>!entries.some(e=>e.id===p.id && e.version===p.version)))
  const prompt=tr('Continue the project using the following notes as background. Check the current state before making changes.')+
    formatEntries(chosen)
  const problem=stale ? tr('Selection changed. Review the entries again.') :
    possibleSecret.test(prompt) ? tr('Possible secret in the selection. Remove it before copying.') :
    prompt.length>24000 ? tr('Shorten the text or select fewer entries.') : ''

  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])

  // Take one snapshot per switch. A subsequent database refresh may invalidate
  // it but must never silently replace the text currently being reviewed.
  useEffect(()=>{
    if (!prepare.current || loading || error) return
    prepare.current=false
    if (outdated || !entries.length) return
    const items=pins ? pins.map(p=>entries.find(e=>e.id===p.id)!) : entries.slice(0,1)
    select(items)
    review(true)
  },[loading,error,outdated,entries,pins])

  function pinSelection(clear:boolean) {
    const refs=clear ? undefined : chosen.map(reference)
    try {
      if (refs) localStorage.setItem(key+':pins',JSON.stringify(refs))
      else localStorage.removeItem(key+':pins')
      setPins(refs)
      warnPins(false)
    } catch { warnPins(true) }
  }

  function openChat() {
    if (!chatDestination || !profile || !account || busy || problem || error || !chosen.length) return
    const transfer={slot:target,profile:profile.id,project,identity:account.identity,version:account.version,
      text:prompt,records:chosen.map(reference)}
    if (!stillLinked(scope,transfer)) {
      report(tr('Sign-in changed. Select the recipient again.'))
      return
    }
    close()
    chatDestination.open(transfer)
  }

  function dismiss() {
    if (copying) return
    if (preview && !switchTo) { review(false); report(''); return }
    if (dialog.current?.querySelector('.memory-edit')) { ask(!discard); return }
    close()
  }

  async function copy(open:boolean) {
    if (!preview || !chosen.length || busy || problem || !slots.includes(target)) return
    lock(true)
    report('')
    // Keep WebKit's user activation while the local store rechecks the
    // reviewed revisions. A rejected item must never write an old snapshot.
    async function checked() {
      const fresh=await load()
      if (!fresh || !dialog.current?.open || !current(chosen,fresh)) throw Error('stale')
      return prompt
    }
    try {
      if (typeof ClipboardItem!=='undefined' && navigator.clipboard?.write) {
        const content=checked().then(text=>new Blob([text],{type:'text/plain'}))
        await navigator.clipboard.write([new ClipboardItem({'text/plain':content})])
      } else {
        const text=await checked()
        await navigator.clipboard.writeText(text)
      }
      if (!dialog.current?.open) return
      if (open) {
        close()
        if (target!==active) visit(target)
      } else report(tr('Copied'))
    } catch {
      report(tr('Copy failed. Check the selection or copy the preview manually.'))
    } finally { lock(false) }
  }

  return <dialog ref={dialog} className="web-memory" aria-label={tr('Shared memory')}
    onCancel={e=>{ e.preventDefault(); dismiss() }}>
    <header>
      <BookOpen/><h2>{tr('Shared memory')}</h2>
      <span className="truncate">{name}</span>
      {active && <strong>Web {active}{switchTo && ' → Web '+target}</strong>}
      <button className="icon" disabled={copying} aria-label={preview ? tr('Close preview') : tr('Close')} onClick={dismiss}><X/></button>
    </header>
    {discard && <div role="alert" className="local-row">
      <button disabled={loading} onClick={close}>{tr('Discard unsaved changes')}</button>
      <button onClick={()=>ask(false)}>{tr('Cancel')}</button>
    </div>}
    {pinError && <small role="alert" className="warning">{tr('Could not save this selection on the device.')}</small>}
    {preview ? <div className="web-review">
      <label>{tr('Web destination')}
        <select value={target} disabled={busy} onChange={e=>{pick(Number(e.target.value));report('')}}>
          {slots.map(n=><option key={n} value={n}>Web {n}</option>)}
        </select>
      </label>
      {switchTo && <small>{pinned ? tr('Pinned selection') : tr('Check the selected project notes before switching.')}</small>}
      {(error || problem) ? <p className="warning" role="alert">{error || problem}</p> : <>
        <textarea readOnly aria-label={tr('Memory preview')} value={prompt}/>
        <div className="local-row">
          <small>{tr('{0} characters · about {1} tokens',prompt.length,estimateSharedTokens(prompt))}</small>
          <button className="plain" disabled={busy} onClick={()=>pinSelection(pinned)}>
            {pinned ? <PinOff/> : <Pin/>}{pinned ? tr('Unpin selection') : tr('Pin for Web switches')}
          </button>
        </div>
        {chatDestination && profile && account && <button className="web-to-chat" disabled={busy} onClick={openChat}>
          <MessageSquare/>{tr('Review in Pult chat · {0}',profile.name)}<ArrowRight/>
        </button>}
        <small>{tr('Paste the text into the website after checking the account. Nothing is sent automatically.')}</small>
        <div className="local-row">
          <button disabled={busy} onClick={()=>void copy(false)}><Copy/>{tr('Copy')}</button>
          <button className="primary" disabled={busy} onClick={()=>void copy(true)}>{tr('Copy and open Web {0}',target)}<ArrowRight/></button>
        </div>
        {status && <small role="status">{status}</small>}
      </>}
      <button className="plain" disabled={copying} onClick={()=>{review(false);report('')}}>{tr('Change selection')}</button>
    </div> : <MemoryPanel initial={draft} sourceChat={sourceChat} busy={disabled || discard} capture={active ? 'Web '+active : 'Pult'} onContinue={entry=>{
      seed(undefined)
      if (!entry) { select([]); return }
      select([entry])
      if (!switchTo) pick(slots.find(slot=>slot!==active) ?? slots[0]!)
      report('')
      review(true)
    }} pick={entry=>{
      const marked=chosen.some(e=>e.id===entry.id)
      return <label className="web-entry">
        <input type="checkbox" checked={marked} disabled={busy || (!marked && chosen.length>=12)}
          onChange={()=>select(marked ? chosen.filter(e=>e.id!==entry.id) : [...chosen,entry])}/>
        <span>{entry.decision}</span>
      </label>
    }}>
      {outdated && !loading && !error && <div className="local-row">
        <small role="alert" className="warning">{tr('Pinned notes changed. Choose the entries again.')}</small>
        <button onClick={()=>pinSelection(true)} disabled={busy}>{tr('Unpin selection')}</button>
      </div>}
      {!entries.length && !loading && !error && <small>{tr('Save a summary here or add a decision in the agent queue.')}</small>}
      {problem && <small role="alert" className="warning">{problem}</small>}
      <div className="local-row">
        <strong>{chosen.length} / 12</strong>
        {!!chosen.length && <button className="plain" onClick={()=>select([])}>{tr('Reset selection')}</button>}
        <button className="primary" disabled={busy || !chosen.length || !!error || !!problem}
          onClick={()=>review(true)}>{tr('Continue work')}<ArrowRight/></button>
      </div>
    </MemoryPanel>}
    {switchTo && !discard && <footer>
      {choose && profile && <button className="plain" disabled={busy} onClick={()=>{
        if (dialog.current?.querySelector('.memory-edit')) { ask(true); return }
        close()
        choose(profile)
      }}>{tr('Switch to {0} without memory', profile.name)}</button>}
      <button className="plain" disabled={busy} onClick={()=>{
        if (dialog.current?.querySelector('.memory-edit')) { ask(true); return }
        close()
        visit(target)
      }}>{tr('Open Web {0} without copying',target)}</button>
    </footer>}
  </dialog>
}
