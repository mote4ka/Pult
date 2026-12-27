import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, BookOpen, Copy, X } from 'lucide-react'
import { tr } from '../i18n'
import { MemoryPanel, MemoryProvider, useProjectMemory, type Entry, type MemoryDraft } from '../local/Memory'
import { possibleSecret } from '../local/transfer'
import { estimateSharedTokens } from '../state/contextBudget'
import './webMemory.css'

type Props = {
  initial?:MemoryDraft,
  project:string, name?:string, slots:number[], active?:number, disabled:boolean,
  close:()=>void, visit:(slot:number)=>void
}

export function WebMemory(props:Props) {
  return createPortal(<MemoryProvider key={props.project} project={props.project}>
    <Panel {...props}/>
  </MemoryProvider>,document.body)
}

function current(chosen:Entry[], entries:Entry[]) {
  return chosen.every(e=>entries.some(row=>row.id===e.id && row.version===e.version &&
    row.decision===e.decision && row.source===e.source && row.author===e.author))
}

function Panel({name,slots,active,disabled,close,visit,initial}:Props) {
  const [draft,seed]=useState(initial)
  const {entries,loading,error,load}=useProjectMemory()
  const dialog=useRef<HTMLDialogElement>(null)
  const [chosen,select]=useState<Entry[]>([])
  const [target,pick]=useState(active ?? slots[0]!)
  const [preview,review]=useState(false)
  const [copying,lock]=useState(false)
  const [status,report]=useState('')
  const [discard,ask]=useState(false)
  const stale=!current(chosen,entries)
  const busy=loading || copying || disabled
  const prompt=tr('Continue the project using the following notes as background. Check the current state before making changes.')+
    chosen.map(e=>'\n\n['+e.source+' · '+e.author+']\n'+e.decision).join('')
  const problem=stale ? tr('Selection changed. Review the entries again.') :
    possibleSecret.test(prompt) ? tr('Possible secret in the selection. Remove it before copying.') :
    prompt.length>24000 ? tr('Shorten the text or select fewer entries.') : ''

  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])

  function dismiss() {
    if (copying) return
    if (preview) { review(false); report(''); return }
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
      {active && <strong>Web {active}</strong>}
      <button className="icon" disabled={copying} aria-label={preview ? tr('Close preview') : tr('Close')} onClick={dismiss}><X/></button>
    </header>
    {discard && <div role="alert" className="local-row">
      <button disabled={loading} onClick={close}>{tr('Discard unsaved changes')}</button>
      <button onClick={()=>ask(false)}>{tr('Cancel')}</button>
    </div>}
    {preview ? <div className="web-review">
      <label>{tr('Web destination')}
        <select value={target} disabled={busy} onChange={e=>{pick(Number(e.target.value));report('')}}>
          {slots.map(n=><option key={n} value={n}>Web {n}</option>)}
        </select>
      </label>
      <small>{tr('Paste the text into the website after checking the account. Nothing is sent automatically.')}</small>
      {(error || problem) ? <p className="warning" role="alert">{error || problem}</p> : <>
        <textarea readOnly aria-label={tr('Memory preview')} value={prompt}/>
        <small>{tr('{0} characters · about {1} tokens',prompt.length,estimateSharedTokens(prompt))}</small>
        <div className="local-row">
          <button disabled={busy} onClick={()=>void copy(false)}><Copy/>{tr('Copy')}</button>
          <button className="primary" disabled={busy} onClick={()=>void copy(true)}>{tr('Copy and open Web {0}',target)}<ArrowRight/></button>
        </div>
        {status && <small role="status">{status}</small>}
      </>}
      <button className="plain" disabled={copying} onClick={dismiss}>{tr('Change selection')}</button>
    </div> : <MemoryPanel initial={draft} busy={disabled || discard} capture={active ? 'Web '+active : 'Pult'} onContinue={entry=>{
      seed(undefined)
      if (!entry) { select([]); return }
      select([entry])
      pick(slots.find(slot=>slot!==active) ?? slots[0]!)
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
      {!entries.length && !loading && !error && <small>{tr('Save a summary here or add a decision in the agent queue.')}</small>}
      {problem && <small role="alert" className="warning">{problem}</small>}
      <div className="local-row">
        <strong>{chosen.length} / 12</strong>
        {!!chosen.length && <button className="plain" onClick={()=>select([])}>{tr('Reset selection')}</button>}
        <button className="primary" disabled={busy || !chosen.length || !!error || !!problem}
          onClick={()=>review(true)}>{tr('Continue work')}<ArrowRight/></button>
      </div>
    </MemoryPanel>}
  </dialog>
}
