// Optional Windows regression test. Run after the local build with Node 22.13+.
// Exercise the packaged Tauri IPC path on a disposable WebView and offline CLI.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, toNamespacedPath } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

assert.equal(process.platform, 'win32')
const desktop = fileURLToPath(new URL('../', import.meta.url))
const rust = join(desktop, 'src-tauri')
const home = mkdtempSync(join(desktop, 'artifacts', 'orch-e2e-'))
const data = join(home, 'data')
const web = join(home, 'test-webview')
const work = join(data, 'chat-workdir')
const folder = join(home, 'project')
mkdirSync(work, {recursive:true})
mkdirSync(folder)
writeFileSync(join(folder,'new.py'),'seed')
writeFileSync(join(folder,'package.json'),JSON.stringify({name:'review',private:true,scripts:{test:'node --test check.cjs'}}))
writeFileSync(join(folder,'check.cjs'),`require('node:test')('review',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('new.py','utf8'),'revised'))`)
assert.equal(spawnSync(process.execPath,['--test','check.cjs'],{cwd:folder,windowsHide:true}).status,1)
for (const name of ['finish','night-test','orchestrator-test']) writeFileSync(join(work, name), '')
copyFileSync(join(rust,'target/debug/examples/agent_fixture.exe'), join(home,'codex.exe'))
copyFileSync(join(home,'codex.exe'),join(home,'pult-probe.exe'))
writeFileSync(join(data, 'desktop.sound'), '"off"')

const db = new DatabaseSync(join(data, 'desktop.sqlite'))
const migrations = join(rust,'migrations')
for (const name of readdirSync(migrations).filter(x=>x.endsWith('.sql')).sort()) {
  db.exec(readFileSync(join(migrations, name), 'utf8'))
}
const ids = [1,2,3].map(i=>'00000000-0000-0000-0000-00000000000'+i)
const add = db.prepare("INSERT INTO profiles(id,name,provider,enabled) VALUES(?,?,'codex',1)")
for (const id of ids) add.run(id,'Offline '+id.slice(-1))
const expired = '00000000-0000-0000-0000-000000000004'
add.run(expired,'Offline expired')
// repository::identity uses the canonical Windows path and the FILETIME creation stamp.
const stamp = statSync(folder, {bigint:true}).birthtimeNs/100n + 116444736000000000n
const fingerprint = createHash('sha256').update(JSON.stringify(toNamespacedPath(folder))+':'+stamp).digest('hex')
db.prepare("INSERT INTO project_files VALUES('first',?,?)").run(folder, fingerprint)

const env = {
  SystemRoot:process.env.SystemRoot, WINDIR:process.env.WINDIR,
  ComSpec:process.env.ComSpec, PATHEXT:process.env.PATHEXT,
  PATH:[home,dirname(process.execPath),join(process.env.SystemRoot,'System32')].join(';'), HOME:home, USERPROFILE:home, APPDATA:home, LOCALAPPDATA:home, TEMP:home, TMP:home,
  PULT_DESKTOP_DATA_DIR:data, PULT_DATA_DIR:join(home,'legacy'), CODEX_HOME:join(home,'.codex'),
  WEBVIEW2_USER_DATA_FOLDER:web,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0 --disable-background-networking --host-resolver-rules="MAP * ~NOTFOUND"',
}
const launch = () => spawn(join(rust, 'target/release/pult-desktop.exe'), [], {cwd:home, env, windowsHide:true, stdio:'ignore'})
let app=launch()
async function waitFor(probe, stage='the isolated Pult window') {
  for (let i=0; i<450; i++) {
    if (app.exitCode!==null) throw Error('Pult exited with 0x'+(app.exitCode>>>0).toString(16))
    const result = await probe()
    if (result) return result
    await sleep(120)
  }
  throw Error('Timed out waiting for '+stage)
}

