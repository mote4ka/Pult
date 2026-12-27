import { webcrypto } from "node:crypto"
import { beforeEach, afterEach, expect, it, vi } from "vitest"
import { editPlan, Queue, restore, task, type Plan } from './queue'
import { decryptDraft, draftOf, encryptDraft, imported, swap } from './transfer'

beforeEach(()=>{vi.stubGlobal("crypto",webcrypto)})
afterEach(()=>{vi.unstubAllGlobals()})
const password='a unique project passphrase'
function source():Plan{
  const a=task('Тесты','Проверь сложение','Проверки',{provider:'codex',name:'gpt',profile:'private-account',identity:'private-id',version:'9',effort:null})
  const b=task('Итог','Собери','Решение',{name:'qwen',digest:'private-weight'},true)
  return {project:'private-project',memory:'private-note',goal:'Проект A',tasks:[
    {...a,state:'done',answer:'private-text',records:[{id:'private-record',version:'1'}]},b]}
}

it('encrypts only the visible fields with independent randomness and authenticates a packet',async()=>{
  const draft=draftOf(source())
  expect(JSON.stringify(draft)).not.toContain('private')
  expect(draft.steps[1]!.wait).toEqual([0])
  const packet=await encryptDraft(draft,password)
  expect(packet).not.toContain('Проект')
  expect(await encryptDraft(draft,password)).not.toBe(packet)
  expect(await decryptDraft(packet,password)).toEqual(draft)
  await expect(decryptDraft(packet,password+'x')).rejects.toContain('пароль')
  await expect(decryptDraft(packet.slice(0,71)+(packet[71]==='a'?'b':'a')+packet.slice(72),password)).rejects.toContain('целостность')
  await expect(decryptDraft('PULT-PLAN-2.'+packet,password)).rejects.toContain('версию')
},15000)

it('keeps the previous local version and its costs through restart, without sending imported steps',async()=>{
  const first=source()
  const second:Plan={...source(),project:'second',goal:'Версия B',spent:{elapsed:310,tokens:22,unknown:1}}
  const incoming=editPlan(second,imported(second,draftOf(first)))
  expect(incoming.tasks[0]!.id).not.toBe(first.tasks[0]!.id)
  expect(incoming.tasks[1]!.dependsOn).toEqual([incoming.tasks[0]!.id])
  expect(incoming.tasks.every(t=>!t.model.name && !t.memory && !t.previous && !t.answer && !t.records)).toBe(true)
  const open=restore(JSON.stringify(incoming),'second')
  const generate=vi.fn()
  await new Queue(open,[],vi.fn(),generate).start()
  expect(generate).not.toHaveBeenCalled()
  expect(()=>imported(open,draftOf(first))).toThrow()
  const old=editPlan(open,swap(open))
  expect(old.tasks).toEqual(second.tasks)
  expect(old.goal).toBe('Версия B')
  expect(old.spent).toEqual(second.spent)
  expect(old.project).toBe('second')
  expect(old.alternate?.goal).toBe('Проект A')
})

it('rejects credentials, invalid dependency graphs, extra access fields and short passwords',async()=>{
  expect(()=>draftOf({...source(),goal:'api_key=test'})).toThrow()
  const draft=draftOf(source())
  await expect(encryptDraft(draft,'short')).rejects.toContain('пароль')
  const unexpected={...draft,proxy:'hidden',records:['hidden'],steps:draft.steps.map(s=>({...s,model:'hidden',token:'hidden'}))}
  expect(JSON.stringify(imported({...source(),tasks:[]},unexpected))).not.toContain('hidden')
  draft.steps[0]!.wait=[1]
  expect(()=>imported(source(),draft)).toThrow()
})

it('does not grant access to project memory through plan export, import or a version switch',()=>{
  const plan={...source(),sharedMemory:true}
  const packet=draftOf(plan)
  expect(packet).not.toHaveProperty('sharedMemory')
  const incoming=editPlan(plan,imported(plan,packet))
  expect(incoming.sharedMemory).toBeUndefined()
  const selected={...incoming,sharedMemory:true}
  expect(editPlan(selected,swap(selected)).sharedMemory).toBeUndefined()
})
