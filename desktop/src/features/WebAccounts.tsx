import { BookOpen, Globe, Plus, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { WebMemory } from './WebMemory'
import { tr } from '../i18n'
import type { Profile } from '../ipc/workspace'
import type { Accounts } from './Usage'
import type { Links } from './webLinks'
import { verifiedProfile, type ChatDestination } from './webTransfer'

type Props = {
  project:string, projectName?:string, scope?:string, chatDestination?:ChatDestination,
  slots:number[], links:Links, profiles:Profile[], accounts:Accounts,
  active?:number, recipient?:string, disabled:boolean,
  visit:(slot:number)=>void, visitReviewed?:(slot:number)=>void, choose?:(profile:Profile)=>void, hide?:(slot:number)=>void
}

export function WebAccounts({project,projectName,scope,chatDestination,slots,links,profiles,accounts,active,recipient,disabled,visit,visitReviewed,choose,hide}:Props) {
  const [memory,show]=useState(false)
  const strip = useRef<HTMLDivElement>(null)
  const next = Array.from({length:9},(_,i)=>i+1).find(n=>!slots.includes(n))
  useLayoutEffect(()=>{
    const node=strip.current
    const picked=node?.querySelector<HTMLElement>('[data-current=true]')
    if (!node || !picked) return
    const box=node.getBoundingClientRect(), item=picked.getBoundingClientRect()
    if (item.left<box.left) node.scrollLeft+=item.left-box.left
    else if (item.right>box.right) node.scrollLeft+=item.right-box.right
  },[active,recipient,slots.length])
  return <><div className="web-accounts" role="group" aria-label={tr('Web accounts in this project')}>
    <div ref={strip} className="web-strip">
      {slots.map(slot=>{
        const verified=verifiedProfile(links[slot],profiles,accounts)
        const current=active===slot || (!!verified && recipient===verified.id)
        const chat=choose && verified
        const open=tr('Open Web {0} in this window',slot)
        const label=chat ? tr('Use Web {0} in chat · {1}',slot,chat.name) : open
        return <div key={slot} className="web-tab" data-current={current}>
          <button disabled={disabled} title={label} aria-label={label} aria-pressed={current}
            onClick={()=>chat ? choose?.(chat) : visit(slot)}>
            {!chat && <Globe/>}Web {slot}
            {verified && <span className="truncate">{verified.name}</span>}
          </button>
          {chat && <button disabled={disabled} title={open} aria-label={open} onClick={()=>visit(slot)}><Globe/></button>}
          {hide && slot!==active && <button disabled={disabled} title={tr('Hide Web {0} shortcut',slot)}
            aria-label={tr('Hide Web {0} shortcut',slot)} onClick={()=>hide(slot)}><X/></button>}
        </div>
      })}
    </div>
    {next && <button className="web-add" disabled={disabled} onClick={()=>visit(next)}
      title={tr('Add Web {0} to this project',next)} aria-label={tr('Add Web {0} to this project',next)}><Plus/>Web</button>}
    <button className="web-memory-open" disabled={disabled} onClick={()=>show(true)}
      title={tr('Shared memory')} aria-label={tr('Shared memory')}><BookOpen/><span>{tr('Memory')}</span></button>
  </div>
  {memory && <WebMemory key={JSON.stringify([scope,project,active])} project={project} name={projectName}
    scope={scope} chatDestination={chatDestination}
    slots={slots} active={active} disabled={disabled} close={()=>show(false)} visit={visitReviewed ?? visit}/>}</>
}
