import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chat, promptFor } from '../src/chat.mjs'
import { runCLI, claudeStatus, codexStatus } from '../src/cli.mjs'
import { environment, profileDir } from '../src/process.mjs'
import { makeServer } from '../src/server.mjs'

const noop=()=>{}
function fake(calls) {
  return async(p,signal,r)=>{
    if(!r) return {ready:true,identity:'id-'+p.id}
    calls.push({profile:p.id,session:r.session,prompt:r.prompt})
    r.started()
    r.delta('часть')
    return {answer:'полный ответ',session:r.session||randomUUID()}
  }
}
function message(chat,profile='codex',text='привет',context='',project='first') {
  return {project,profile,text,context,revision:chat.project(project).revision,identity:'id-'+profile,operation:randomUUID()}
}

test('A → B → A, persisted per account and project, explicit transfer only',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pult-db-test-'))
  const file=join(dir,'history.sqlite')
  const calls=[]
  let chat=new Chat(file,fake(calls))
  t.after(()=>{chat.db.close();rmSync(dir,{recursive:true})})
  const second=chat.addProfile('codex','Рабочий')
  await chat.refresh('codex')
  await chat.refresh('claude')
  await chat.refresh(second)
  const events=[]
  const first=message(chat,'codex','Секрет A')
  await chat.send(first,e=>events.push(e.type))
  assert.deepEqual(events,['started','delta','done'])
  const binding=chat.binding('first','codex','id-codex')
  await assert.rejects(chat.send(first,noop),/изменился/)
  await chat.send(message(chat,'claude','Вопрос B','Публичная часть'),noop)
  assert.equal(calls[1].session,undefined)
  assert.doesNotMatch(calls[1].prompt,/Секрет A/)
  assert.match(calls[1].prompt,/Публичная часть/)
  await chat.send(message(chat,second),noop)
  assert.equal(calls[2].session,undefined)
  const other=chat.addProject('Второй проект')
  await chat.send(message(chat,'codex','Задача','',''+other),noop)
  assert.equal(calls[3].session,undefined)
  chat.note('first','Общая заметка',3)
  chat.db.close()
  chat=new Chat(file,fake(calls))
  await chat.refresh('codex')
  assert.equal(chat.state().project.note,'Общая заметка')
  assert.equal(chat.state().profiles[0].seen,1)
  await chat.send(message(chat,'codex','Вернулись','Решение B'),noop)
  assert.equal(calls[4].session,binding.session)
  assert.equal(calls[4].prompt,promptFor('Вернулись','Решение B'))
  assert.equal(chat.state().turns.length,4)
  assert.equal(chat.state(other).turns.length,1)
  chat.reset({project:'first',profile:'codex',identity:'id-codex'})
  assert.equal(chat.state().profiles[0].seen,0)
  assert.equal(chat.state().turns.length,4)
})

test('pool and identity guards stop requests before a turn is created',async t=>{
  const calls=[],chat=new Chat(':memory:',fake(calls))
  t.after(()=>chat.db.close())
  await chat.refresh('codex')
  await assert.rejects(chat.send({...message(chat),identity:'other'},noop),/вход/)
  chat.toggle('codex',false)
  await assert.rejects(chat.send(message(chat),noop),/выключен/)
  assert.equal(calls.length,0)
  assert.equal(chat.state().turns.length,0)
})

test('active turn blocks a second send, cancel keeps partial text and detaches the session',async t=>{
  const chat=new Chat(':memory:',fake([]))
  t.after(()=>chat.db.close())
  await chat.refresh('codex')
  await chat.send(message(chat),noop)
  chat.cli=async(p,signal,r)=>{
    r.started()
    r.delta('фрагмент')
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
  }
  const b=message(chat)
  const first=chat.send(b,noop)
  assert.throws(()=>chat.toggle('codex',false),/ответа/)
  await assert.rejects(chat.send(message(chat),noop),/ответа/)
  chat.stop(b.operation)
  await assert.rejects(first,{name:'AbortError'})
  const result=chat.state()
  assert.equal(result.turns[1].state,'stopped')
  assert.equal(result.turns[1].answer,'фрагмент')
  assert.equal(result.profiles[0].seen,0)
  assert.equal(result.busy,null)
})

