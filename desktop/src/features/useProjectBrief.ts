import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import { memoryDraft, type SummarySource } from '../local/memoryDraft'
import { possibleSecret } from '../local/transfer'
import { withMemory } from './webTransfer'

type Snapshot = { revision:string, original:string, text:string, omitted:boolean }

async function read(project:string) {
  const source=await invoke<SummarySource & {revision:string}>('memory_source',{project,chat:null})
  if (!source.revision) throw Error('missing revision')
  return source
}

// The draft lives only in the project-keyed dialog. A new switch always reads
// a new snapshot, but background updates never overwrite edits during review.
export function useProjectBrief(project:string, key:string, enabled:boolean) {
  const [automatic,setAutomatic]=useState(()=>withMemory(key+':brief'))
  const [preferenceError,warn]=useState(false)
  const [snapshot,setSnapshot]=useState<Snapshot>()
  const [error,fail]=useState('')
  const [loading,wait]=useState(false)
  const [request,refresh]=useState(0)
  const text=snapshot?.text ?? ''

  useEffect(()=>{
    if (!enabled) { setSnapshot(undefined); fail(''); wait(false); return }
    let cancelled=false
    wait(true)
    read(project).then(source=>{
      if (cancelled) return
      const {draft,next,omitted}=memoryDraft(source,false)
      const content=[draft.decision,next && tr('Next step')+'\n'+next].filter(Boolean).join('\n\n')
      const original=content && tr('Use this project brief as background. Verify the current state before making changes.')+'\n\n'+content
      setSnapshot({revision:source.revision,original,text:original,omitted})
      fail('')
    }).catch(()=>{
      if (!cancelled) fail(tr('Could not read the source. Check the project and chat.'))
    }).finally(()=>{ if (!cancelled) wait(false) })
    return ()=>{ cancelled=true }
  },[project,enabled,request])

  function toggle() {
    try {
      if (automatic) localStorage.removeItem(key+':brief')
      else localStorage.setItem(key+':brief','on')
      setAutomatic(!automatic)
      warn(false)
    } catch { warn(true) }
  }

  async function verify() {
    try {
      const current=await read(project)
      if (current.revision===snapshot?.revision) return true
      fail(tr('Project data changed. Refresh the brief before continuing.'))
    } catch { fail(tr('Could not read the source. Check the project and chat.')) }
    return false
  }

  const problem=error || (!snapshot || !text.trim() ? tr('No saved results here yet. Choose another source or enter a summary yourself.') :
    possibleSecret.test(text) || text.includes('\0') ? tr('Possible secret in the selection. Remove it before copying.') :
    text.length>8000 ? tr('Shorten the brief to 8,000 characters.') : '')
  return {
    automatic,toggle,preferenceError,loading,problem,text,verify,
    revision:snapshot?.revision,omitted:snapshot?.omitted,dirty:!!snapshot && snapshot.original!==text,
    update:()=>refresh(n=>n+1), edit:(value:string)=>setSnapshot(s=>s && {...s,text:value}),
  }
}