// This function runs only in the newly created test WebView.
async function send(ids,resume,expired) {
  const {invoke,transformCallback} = window.__TAURI_INTERNALS__
  const roster = []
  for (const profile of ['codex',...ids]) {
    const status = await invoke('inspect_profile', {profile})
    if (!status.ready || status.version!=='0.1.0') throw Error('Expected the offline CLI fixture')
    roster.push({profile,version:status.version,identity:status.identity})
  }
  const results = []
  const approvals = []
  const observations = []
  let removal
  if(!resume){
    const reason=await invoke('inspect_profile',{profile:expired}).then(()=>null,e=>String(e))
    if(reason!=='Codex could not check the account. Refresh and try again.') throw Error('Expected account/read failure, got '+reason)
  }
  if(resume){
    const proposal=await invoke('pending_team',{chat:'first'})
    const {token,checks}=proposal.saved.result
    if(!checks[0].ok || checks[0].check!=='npm:test' || proposal.status.stale) throw Error('Review missing on restart')
    const paths=['new.py']
    const apply=()=>invoke('apply_team',{token,paths,operation:crypto.randomUUID(),stream:'__CHANNEL__:'+transformCallback(()=>{})})
    if(await apply().then(()=>true,()=>false)) throw Error('Subset applied without recheck')
    const operation=crypto.randomUUID()
    const stream='__CHANNEL__:'+transformCallback(async message=>{
      const event=message.message?.event
      if(event?.kind==='permission' && event.value){
        const {id,proposal,detail}=event.value
        const safe=proposal && detail.startsWith('npm test') && detail.endsWith('new.py') && !detail.includes('optional.md')
        await invoke('answer_permission',{operation,id,decision:safe?'once':'deny'})
      }
    })
    const fresh=await invoke('check_team',{token,selection:{paths,cwd:'.',check:'npm:test'},operation,stream})
    if(!fresh[0].ok || fresh[0].proof===checks[0].proof || !await apply()) throw Error('Selective review or apply failed')
    if(await invoke('pending_team',{chat:'first'})) throw Error('Applied proposal was offered again')
  }
  for (const text of resume ? ['solo-fixture','shared-fixture'] : ['ordinary-first','hello','orchestrator-fixture']) {
    const {revision} = await invoke('workspace')
    const request = {chat:'first',project:'first',text,generation:{model:'test',effort:null},
      fresh:false,context:'',revision,operation:crypto.randomUUID(),...roster[0]}
    const channel = ()=>'__CHANNEL__:'+transformCallback(async message=>{
      const event = message.message?.event ?? message.message
      if (event?.kind==='checks' || event?.kind==='dispatchError') observations.push({text,kind:event.kind,value:event.value})
      if (event?.kind !== 'permission' || !event.value) return
      const {id,right,detail,proposal} = event.value
      if(proposal && right==='build' && detail.startsWith('npm test') && detail.includes('new.py')){
        // The team is still waiting for a real IPC permission reply.
        if (!removal) {
          const remove=id=>invoke('apply_change',{revision,change:{type:'deleteProfile',id}})
          const denied=await remove(ids[0]).then(()=>false,e=>String(e).includes("this profile's checks"))
          if (!denied) removal='Active worker was not protected'
          else removal=await remove(expired).then(s=>s.profiles.some(p=>p.id===expired)?'Profile still present':'ok',e=>String(e))
        }
        approvals.push('check')
        await invoke('answer_permission',{operation:request.operation,id,decision:'once'})
        return
      }
      const probe = right==='terminal' && detail.includes('pult-probe') && detail.includes('--version')
      if (probe) approvals.push(message.message.slot ?? 0)
      await invoke('answer_permission',{operation:request.operation,id,decision:probe ? 'once' : 'deny'})
    })
    if (text==='solo-fixture' || text==='ordinary-first') {
      await invoke('send_message',{request,stream:channel()})
      continue
    }
    const mode = text==='shared-fixture' ? null : 'sources'
    // Different limits per profile, excluding inactive accounts. Round one
    // starts in slot order 3, 1, 2. A later turn switches back to shared files.
    const agentLimits = text==='orchestrator-fixture' ? {codex:2,[ids[0]]:1,[ids[2]]:8}
      : text==='shared-fixture' ? {[ids[1]]:3} : {}
    const result = await invoke('orchestrate',{request,members:roster.slice(1),mode,agentLimits,stream:channel(),updates:channel()})
      .catch(error=>{throw Error(JSON.stringify({error,observations}).slice(-2800))})
    if(text==='orchestrator-fixture' && removal!=='ok') throw Error('Concurrent profile removal: '+removal)
    results.push(result)
  }
  return [...results, approvals]
}

