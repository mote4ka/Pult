import { useEffect, useRef, useState } from 'react'
import { Check, Crown, GitMerge, LoaderCircle, Square, UsersRound, Workflow, X } from 'lucide-react'
import { locale, quotaText, statusText, tr } from '../i18n'
import type { Accounts, Status } from './Usage'
import { provisionalReset } from './quota'
import { stageLabel } from './Activity'
import { PermissionCard } from './AgentPermissions'
import type { PoolTarget, usePool } from './AccountPool'
import { applyTeam, resetTeam, sameWorker, stopTeam, teamBusy, teamPending, type Team, type TeamInput, type useOrchestrator } from '../state/team'
import './team.css'

type Props = {
  accounts:Accounts, input: TeamInput, team?:Team, permission?:Team['permission'], options: ReturnType<typeof usePool>['options'],
  settings:ReturnType<typeof useOrchestrator>, linked:boolean, ready:boolean, canApply:boolean,
  project:string, name:(id:string)=>string, close:()=>void, consult:()=>void, consultations:number,
}

export function teamLabel(team:Team){
  switch(team.phase){
    case 'planning': return tr('Leader is planning')
    case 'running': return tr('Workers are running')
    case 'review': return tr('Leader is reviewing')
    case 'applying': return tr('Applying changes…')
    case 'applied': return tr('Changes applied')
    case 'failed': return tr('Team stopped')
    default: return team.result?.approved ? tr('Leader approved') : tr('Changes withheld')
  }
}

function Remaining({status, target}:{status?:Status, target:PoolTarget}) {
  if (!status || status.stale || status.identity !== target.identity || !status.windows.length)
    return <small>{tr('Remaining quota unknown')}</small>
  return <small className="team-quota">{status.windows.map((w, index) => {
    const title = provisionalReset(w,status.checkedAt)
      ? tr('Codex reports 100% remaining. The reset time may change after the next request.')
      : w.reset ? tr('Resets ') + new Date(w.reset * 1000).toLocaleString(locale) : tr('Reset time unknown')
    return <span key={index} title={title} data-low={w.left <= 20}>
      {quotaText(w.label)} {w.left > 0 && w.left < 1 ? '<1' : Math.floor(w.left)}%
    </span>
  })}</small>
}

