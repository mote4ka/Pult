import { expect, it } from 'vitest'
import { continuesLocal, dispatch, localThread } from './dispatch'
import type { Turn, Project, Conversation, Profile } from '../ipc/workspace'

import type { Status } from '../features/Usage'

const models = [{name:'mini',digest:'1'}, {name:'coder',digest:'2'}]
const turn = {profile:'ollama:coder',model:'coder',digest:'2',text:'задача',answer:'ответ',state:'done'} as Turn

const project = {blocked:[],restricted:false} as unknown as Project
const chat = {id:'chat',turns:1} as Conversation
const profiles = [{id:'one',enabled:true},{id:'two',enabled:true}] as Profile[]
const status = {ready:true,identity:'account',windows:[{left:50}],models:[
  {id:'codex',efforts:[],images:true}, {id:'mini',efforts:[],images:false}
]} as unknown as Status

it('only selects eligible CLI accounts and never uses a local fallback',()=>{
  for (const invalid of [{ready:false},{stale:true},{identity:''},{windows:[{left:0}]},{models:[]}]) {
    expect(dispatch('быстро', project, chat, profiles, {one:{...status,...invalid} as Status},'one',false,turn)).toBeUndefined()
  }
  expect(dispatch('продолжи', project, chat, profiles, {},'one',false,turn)).toBeUndefined()
  expect(dispatch('привет', {...project,restricted:true,allowed:[]},chat,profiles,{one:status},'one',false)).toBeUndefined()
  expect(dispatch('привет', {...project,blocked:['two']},chat,profiles,{two:status},'one',false)).toBeUndefined()
  expect(dispatch('привет',project,chat,profiles,{two:status},'one',false)?.profile.id).toBe('two')
})
it('uses coding and image capabilities and keeps verified follow-ups with their model',()=>{
  const pick = (text:string, images=false, last?:Turn) => dispatch(text,project,chat,profiles,{one:status},'one',images,last)?.model.id
  expect(pick('привет')).toBe('mini')
  expect(pick('Напиши функцию на Python')).toBe('codex')
  expect(pick('https://github.com/mote4ka/Pult')).toBe('codex')
  expect(pick('опиши фото',true)).toBe('codex')
  expect(pick('продолжи',false,{...turn,profile:'one',cursor:'account',model:'codex'})).toBe('codex')
  expect(pick('продолжи',false,{...turn,profile:'one',cursor:'different',model:'codex'})).toBe('mini')
})
it('keeps contiguous local context and stops at a provider change or incomplete turn',()=>{
  for (const boundary of [{profile:'web:1'},{profile:'cli'},{state:'failed' as const},{model:'mini'}]) {
    expect(localThread([turn,{...turn,...boundary},turn],models[1]!,'ещё').map(m=>m.content)).toEqual(['задача','ответ','ещё'])
  }
  expect(localThread(Array(10).fill(turn),models[1]!,'ещё')).toHaveLength(13)
})
it('never uses a prior model or its context across a weights change, unknown version or Codex turn',()=>{
  const a = models[1]!
  const b = {...a,digest:'3'}
  const request = (rows: Turn[], model = a) => localThread(rows,model,'ещё').map(m=>m.content)
  expect(continuesLocal(turn,a)).toBe(true)
  expect(request([turn])).toEqual(['задача','ответ','ещё'])
  expect(continuesLocal(turn,b)).toBe(false)
  expect(request([turn],b)).toEqual(['ещё'])
  for (const boundary of [{...turn,digest:b.digest},{...turn,digest:undefined},
    {...turn,digest:''},{...turn,profile:'codex'}]) {
    expect(continuesLocal(boundary,a)).toBe(false)
    expect(request([turn,boundary])).toEqual(['ещё'])
  }
  expect(request([{...turn,digest:''}],{...a,digest:''})).toEqual(['ещё'])
})
