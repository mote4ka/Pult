import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Chat } from '../src/chat.mjs'
import { routeLocal } from '../public/router.js'

const fast='ollama-fast', coding='ollama-coding'
const local=[fast,coding].map(id=>({id,provider:'ollama',enabled:1,ready:true,identity:'weights-'+id}))
const noop=()=>{}

test('classify Russian and English questions, code, multi-step work and long attachments',()=>{
  for(const text of ['Привет!', 'Сколько будет 7 плюс 5?', 'Какой код города Москвы?', 'Сделай краткий пересказ рассказа «Работа».', 'Translate this sentence.', 'capital of Spain?', 'Я'.repeat(1199)]) {
    assert.equal(routeLocal(text,'',local).target.id,fast,text)
  }
  for(const text of ['Напиши код', 'Найди ошибку в скрипте', 'Как устроен REST API?', 'Fix the function',
    'TypeError: x is undefined', 'SELECT name FROM users', 'Проанализируй текст', 'Prove that a² ≥ 0',
    '1. Изучи\n2. Сравни\n3. Выбери', 'Кто? Что? Когда?', 'Я'.repeat(1200)]) {
    assert.equal(routeLocal(text,'',local).target.id,coding,text)
  }
  for(const context of ['const total = a + b', 'текст '.repeat(250)]) {
    assert.equal(routeLocal('Объясни',context,local).target.id,coding)
  }
})

test('only enabled, verified local profiles qualify, including the single available fallback',()=>{
  const [a,b]=local
  const blocked=[{...a,enabled:0},{...b,ready:false},{...a,identity:''},{...b,provider:'codex'},{...a,id:'custom'}]
  assert.equal(routeLocal('Привет','',blocked).target,undefined)
  for(const [text,only] of [['Привет',b],['Python',a]]) {
    const {target,reason}=routeLocal(text,'',[only,...blocked])
    assert.equal(target,only)
    assert.match(reason,/одна/)
  }
})

async function setup(t) {
  const calls=[]
  const chat=new Chat(':memory:',()=>assert.fail('never send auto to CLI'),async(p,signal,r)=>{
    if(!r) return {ready:true,identity:'weights-'+p.id}
    calls.push({profile:p.id,history:r.history,prompt:r.prompt})
    r.started()
    r.delta('Ответ')
    return {answer:'Ответ'}
  })
  t.after(()=>chat.db.close())
  for(const {id} of local) {
    chat.toggle(id,true)
    await chat.refresh(id)
  }
  function message(text,target,project='first',context='') {
    return {project,profile:'auto',text,target,context,identity:'weights-'+target,
      operation:randomUUID(),revision:chat.project(project).revision}
  }
  return {chat,calls,message}
}

test('auto preserves per-model sessions and sends only deliberately attached cross-model text',async t=>{
  const {chat,calls,message}=await setup(t)
  await chat.send(message('Только Fast',fast),noop)
  await chat.send(message('Исправь',coding,'first','def square(x): return x'),noop)
  assert.deepEqual(calls[1].history,[])
  assert.match(calls[1].prompt,/def square/)
  assert.doesNotMatch(calls[1].prompt,/Только Fast/)
  await chat.send(message('Продолжи',coding),noop)
  assert.equal(calls[2].history[0].content,'Исправь')
  await chat.send(message('Погода?',fast),noop)
  assert.deepEqual(calls[3].history.map(m=>m.content),['Только Fast','Ответ'])
  assert.deepEqual(chat.state().turns.map(t=>t.profile),[fast,coding,coding,fast])
  assert.equal(chat.state().profiles.some(p=>p.id==='auto'),false)
})

test('follow-up stays with the last bound session, never crosses a project or reset',async t=>{
  const {chat,message}=await setup(t)
  await chat.send(message('Python',coding),noop)
  const second=chat.addProject('Другой')
  assert.equal(chat.autoTarget(second,'Продолжи',''),fast)
  assert.equal(chat.autoTarget('first','Продолжи',''),coding)
  chat.reset({project:'first',profile:coding,identity:'weights-'+coding})
  assert.equal(chat.autoTarget('first','Продолжи',''),fast)
})

test('stale preview, tampered target and changed weights are rejected before creating a turn',async t=>{
  const {chat,calls,message}=await setup(t)
  for(const target of ['codex',fast,undefined]) {
    await assert.rejects(chat.send(message('Python',target),noop),/Выбор модели/)
  }
  const input=message('Напиши код',coding)
  await assert.rejects(chat.send({...input,identity:'stale'},noop),/вход/)
  chat.toggle(coding,false)
  await assert.rejects(chat.send(input,noop),/Выбор модели/)
  chat.toggle(fast,false)
  await assert.rejects(chat.send(input,noop),/Включите/)
  assert.equal(calls.length,0)
  assert.equal(chat.state().turns.length,0)
})

test('manual choice wins and failed auto requests never retry on another model',async t=>{
  const {chat,calls,message}=await setup(t)
  await chat.send({...message('Python',fast),profile:fast},noop)
  assert.equal(calls[0].profile,fast)
  const attempts=[]
  chat.ollama=async(p,signal,r)=>{
    attempts.push(p.id)
    r.started()
    throw Error('offline')
  }
  await assert.rejects(chat.send(message('Python',coding),noop),/offline/)
  assert.deepEqual(attempts,[coding])
  assert.equal(chat.state().turns.at(-1).state,'failed')
})
