import { expect, it } from 'vitest'
import { dispatch, localThread } from './dispatch'
import type { Turn, Project, Conversation } from '../ipc/workspace'

const models = [{name:'mini',digest:'1'}, {name:'coder',digest:'2'}]
const turn = {profile:'ollama:coder',model:'coder',text:'задача',answer:'ответ',state:'done'} as Turn
it('continues on the last local model and respects a manual override',()=>{
  const pick = (manual:string) => dispatch(manual?'local':'auto','продолжи',{} as Project,{} as Conversation,[],{},'',models,manual,1,turn)
  expect(pick('')?.label).toBe('coder')
  expect(pick('mini')?.label).toBe('mini')
})
it('keeps contiguous local context and stops at a provider change or incomplete turn',()=>{
  for (const boundary of [{profile:'web:1'},{profile:'cli'},{state:'failed' as const},{model:'mini'}]) {
    expect(localThread([turn,{...turn,...boundary},turn],models[1]!,'ещё').map(m=>m.content)).toEqual(['задача','ответ','ещё'])
  }
  expect(localThread(Array(10).fill(turn),models[1]!,'ещё')).toHaveLength(13)
})