let socket
async function connect(web,resume) {
  const portFile = join(web, 'EBWebView','DevToolsActivePort')
  const port = await waitFor(()=>existsSync(portFile) && Number(readFileSync(portFile,'utf8').split('\n')[0]))
  const target = await waitFor(async()=>{
    const pages = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()
    return pages.find(t=>t.type==='page' && new URL(t.url).hostname==='tauri.localhost')
  })
  const endpoint = new URL(target.webSocketDebuggerUrl)
  assert.equal(endpoint.host, '127.0.0.1:'+port)
  socket = new WebSocket(endpoint)
  await waitFor(()=>socket.readyState===WebSocket.OPEN)
  let id = 0
  async function evaluate(expression) {
    let reply
    socket.onmessage = ({data})=>{
      const msg = JSON.parse(data)
      if (msg.id===id) reply=msg
    }
    socket.send(JSON.stringify({id:++id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}))
    await waitFor(()=>reply, 'WebView request '+id+(resume ? ' after restarting Pult' : ' on the first launch'))
    if (reply.result?.exceptionDetails) throw Error(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.exception?.value ?? 'WebView exception')
    return reply.result.result.value
  }
  await waitFor(()=>evaluate('!!window.__TAURI_INTERNALS__?.invoke'))
  if(resume){
    // A user edit during downtime must be reported without overwriting it.
    const conflict=await evaluate("window.__TAURI_INTERNALS__.invoke('pending_team',{chat:'first'}).then(p=>p.status)")
    assert.equal(conflict.stale,true)
    assert.deepEqual(conflict.changed,['new.py'])
    assert.equal(readFileSync(join(folder,'new.py'),'utf8'),'local edit')
    writeFileSync(join(folder,'new.py'),'seed')
  }
  return await evaluate('('+send.toString()+')('+JSON.stringify(ids)+','+resume+','+JSON.stringify(expired)+')')
}
try {
  const [direct,team,checks]=await connect(web,false)
  assert.deepEqual(checks,['check','check'])
  assert.equal(readFileSync(join(folder,'new.py'),'utf8'),'seed')
  assert.equal(team.checks[0].ok,true)
  const steps=JSON.parse(db.prepare('SELECT steps FROM turn_details WHERE turn=3').get().steps)
  assert.equal(steps.find(s=>s.id==='project:208')?.status,'failed')
  assert.equal(steps.find(s=>s.id==='project:209')?.status,'done')
  socket.close()
  app.kill()
  await new Promise(resolve=>app.once('exit',resolve))
  writeFileSync(join(folder,'new.py'),'local edit')
  env.WEBVIEW2_USER_DATA_FOLDER=join(home,'restart')
  app=launch()
  const [shared,approvals]=await connect(env.WEBVIEW2_USER_DATA_FOLDER,true)
  assert.equal(existsSync(join(folder,'optional.md')),false)
  assert.deepEqual(approvals,[0,2])
  assert.equal(direct,null)
  assert.deepEqual(team.previous[0].tasks.map(t=>t.slot), [3,1,2])
  assert.deepEqual(team.tasks.map(t=>t.slot), [1])
  assert.equal(team.edits.length,2)
  assert.match(team.edits.find(e=>e.path==='new.py').diff,/\+revised/)
  assert.equal(readFileSync(join(folder,'new.py'),'utf8'),'revised')
  assert.equal(readFileSync(join(folder,'leader.txt'),'utf8'),'leader')
  assert.equal(readFileSync(join(folder,'worker.txt'),'utf8'),'shared')
  assert.equal(shared.report, '')
  assert.equal(shared.approved, true)
  assert.deepEqual(shared.conflicts, [])
  assert.deepEqual(shared.tasks.map(t=>t.slot), [2])
  assert.deepEqual(shared.written,['worker.txt'])
  assert.equal(shared.token,null)
  assert.equal(readFileSync(join(folder,'solo.txt'),'utf8'),'ordinary turn')
  assert.equal(team.approved, true)
  assert.equal(team.previous[0].reports.length, 3)
  assert.equal(db.prepare("SELECT count(*) AS n FROM turns WHERE state='done'").get().n, 5)
  const starts = readFileSync(join(work,'starts.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.equal(starts.length,5)
  assert.equal(new Set(starts.map(([id])=>id)).size,1)
  assert.match(starts[0][1],/^ordinary-first/)
  assert.ok(!starts[0][1].includes('Worker 1:'))
  for (const [,text] of starts.slice(1,3)) {
    assert.match(text,/Leader: 5h 92%/)
    assert.match(text,/7d 45%/)
    for (const slot of [1,2,3]) assert.ok(text.includes('Worker '+slot+': 5h '+(100-slot)+'%'))
  }
  for (const [index,id] of ids.entries()) {
    const [,text] = JSON.parse(readFileSync(join(work,'worker-'+id+'.jsonl'),'utf8').split('\n')[0])
    assert.ok(text.includes(JSON.stringify(['ui','api','docs'][index])))
    assert.ok(!text.includes('Leader: 5h'))
  }
  console.log('Verified account/read failure, removal during a different account’s live request, active worker protection, per-profile subagent limits across mode switches, failed check, worker fix, passing check before apply, restart, external edit conflict, subset recheck, selective apply, three parallel workers, revision of untracked code, single patch application, shared writes, leader and worker command approvals and a normal writable turn on the same thread')
} finally {
  socket?.close()
  if (app.exitCode===null) app.kill()
  db.close()
}
