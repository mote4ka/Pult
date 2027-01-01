import { useEffect, useRef, useState } from 'react'
import { Check, Crown, GitMerge, LoaderCircle, Square, UsersRound, Workflow, X } from 'lucide-react'
import { locale, quotaText, statusText, tr } from '../i18n'
import type { Accounts, Status } from './Usage'
import { provisionalReset } from './quota'
import { stageLabel } from './Activity'
import { PermissionCard } from './AgentPermissions'
import type { PoolTarget, usePool } from './AccountPool'
import { checked, checkMatches, checkTeam, selection, selectFiles, applyTeam, resetTeam, sameWorker, stopTeam, teamBusy, teamPending, type Team, type TeamInput, type WorkMode, type useOrchestrator } from '../state/team'
import { effective, presetOf, presets, type AgentPermissions } from '../state/agentPermissions'
import './team.css'

type Props = {
  accounts:Accounts, input: TeamInput, team?:Team, permission?:Team['permission'], options: ReturnType<typeof usePool>['options'],
  settings:ReturnType<typeof useOrchestrator>, linked:boolean, ready:boolean, canApply:boolean,
  policy?:AgentPermissions, projectId:string, project:string, name:(id:string)=>string, close:()=>void, consult:()=>void, consultations:number,
}

export function teamLabel(team:Team){
  switch(team.phase){
    case 'planning': return tr('Leader is planning')
    case 'running': return tr('Workers are running')
    case 'review': return tr('Leader is reviewing')
    case 'checking': return tr('Checking selection…')
    case 'applying': return tr('Applying changes…')
    case 'applied': return tr('Changes applied')
    case 'failed': return tr('Team stopped')
    default: if (team.input.mode==='shared') return team.result?.report ? tr('Check the working folder') : tr('Team finished')
      if(team.restored && team.result?.token) return tr('Saved changes')
      return team.result?.approved ? tr('Leader approved') : tr('Changes withheld')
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

const checks = ['files','npm:test','npm:check','npm:lint','cargo:test','cargo:check','cargo:clippy','pytest']

function Proposal({team,canApply}:{team:Team,canApply:boolean}){
  const result=team.result!
  const reports=result.checks ?? []
  const tested=reports.filter(r=>r.check!=='files')
  const [check,setCheck]=useState(tested[0]?.check ?? 'files')
  const [cwd,setCwd]=useState(tested[0]?.cwd ?? '.')
  const paths=selection(team)
  const all=paths.length===result.edits.length
  const locked=team.phase!=='ready' || !!team.discarding
  const ready=checked(team)
  const change=(path:string,on:boolean)=>selectFiles(team,on ? [...paths,path] : paths.filter(p=>p!==path))
  const run=(id:string,dir:string)=>void checkTeam(team,id,dir.trim()||'.')
  const disabled=locked || !paths.length || !canApply
  return <section className="team-proposal">
    <div className="team-selection">
      <label><input type="checkbox" checked={all} disabled={locked} ref={el=>{if(el) el.indeterminate=!all && paths.length>0}}
        onChange={()=>selectFiles(team,all ? [] : result.edits.map(e=>e.path))}/>
        {tr('Selected files · {0} of {1}',paths.length,result.edits.length)}</label>
      {result.expires && <small>{tr('Available until {0}',new Date(result.expires*1000).toLocaleString(locale))}</small>}
    </div>
    {result.edits.map(e=><div className="team-file" key={e.path}>
      <input type="checkbox" aria-label={e.path} checked={paths.includes(e.path)} disabled={locked} onChange={ev=>change(e.path,ev.target.checked)}/>
      <details>
        <summary dir="auto">{e.created ? '+ ' : ''}{e.path} · #{e.slot}</summary>
        <pre dir="ltr">{e.diff.split('\n').map((line,i)=><span key={i} data-sign={line[0]}>{line+'\n'}</span>)}</pre>
      </details>
    </div>)}
    {team.changed?.length ? <p className="warning">{tr('Conflicting paths')} · {team.changed.join(', ')}</p> : null}
    {team.stale && <small className="warning">{tr('Check the selected files again before applying.')}</small>}
    <strong>{tr('Checks in a temporary copy')}</strong>
    {reports.map(r=>{
      const matches=!team.stale && r.proof===reports.at(-1)?.proof && checkMatches(r,paths)
      return <div key={r.check+':'+r.cwd} className="team-check-result">
        <details>
          <summary>{r.check==='files' ? tr('File compatibility only') : r.check+(r.cwd==='.' ? '' : ' · '+r.cwd)} · <strong className={!matches || !r.ok ? 'warning' : ''}>
            {!matches ? tr('Out of date') : r.ok ? tr('Passed') : tr('Failed')}</strong></summary>
          <small>{new Date(r.at*1000).toLocaleString(locale)} · {r.proof.slice(0,12)}{r.exit!==null && ' · exit '+r.exit}</small>
          <pre dir="ltr">{r.paths.join('\n')}{r.summary && '\n\n'+statusText(r.summary)}</pre>
        </details>
        {(!matches || !r.ok) && <button className="plain" type="button" disabled={disabled}
          onClick={()=>run(r.check,r.cwd)}>{tr('Recheck')}</button>}
      </div>
    })}
    <div className="team-check">
      <select aria-label={tr('Check to run')} value={check} disabled={locked} onChange={e=>setCheck(e.target.value)}>
        {checks.filter(id=>!tested.length || id!=='files').map(id=><option key={id} value={id}>{id==='files' ? tr('File compatibility only') : id}</option>)}
      </select>
      {check!=='files' && <input type="text" aria-label={tr('Relative test folder')} title={tr('Relative test folder')} placeholder={tr('Project root')} value={cwd==='.' ? '' : cwd} disabled={locked} onChange={e=>setCwd(e.target.value)}/>}
      <button className="plain" type="button" disabled={disabled} onClick={()=>run(check,check==='files' ? '.' : cwd)}>{tr('Check selection')}</button>
    </div>
    <small>{!tested.length && tr('File compatibility does not run tests.')+' '}{tr('Project dependencies are not copied. Each command needs your approval.')}</small>
    {!ready && !team.stale && paths.length>0 && <small className="warning">{tr('Check the selected files again before applying.')}</small>}
    {!all && paths.length>0 && <small className="warning">{tr('Applying will discard the unselected changes.')}</small>}
  </section>
}

export function TeamPanel({policy,projectId,accounts,input,team,permission,options,settings,linked,ready,canApply,project,name,close,consult,consultations}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const current=dialog.current!
    current.showModal()
    return ()=>current.close()
  },[])
  const content=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if (content.current) content.current.scrollTop=0
  },[team?.phase,team?.round,permission?.id])
  const preset = policy && presetOf(policy,effective(policy,projectId))
  const [chosen,select]=useState(settings.members)
  const [limits,setLimits]=useState(settings.agentLimits)
  const [mode,setMode]=useState<WorkMode>(settings.mode)
  const [confirmed,confirmShared]=useState(settings.enabled && settings.mode==='shared')
  const lost=chosen.some(m=>!options.some(o=>sameWorker(m,o)))
  const pending=teamPending(team)
  const working=teamBusy(team)
  const result=team?.result
  const generation=(pending && team ? team.input : input).generation
  function toggle({profile,version,identity}:PoolTarget){
    confirmShared(false)
    setLimits(prev => {
      const next = {...prev}
      delete next[profile]
      return next
    })
    select(selected=>selected.some(m=>m.profile===profile) ? selected.filter(m=>m.profile!==profile)
      : [...selected,{profile,version,identity}])
  }
  function save(members:PoolTarget[]){
    if (members.length && mode==='shared' && !confirmed) return
    settings.save(members,mode,limits)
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
        {!linked ? <small className="warning">{tr('Link a working folder before using the orchestrator.')}</small>
          : !options.length ? <small>{tr('No other account has access, available quota and the same model settings.')}</small>
          : !ready && <small className="warning">{tr('Finish the current task, queue or night mode before enabling the orchestrator.')}</small>}
        {lost && <div role="alert" className="warning">{tr('The pool changed. Review the accounts before sending.')}
          <button type="button" className="plain" onClick={()=>select([])}>{tr('Choose again')}</button></div>}
        {chosen.length>0 && !lost && <div className="team-mode team-agents">
          <strong>{tr('Codex subagents')}</strong>
          <small>{tr('Each account uses its own quota. Choose a maximum for each account or leave it off.')}</small>
          {[input.leader,...chosen].map(({profile}, index)=>{
            const label=name(profile)
            return <label key={profile}>
              <span className="truncate">{index===0 && <Crown aria-hidden/>}{label}</span>
              <select aria-label={tr('Subagents for {0}',label)} value={limits[profile] ?? 0}
                onChange={event=>setLimits({...limits,[profile]:Number(event.target.value)})}>
                <option value={0}>{tr('Off')}</option>
                {[1,2,3,4,5,6,7,8].map(n=><option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          })}
        </div>}
        <div className="team-mode">
          <label>{tr('Worker files')}
            <select value={mode} onChange={e=>{setMode(e.target.value as WorkMode);confirmShared(false)}}>
              <option value="shared">{tr('Shared folder')}</option>
              <option value="isolated">{tr('Private copies · Git only')}</option>
              <option value="sources">{tr('Private copies · include untracked sources')}</option>
            </select>
          </label>
          {policy && <small>{tr('Agent permissions')} · <strong>{preset ? tr(presets[preset]) : tr('Custom permissions')}</strong></small>}
          {mode==='shared' ? <>
            <p className="warning">{tr('Everyone works in the linked folders under the same permissions. Changes remain after cancellation. Conflict checks cover Pult file tools only. Commands can change other files.')}</p>
            <label className="team-confirm"><input type="checkbox" checked={confirmed} onChange={e=>confirmShared(e.target.checked)}/>
              {tr('Use project permissions for the selected workers')}</label>
          </> : <>
            <small>{tr('Private copies limit workers to file tools in the first folder. Review and apply the combined patch yourself.')}</small>
            {mode==='sources' && <small>{tr('Also include common source files outside the Git index. Hidden, ignored and generated files are skipped.')}</small>}
          </>}
        </div>
        <small>{tr('The leader uses project permissions. Each worker uses its own quota. Keep Pult open.')}</small>
        <button type="button" className="plain team-consult" onClick={consult}>
          <UsersRound/>{tr('Ask another account separately')}{consultations>0 && ' · '+consultations}
        </button>
      </>}
      {team && <>
        <strong role="status">{working && <LoaderCircle className="spin"/>}{teamLabel(team)}{!!team.round && team.round>1 && <small>{tr('Round {0}',team.round)}</small>}</strong>
        {team.input.mode==='shared' && <small className="warning">{tr('Shared folder · worker changes are saved immediately.')}</small>}
        {team.error && <p className="warning" role="alert">{team.error}</p>}
        {permission && <PermissionCard local={team.phase==='checking'} prompt={permission} operation={team.operation}
          key={permission.id} profile={name(team.input.members[(team.permissionSlot ?? 0)-1]?.profile ?? input.leader.profile)} project={project}/>}
        {!result && permission?.proposal && team.preview?.map(edit=><details key={edit.path}>
          <summary>{edit.path}</summary>
          <pre dir="ltr">{edit.diff}</pre>
        </details>)}
        {!result && team.checks?.map(r=><small key={r.check+r.cwd}>{r.check} · {r.cwd} · {r.ok ? tr('Passed') : tr('Failed')}</small>)}
        {result && <>
          {!result.token && result.checks?.map(r=><details key={r.check+':'+r.cwd}>
            <summary>{r.check==='files' ? tr('File compatibility only') : r.check+(r.cwd==='.' ? '' : ' · '+r.cwd)} · {r.ok ? tr('Passed') : tr('Failed')}</summary>
            <pre dir="ltr">{r.paths.join('\n')}{r.summary && '\n\n'+statusText(r.summary)}</pre>
          </details>)}
          {result.previous?.map((round,index)=><details key={index} className="team-round">
            <summary>{tr('Round {0}',index+1)} · {round.tasks.map(t=>name(team.input.members[t.slot-1]!.profile)).join(', ')}</summary>
            {round.report && <p className="warning">{statusText(round.report)}</p>}
            {round.conflicts.length>0 && <p>{tr('Conflicting paths')} · {round.conflicts.join(', ')}</p>}
            {round.tasks.map(({slot,task},i)=><section className="team-worker" key={slot}>
              <strong>{name(team.input.members[slot-1]!.profile)}</strong>
              {round.tokens[i]!=null && <small>{tr('Tokens')} · {round.tokens[i].toLocaleString(locale)}</small>}
              <p dir="auto">{task}</p><p dir="auto">{statusText(round.reports[i] ?? '')}</p>
            </section>)}
          </details>)}
          {!!result.written?.length && <details>
            <summary>{tr('Saved directly · {0}',result.written.length)}</summary>
            <pre dir="ltr">{result.written.join('\n')}</pre>
          </details>}
          {result.report && <p className="team-report" dir="auto">{statusText(result.report)}</p>}
          {!!result.conflicts.length && <p className="warning">{tr('Conflicting paths')} · {result.conflicts.join(', ')}</p>}
          {result.token ? <Proposal team={team} canApply={canApply}/> : result.edits.map(edit=><details key={edit.slot+':'+edit.path}>
            <summary>{name(team.input.members[edit.slot-1]!.profile)} · {edit.created ? '+ ' : ''}{edit.path}</summary>
            <pre dir="ltr">{edit.diff.split('\n').map((line,i)=><span key={i} data-sign={line[0]}>{line+'\n'}</span>)}</pre>
          </details>)}
          {team.phase==='ready' && result.token && !canApply &&
            <p className="warning">{tr('Wait for this chat to be idle and check access for all original team accounts.')}</p>}
          {team.phase==='ready' && result.token && <small>{tr('Approved proposals stay on this device for 12 hours, including after a restart. Applying saves files without a commit or push.')}</small>}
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
            {!!progress?.children?.length && <div className="team-children">
              {progress.children.map(child=><small key={child.id}>{tr('Subagents')} · {child.detail} · {
                child.status==='done' ? tr('Completed') : child.status==='failed' ? tr('Failed') : tr('Working…')
              }</small>)}
            </div>}
            {working && progress && progress.done==null && <small className="truncate">{progress.detail ?? stageLabel(progress.stage)}</small>}
            {result && <p dir="auto">{statusText(result.reports[i] ?? '')}</p>}
          </section>
        })}
      </>}
    </div>
    <footer>
      {!pending && <>
        {settings.enabled && <button className="plain" type="button" onClick={()=>save([])}>{tr('Disable orchestrator')}</button>}
        <button className="primary" disabled={!ready || lost || !chosen.length || mode==='shared' && !confirmed} type="button" onClick={()=>save(chosen)}>
          {settings.enabled ? tr('Save') : tr('Enable orchestrator')}
        </button>
      </>}
      {team && pending && <>
        {working && team.phase!=='applying' && <button className="plain" disabled={team.stopping} onClick={()=>void stopTeam(team)}>
          <Square/>{tr('Stop team')}</button>}
        {team.phase==='ready' && result?.token && <>
          <button className="plain" disabled={team.discarding} type="button" onClick={()=>void resetTeam(team)}>{tr('Discard changes')}</button>
          <button className="primary" type="button" disabled={!canApply || !!team.discarding || !checked(team)} onClick={()=>void applyTeam(team)}>
            <GitMerge/>{tr('Apply files · {0}',selection(team).length)}
          </button>
        </>}
      </>}
    </footer>
  </dialog>
}