export function TeamPanel({accounts,input,team,permission,options,settings,linked,ready,canApply,project,name,close,consult,consultations}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const current=dialog.current!
    current.showModal()
    return ()=>current.close()
  },[])
  const content=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if (content.current) content.current.scrollTop=0
  },[team?.phase,permission?.id])
  const [chosen,select]=useState(settings.members)
  const lost=chosen.some(m=>!options.some(o=>sameWorker(m,o)))
  const pending=teamPending(team)
  const working=teamBusy(team)
  const result=team?.result
  const generation=(pending && team ? team.input : input).generation
  function toggle({profile,version,identity}:PoolTarget){
    select(selected=>selected.some(m=>m.profile===profile) ? selected.filter(m=>m.profile!==profile)
      : [...selected,{profile,version,identity}])
  }
  function save(members:PoolTarget[]){
    settings.save(members)
    if (team && !pending) resetTeam(team)
    close()
  }
  return <dialog ref={dialog} className="team-panel" aria-label={tr('Orchestrator')}
    onCancel={e=>{e.preventDefault();close()}}>
    <header>
      <Workflow aria-hidden/><h2>{tr('Orchestrator')}</h2>
      <button type="button" className="icon" aria-label={tr('Close')} onClick={close}><X /></button>
    </header>
    <div className="team-content" ref={content}>
      <div className="team-lead"><Crown/>{tr('Leader')} <strong>{name(input.leader.profile)}</strong>
        <Remaining target={input.leader} status={accounts[input.leader.profile]}/>
        <span>{[generation.model,generation.effort].filter(Boolean).join(' · ')}</span>
      </div>
      {!pending && <>
        <p>{tr('Send messages as usual. The leader can answer directly or assign work to selected accounts and review their changes.')}</p>
        <strong>{tr('Workers · {0} of 3',chosen.length)}</strong>
        <div className="team-choices">
          {options.map(o=>{
            const selected=chosen.some(m=>sameWorker(m,o))
            return <button type="button" key={o.profile} aria-pressed={selected} disabled={!selected && chosen.length===3}
              onClick={()=>toggle(o)}>
              {selected && <Check/>}<span className="truncate">{o.name}</span><Remaining target={o} status={accounts[o.profile]}/>
            </button>
          })}
        </div>
        {!linked ? <small className="warning">{tr('Link a Git working folder or an empty folder for Team.')}</small>
          : !options.length ? <small>{tr('No other account has access, available quota and the same model settings.')}</small>
          : !ready && <small className="warning">{tr('Finish the current task, queue or night mode before enabling the orchestrator.')}</small>}
        {lost && <div role="alert" className="warning">{tr('The pool changed. Review the accounts before sending.')}
          <button type="button" className="plain" onClick={()=>select([])}>{tr('Choose again')}</button></div>}
        <small>{tr('Workers receive their assignment and a private copy of tracked text files in the first folder. Each uses its own quota. Only you can apply changes.')}</small>
        <small>{tr('Keep Pult open. Background mode, the assistant, built-in subagents and terminal commands are paused for these requests.')}</small>
        <button type="button" className="plain team-consult" onClick={consult}>
          <UsersRound/>{tr('Ask another account separately')}{consultations>0 && ' · '+consultations}
        </button>
      </>}
      {team && <>
        <strong role="status">{working && <LoaderCircle className="spin"/>}{teamLabel(team)}</strong>
        {team.error && <p className="warning" role="alert">{team.error}</p>}
        {permission && <PermissionCard prompt={permission} operation={team.operation}
          key={permission.id} profile={name(input.leader.profile)} project={project}/>}
        {result && <>
          {result.report && <p className="team-report" dir="auto">{statusText(result.report)}</p>}
          {!!result.conflicts.length && <p className="warning">{tr('Conflicting paths')} · {result.conflicts.join(', ')}</p>}
          {result.edits.map(edit=><details key={edit.slot+':'+edit.path}>
            <summary>{name(team.input.members[edit.slot-1]!.profile)} · {edit.created ? '+ ' : ''}{edit.path}</summary>
            <pre dir="ltr">{edit.diff.split('\n').map((line,i)=><span key={i} data-sign={line[0]}>{line+'\n'}</span>)}</pre>
          </details>)}
          {team.phase==='ready' && result.token && !canApply &&
            <p className="warning">{tr('Wait for this chat to be idle and check access for all original team accounts.')}</p>}
          {team.phase==='ready' && result.token && <small>{tr('Check every patch. Applying writes these files locally without a commit or push. Pending patches expire after 12 hours or on exit.')}</small>}
        </>}
        {team.tasks.map(({task,slot},i)=>{
          const m=team.input.members[slot-1]!
          const progress=team.progress[slot]
          return <section className="team-worker" key={m.profile}>
            <div><b>{slot}</b><strong className="truncate">{name(m.profile)}</strong>
              <Remaining target={m} status={accounts[m.profile]}/>
              {progress?.tokens!=null && <small>{tr('Tokens')} · {progress.tokens.toLocaleString(locale)}</small>}
              {progress?.done!=null && <small>{progress.done ? tr('Completed') : tr('Failed')}</small>}
            </div>
            <p dir="auto">{task}</p>
            {working && progress && progress.done==null && <small className="truncate">{progress.detail ?? stageLabel(progress.stage)}</small>}
            {result && <p dir="auto">{statusText(result.reports[i] ?? '')}</p>}
          </section>
        })}
      </>}
    </div>
    <footer>
      {!pending && <>
        {settings.enabled && <button className="plain" type="button" onClick={()=>save([])}>{tr('Disable orchestrator')}</button>}
        <button className="primary" disabled={!ready || lost || !chosen.length} type="button" onClick={()=>save(chosen)}>
          {settings.enabled ? tr('Save') : tr('Enable orchestrator')}
        </button>
      </>}
      {team && pending && <>
        {working && team.phase!=='applying' && <button className="plain" disabled={team.stopping} onClick={()=>void stopTeam(team)}>
          <Square/>{tr('Stop team')}</button>}
        {team.phase==='ready' && result?.token && <>
          <button className="plain" type="button" onClick={()=>resetTeam(team)}>{tr('Discard changes')}</button>
          <button className="primary" type="button" disabled={!canApply} onClick={()=>void applyTeam(team)}>
            <GitMerge/>{tr('Apply files · {0}',result.edits.length)}
          </button>
        </>}
      </>}
    </footer>
  </dialog>
}