test('subscription and limit checks reject API keys, unknown limits, zero balance and workspace drift',()=>{
  const auth={account:{type:'chatgpt',email:'a@example.org',planType:'plus'}}
  const limits={ordinaryUsageAllowed:true,accountId:'one',rateLimits:{primary:{usedPercent:20}}}
  const a=codexStatus(auth,limits)
  assert.equal(a.ready,true)
  assert.equal(a.windows[0].left,80)
  assert.notEqual(a.identity,codexStatus(auth,{...limits,accountId:'two'}).identity)
  for(const flag of [false,null,undefined]) assert.equal(codexStatus(auth,{...limits,ordinaryUsageAllowed:flag}).ready,false)
  assert.equal(codexStatus(auth,{...limits,rateLimits:{secondary:{usedPercent:100}}}).ready,false)
  assert.equal(codexStatus({account:{type:'apiKey'}},limits).ready,false)
  assert.equal(claudeStatus({loggedIn:true,authMethod:'api_key',subscriptionType:'pro'}).ready,false)
  const e=environment({provider:'claude',id:randomUUID()})
  for(const name of ['ANTHROPIC_API_KEY','OPENAI_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_USE_BEDROCK']) assert.equal(e[name],undefined)
  assert.notEqual(e.CLAUDE_CONFIG_DIR,profileDir({provider:'claude',builtin:1}))
})

test('Claude checks identity before sending, receives text over stdin, streams and resumes by UUID',async()=>{
  const p={provider:'claude',builtin:1}
  const user={loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'one@example.org',subscriptionType:'pro',orgId:'1'}
  const identity=claudeStatus(user).identity
  const session=randomUUID(),signal=new AbortController().signal
  let input,args,stream=''
  const messages=[
    {type:'system',subtype:'init',session_id:session},
    {type:'stream_event',event:{delta:{type:'text_delta',text:'часть'}}},
    {type:'result',session_id:session,subtype:'success',result:'часть ответа'}
  ]
  function launch(p,signal,a) {
    if(a.includes('status')) return {json:async()=>user,close:noop}
    args=a
    return {end:x=>{input=JSON.parse(x)},next:async()=>messages.shift(),close:noop}
  }
  const r={identity,session,prompt:'Код проекта',started:noop,delta:x=>stream+=x}
  await assert.rejects(runCLI(p,signal,{...r,identity:'wrong'},launch),/изменились/)
  assert.equal(args,undefined)
  const res=await runCLI(p,signal,r,launch)
  assert.equal(args[args.indexOf('--resume')+1],session)
  assert.equal(args[args.indexOf('--tools')+1],'')
  assert.ok(args.includes('--restricted'))
  assert.equal(input.message.content,r.prompt)
  assert.equal(stream,'часть')
  assert.deepEqual(res,{session,answer:'часть ответа'})
})

test('HTTP rejects other origins, wrong content types and unexpected Host',async t=>{
  const chat=new Chat(':memory:',fake([]))
  const srv=makeServer(()=>chat)
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve))
  t.after(()=>{srv.close();chat.db.close()})
  const origin='http://127.0.0.1:'+srv.address().port
  const post=extra=>fetch(origin+'/state',{method:'POST',headers:{origin,'Content-Type':'application/json','x-pult':'1',...extra},body:'{}'})
  assert.equal((await post({origin:'https://other.invalid'})).status,403)
  assert.equal((await post({'Content-Type':'text/plain'})).status,403)
  assert.equal((await post({'x-pult':''})).status,403)
  assert.equal((await post({})).status,200)
  assert.equal((await fetch(origin.replace('127.0.0.1','localhost')+'/')).status,403)
})
