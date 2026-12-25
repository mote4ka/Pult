import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Chat, promptFor } from '../src/chat.mjs'
import { runOllama } from '../src/ollama.mjs'

const fast='ollama-fast', coding='ollama-coding'
const model='qwen2.5:1.5b', coder='qwen2.5-coder:7b'
const noop=()=>{}
const frame=(model,content,done=false)=>JSON.stringify({model,message:{role:'assistant',content},done})+'\n'

async function fixture(t) {
  const mock={
    models:[{name:model,digest:'a'.repeat(64)},{name:coder,digest:'b'.repeat(64)}],
    info:{details:{format:'gguf'},model_info:{'general.architecture':'qwen2'}},
    stream(res,b) {
      const buf=Buffer.from(frame(b.model,'При')+frame(b.model,'вет')+frame(b.model,'!',true).trim())
      const split=buf.indexOf('При')+1
      res.write(buf.subarray(0,split))
      setImmediate(()=>res.end(buf.subarray(split)))
    },
    paths:[],calls:[]
  }
  const server=http.createServer(async(req,res)=>{
    mock.paths.push(req.url)
    let raw=''
    for await(const chunk of req) raw+=chunk
    if(req.url==='/api/tags') return res.end(JSON.stringify({models:mock.models}))
    if(req.url==='/api/show') return res.end(JSON.stringify(mock.info))
    if(req.url!=='/api/chat') return res.writeHead(400).end()
    const body=JSON.parse(raw)
    mock.calls.push(body)
    mock.stream(res,body)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const port=server.address().port
  const dir=mkdtempSync(join(tmpdir(),'pult-ollama-'))
  const open=()=>new Chat(join(dir,'chat.sqlite'),()=>assert.fail('unexpected CLI'),
    (p,s,r)=>runOllama(p,s,r,port))
  let chat=open()
  const profile=id=>chat.state().profiles.find(p=>p.id===id)
  const send=(id,text,context='',project='first',emit=noop)=>chat.send({
    profile:id,project,text,context,operation:randomUUID(),
    revision:chat.project(project).revision,identity:profile(id).identity
  },emit)
  t.after(()=>{
    chat.db.close()
    server.close()
    server.closeAllConnections()
    rmSync(dir,{recursive:true})
  })
  return {chat,mock,profile,send,server,reopen(){chat.db.close();chat=open();return chat}}
}

test('local models are opt-in, can be missing or offline and never use CLI login',async t=>{
  const {chat,mock,profile,server}=await fixture(t)
  assert.equal(profile(fast).enabled,0)
  assert.equal(profile(fast).loginCommand,undefined)
  await chat.refresh(fast)
  assert.deepEqual(mock.paths,[])
  assert.throws(()=>chat.addProfile('ollama','remote'),/Неизвестный/)
  chat.toggle(fast,true)
  mock.models=[]
  await chat.refresh(fast)
  assert.match(profile(fast).reason,/ollama pull qwen2.5:1.5b/)
  server.close()
  await chat.refresh(fast)
  assert.match(profile(fast).reason,/Запустите Ollama/)
})

test('stream UTF-8, persist sessions, isolate projects and profiles, omit old attachments and reset',async t=>{
  const f=await fixture(t)
  const {mock,profile,send}=f
  for(const id of [fast,coding]) {
    f.chat.toggle(id,true)
    await f.chat.refresh(id)
  }
  const events=[]
  await send(fast,'Вопрос','Только один раз','first',e=>events.push(e))
  assert.deepEqual(events.map(e=>e.type),['started','delta','delta','delta','done'])
  assert.equal(events.at(-1).answer,'Привет!')
  assert.deepEqual(mock.calls[0],{model,stream:true,options:{num_predict:768},
    messages:[{role:'user',content:promptFor('Вопрос','Только один раз')}]})
  await send(coding,'Другой профиль')
  assert.equal(mock.calls[1].model,coder)
  assert.equal(mock.calls[1].messages.length,1)
  await send(fast,'Другой проект','',f.chat.addProject('Тест'))
  assert.equal(mock.calls[2].messages.length,1)
  const chat=f.reopen()
  await chat.refresh(fast)
  assert.equal(profile(fast).seen,1)
  await send(fast,'Дальше')
  assert.deepEqual(mock.calls[3].messages,[
    {role:'user',content:'Вопрос'},{role:'assistant',content:'Привет!'},{role:'user',content:'Дальше'}
  ])
  chat.reset({project:'first',profile:fast,identity:profile(fast).identity})
  await send(fast,'Сначала')
  assert.equal(mock.calls[4].messages.length,1)
  await send(fast,'А'.repeat(12000))
  await send(fast,'Длинная пара исключена')
  assert.equal(mock.calls[6].messages.length,1)
})

test('model replacement and remote aliases block sending before history is written',async t=>{
  const {chat,mock,send,profile}=await fixture(t)
  chat.toggle(fast,true)
  await chat.refresh(fast)
  mock.models[0].digest='c'.repeat(64)
  await assert.rejects(send(fast,'Приватно'),/изменилась/)
  await chat.refresh(fast)
  mock.info.remote_host='https://example.invalid'
  await assert.rejects(send(fast,'Приватно'),/локальные веса/)
  assert.equal(profile(fast).ready,false)
  assert.equal(chat.state().turns.length,0)
  assert.equal(mock.calls.length,0)
})

test('refuse redirects, malformed frames, empty answers and incomplete streams',async t=>{
  const {chat,mock,send}=await fixture(t)
  chat.toggle(fast,true)
  await chat.refresh(fast)
  for(const [stream,pattern] of [
    [res=>res.writeHead(307,{Location:'/other'}).end(),/307/],
    [res=>res.end('bad json'),/Некорректный/],
    [res=>res.end(frame(model,'',true)),/пустой/],
    [res=>res.end(frame(coder,'?',true)),/Некорректный/],
    [res=>res.end(frame(model,'Часть')),/прервался/]
  ]) {
    mock.stream=stream
    await assert.rejects(send(fast,'Тест'),pattern)
    assert.equal(chat.state().turns.at(-1).state,'failed')
  }
  assert.equal(chat.state().turns.at(-1).answer,'Часть')
  assert.equal(mock.paths.includes('/other'),false)
})

test('stop closes Ollama stream, retains partial answer and detaches history',async t=>{
  const {chat,mock,send,profile}=await fixture(t)
  chat.toggle(fast,true)
  await chat.refresh(fast)
  await send(fast,'Начало')
  const closed=new Promise(resolve=>{
    mock.stream=res=>{
      res.on('close',resolve)
      res.write(frame(model,'Часть'))
    }
  })
  await assert.rejects(send(fast,'Стоп','','first',e=>{
    if(e.type==='delta') chat.stop(chat.active.id)
  }),{name:'AbortError'})
  await closed
  const turn=chat.state().turns.at(-1)
  assert.equal(turn.state,'stopped')
  assert.equal(turn.answer,'Часть')
  assert.equal(profile(fast).seen,0)
})
