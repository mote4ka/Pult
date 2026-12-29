import { BookOpen, Globe, Plus, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { WebMemory } from './WebMemory'
import { quotaText, tr } from '../i18n'
import type { Profile } from '../ipc/workspace'
import type { Accounts, Status } from './Usage'
import type { Links, WebLink } from './webLinks'
import { type useMemorySwitch, verifiedProfile, type ChatDestination } from './webTransfer'

// Only the linked CLI profile reports quota. Never infer the site's login.
function indicator(link: WebLink | undefined, profiles: Profile[], accounts: Accounts, verified?: Profile) {
  if (!link) return
  const profile = profiles.find(p => p.id === link.profile && p.enabled)
  if (!profile) return { text: tr('Unavailable for this chat') }
  const status: Status | undefined = accounts[profile.id]
  if (!status) return { text: tr('Checking profile…') }
  if (status.missingCli) return { text: tr('Install Codex CLI') }
  if (status.login) return { text: tr('Sign-in required') }
  if (status.stale || status.inspectionFailed || !status.identity) return { text: tr('Check again') }
  if (link.identity !== status.identity) return { text: tr('Relink profile') }
  const limit = status.windows?.reduce<Status['windows'][number] | undefined>(
    (min, w) => !min || w.left < min.left ? w : min, undefined)
  if (!verified && limit?.left !== 0) return { text: tr('Check again') }
  if (!limit) return { text: '—', detail: tr('Remaining quota unknown') }
  const left = limit.left > 0 && limit.left < 1 ? '<1' : Math.floor(limit.left)
  return { text: left + '%', detail: tr('{0}% left · {1}', left, quotaText(limit.label)), low: limit.left <= 20 }
}

type Props = {
  project:string, projectName?:string, sourceChat?:string, scope?:string, chatDestination?:ChatDestination,
  slots:number[], links:Links, profiles:Profile[], accounts:Accounts,
  active?:number, recipient?:string, disabled:boolean, switcher?:ReturnType<typeof useMemorySwitch>,
  visit:(slot:number)=>void, visitReviewed?:(slot:number)=>void, choose?:(profile:Profile)=>void, hide?:(slot:number)=>void
}

export function WebAccounts({project,projectName,sourceChat,scope,chatDestination,slots,links,profiles,accounts,active,recipient,disabled,visit,visitReviewed,choose,hide,switcher}:Props) {
  const [browsing,show]=useState(false)
  const destination=switcher?.destination
  function select(slot: number, chat?: Profile) {
    if (!chat || !choose) { visit(slot); return }
    if (switcher?.assist && recipient !== chat.id && chatDestination) switcher.prepare(slot)
    else choose(chat)
  }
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
        const badge = indicator(links[slot], profiles, accounts, verified)
        const detail = badge && 'Codex CLI · ' + (badge.detail ?? badge.text)
        const current=active===slot || (!!verified && recipient===verified.id)
        const chat=choose && verified
        const open=tr('Open Web {0} in this window',slot)
        const label=chat ? tr('Use Web {0} in chat · {1}',slot,chat.name) : open
        return <div key={slot} className="web-tab" data-current={current}>
          <button disabled={disabled} title={detail ? label + ' · ' + detail : label} aria-label={label} aria-description={detail} aria-pressed={current}
            onClick={()=>select(slot, chat)}>
            {!chat && <Globe/>}Web {slot}
            {verified && <span className="truncate">{verified.name}</span>}
            {badge && <small className="web-status" data-warn={!verified || badge.low}>{badge.text}</small>}
          </button>
          {chat && <button disabled={disabled} title={open} aria-label={open} onClick={()=>visit(slot)}><Globe/></button>}
          {hide && slot!==active && <button disabled={disabled} title={tr('Hide Web {0} shortcut',slot)}
            aria-label={tr('Hide Web {0} shortcut',slot)} onClick={()=>hide(slot)}><X/></button>}
        </div>
      })}
    </div>
    {next && <button className="web-add" disabled={disabled} onClick={()=>visit(next)}
      title={tr('Add Web {0} to this project',next)} aria-label={tr('Add Web {0} to this project',next)}><Plus/>Web</button>}
    {switcher && slots.length > 1 && <button className="web-assist" disabled={disabled}
      aria-pressed={switcher.assist} title={tr('Review project memory before switching Web accounts')}
      onClick={switcher.toggle}>{tr('With memory')}</button>}
    <button className="web-memory-open" disabled={disabled} onClick={()=>show(true)}
      title={tr('Shared memory')} aria-label={tr('Shared memory')}><BookOpen/><span>{tr('Memory')}</span></button>
  </div>
  {switcher?.preferenceError && <small role="alert">{tr('Could not save this selection on the device.')}</small>}
  {(browsing || destination) && <WebMemory key={JSON.stringify([scope,project,active])} project={project} name={projectName}
    scope={scope} sourceChat={sourceChat} chatDestination={chatDestination}
    slots={slots} active={active} disabled={disabled} close={()=>{show(false); switcher?.prepare(undefined)}} visit={visitReviewed ?? visit}
    switchTo={destination} choose={destination ? choose : undefined}/>}</>
}
