import { budgetBlock, localProfiles } from './budget'
import { suggestCodex, type PlanHost } from './CodexStep'
import { dependencies, replySelection, replySources, type Plan, type StepModel, type Task } from './queue'
import { codingModel, same, workload, type LocalModel, type Workload } from './routing'

export type Proposal = {
  step:Task, kind:Workload, reason:string, target?:StepModel, reserve?:number
}

export function sameTarget(a:StepModel, b:StepModel) {
  if (a.provider!=='codex') return b.provider!=='codex' && same(a,b)
  return b.provider==='codex' && a.profile===b.profile && a.version===b.version &&
    a.identity===b.identity && a.name===b.name && a.effort===b.effort
}

// Use only the task specification and the dependency graph. Neither prior
// replies nor project notes are used to choose their own next recipient.
function classifyStep(plan:Plan,step:Task):[Workload,string] {
  const deps=dependencies(plan,step)
  if (deps.length>1) return ['Reasoning','Сверка результатов нескольких шагов']
  if (deps.length && /редактор|рецензент|reviewer|editor/iu.test(step.role))
    return ['Reasoning','Проверка результата']
  return workload(step.input+'\n'+step.expected)
}

function localChoice(kind:Workload,models:LocalModel[]) {
  const {General,Reasoning}=localProfiles(models)
  const coding=codingModel(models)
  if (kind==='General') return {model:General,specialist:true}
  if (kind==='Coding') return {model:coding??Reasoning??General,specialist:!!coding}
  return {model:Reasoning??coding??General,specialist:!!Reasoning}
}

// Defaults for brand-new local plans, before any recipient has been chosen.
export function assignLocal(tasks:Task[],models:LocalModel[]) {
  const plan={tasks,goal:'',memory:''}
  return tasks.map(step=>{
    const [kind]=classifyStep(plan,step)
    const {model}=localChoice(kind,models)
    return model ? {...step,model} : step
  })
}

export function propose(plan:Plan,models:LocalModel[],host?:PlanHost,minimum=20):Proposal[] {
  const localBlock=budgetBlock(plan,'ollama')
  const cloudBlock=budgetBlock(plan,'codex')
  const mixed=host && host.project.id===plan.project && !cloudBlock
  return plan.tasks.filter(step=>step.state==='queued').map(step=>{
    const [kind,reason]=classifyStep(plan,step)
    if (localBlock) return {step,kind,reason:localBlock}
    if (!step.input.trim()) return {step,kind,reason:'Заполните входные данные'}
    const {model,specialist}=localChoice(kind,models)
    const preferCloud=!model || !specialist || dependencies(plan,step).length>1
    if (mixed && preferCloud) {
      const selected=suggestCodex(host,kind!=='General',minimum)
      if (selected) return {step,kind,reason,target:selected.model,reserve:selected.reserve}
    }
    const why=host && preferCloud
      ? cloudBlock || (!host.chat ? 'Нужен чат проекта' : 'Нет доступного профиля Codex с нужным остатком')
      : ''
    const fallback=!specialist && model ? 'Локальная замена' : ''
    return {step,kind,target:model,reason:[reason, why, model ? fallback : 'Нет моделей Ollama'].filter(Boolean).join(' · ')}
  })
}

export function hasContext(plan:Plan,step:Task) {
  return !!(plan.sharedMemory || step.memory || step.records?.length || replySources(plan,step).length)
}

export function reassign(plan:Plan,step:Task,model:StepModel,manualModel:boolean):Task {
  // Materialize implicit dependencies of legacy plans before removing grants.
  const deps=dependencies(plan,step).map(t=>t.id)
  return {...step,model,manualModel,memory:false,records:undefined,...replySelection(deps,[])}
}

// Recheck the entire selected set on apply. Never silently swap a model,
// profile, account identity or CLI version underneath a visible preview.
export function applySelection(plan:Plan,selected:Proposal[],current:Proposal[]) {
  const replacements=new Map<string,StepModel>()
  for (const {step,target} of selected) {
    const live=current.find(row=>row.step===step)
    if (!live?.target || !target || !sameTarget(target,live.target) ||
      step.state!=='queued' || !plan.tasks.includes(step)) return
    if (!sameTarget(step.model,target)) replacements.set(step.id,target)
  }
  return plan.tasks.map(step=>{
    const target=replacements.get(step.id)
    return target ? reassign(plan,step,target,false) : step
  })
}
