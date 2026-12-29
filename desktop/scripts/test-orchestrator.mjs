// Optional Windows regression test. Run after the local build with Node 22.13+.
// Exercise the packaged Tauri IPC path on a disposable WebView and offline CLI.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, toNamespacedPath } from 'node:path'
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
for (const name of ['finish','night-test','orchestrator-test']) writeFileSync(join(work, name), '')
copyFileSync(join(rust,'target/debug/examples/agent_fixture.exe'), join(home,'codex.exe'))
writeFileSync(join(data, 'desktop.sound'), '"off"')

const db = new DatabaseSync(join(data, 'desktop.sqlite'))
const migrations = join(rust,'migrations')
for (const name of readdirSync(migrations).filter(x=>x.endsWith('.sql')).sort()) {
  db.exec(readFileSync(join(migrations, name), 'utf8'))
}
const ids = [1,2,3].map(i=>'00000000-0000-0000-0000-00000000000'+i)
const add = db.prepare("INSERT INTO profiles(id,name,provider,enabled) VALUES(?,?,'codex',1)")
for (const id of ids) add.run(id,'Offline '+id.slice(-1))
// repository::identity uses the canonical Windows path and the FILETIME creation stamp.
const stamp = statSync(folder, {bigint:true}).birthtimeNs/100n + 116444736000000000n
const fingerprint = createHash('sha256').update(JSON.stringify(toNamespacedPath(folder))+':'+stamp).digest('hex')
db.prepare("INSERT INTO project_files VALUES('first',?,?)").run(folder, fingerprint)

const env = {
  SystemRoot:process.env.SystemRoot, WINDIR:process.env.WINDIR,
  PATH:home, HOME:home, USERPROFILE:home, APPDATA:home, LOCALAPPDATA:home, TEMP:home, TMP:home,
  PULT_DESKTOP_DATA_DIR:data, PULT_DATA_DIR:join(home,'legacy'), CODEX_HOME:join(home,'.codex'),
  WEBVIEW2_USER_DATA_FOLDER:web,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0 --disable-background-networking --host-resolver-rules="MAP * ~NOTFOUND"',
}
const app = spawn(join(rust, 'target/release/pult-desktop.exe'), [], {cwd:home, env, windowsHide:true, stdio:'ignore'})
async function waitFor(probe) {
  for (let i=0; i<150; i++) {
    if (app.exitCode!==null) throw Error('Pult exited with 0x'+(app.exitCode>>>0).toString(16))
    const result = await probe()
    if (result) return result
    await sleep(120)
  }
  throw Error('Timed out waiting for the isolated Pult window')
}

// This function runs only in the newly created test WebView.
async function send(ids) {
  const {invoke,transformCallback} = window.__TAURI_INTERNALS__
  const roster = []
  for (const profile of ['codex',...ids]) {
    const status = await invoke('inspect_profile', {profile})
    if (!status.ready || status.version!=='0.1.0') throw Error('Expected the offline CLI fixture')
    roster.push({profile,version:status.version,identity:status.identity})
  }
  const results = []
  for (const text of ['hello','orchestrator-fixture','solo-fixture','shared-fixture']) {
    const {revision} = await invoke('workspace')
    const request = {chat:'first',project:'first',text,generation:{model:'test',effort:null},
      fresh:false,context:'',revision,operation:crypto.randomUUID(),...roster[0]}
    const channel = ()=>'__CHANNEL__:'+transformCallback(()=>{})
    if (text==='solo-fixture') {
      await invoke('send_message',{request,stream:channel()})
      continue
    }
    const mode = text==='shared-fixture' ? 'shared' : 'sources'
    const result = await invoke('orchestrate',{request,members:roster.slice(1),mode,stream:channel(),updates:channel()})
    results.push(result)
    if (result?.token) {
      // Only this disposable project is used to verify manual application.
      if (!await invoke('apply_team',{token:result.token,operation:crypto.randomUUID(),stream:channel()})) throw Error('Apply failed')
    }
  }
  return results
}

let socket
try {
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
    await waitFor(()=>reply)
    if (reply.result?.exceptionDetails) throw Error(reply.result.exceptionDetails.exception?.description ?? 'WebView exception')
    return reply.result.result.value
  }
  await waitFor(()=>evaluate('!!window.__TAURI_INTERNALS__?.invoke'))
  const [direct, team, shared] = await evaluate('('+send.toString()+')('+JSON.stringify(ids)+')')
  assert.equal(direct,null)
  assert.deepEqual(team.previous[0].tasks.map(t=>t.slot), [3,1,2])
  assert.deepEqual(team.tasks.map(t=>t.slot), [1])
  assert.equal(team.edits.length,1)
  assert.match(team.edits[0].diff,/\+revised/)
  assert.equal(readFileSync(join(folder,'new.py'),'utf8'),'revised')
  assert.equal(readFileSync(join(folder,'leader.txt'),'utf8'),'leader')
  assert.equal(readFileSync(join(folder,'worker.txt'),'utf8'),'shared')
  assert.deepEqual(shared.written,['worker.txt'])
  assert.equal(shared.token,null)
  assert.equal(readFileSync(join(folder,'solo.txt'),'utf8'),'ordinary turn')
  assert.equal(team.approved, true)
  assert.equal(team.previous[0].reports.length, 3)
  assert.equal(db.prepare("SELECT count(*) AS n FROM turns WHERE state='done'").get().n, 4)
  const starts = readFileSync(join(work,'starts.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.equal(starts.length,4)
  assert.equal(new Set(starts.map(([id])=>id)).size,1)
  for (const [,text] of starts.slice(0,2)) {
    assert.match(text,/Leader: 5h 92%/)
    assert.match(text,/7d 45%/)
    for (const slot of [1,2,3]) assert.ok(text.includes('Worker '+slot+': 5h '+(100-slot)+'%'))
  }
  for (const [index,id] of ids.entries()) {
    const [,text] = JSON.parse(readFileSync(join(work,'worker-'+id+'.jsonl'),'utf8').split('\n')[0])
    assert.ok(text.includes(JSON.stringify(['ui','api','docs'][index])))
    assert.ok(!text.includes('Leader: 5h'))
  }
  console.log('Verified three parallel workers, revision of untracked code, single patch application, shared writes and a normal writable turn on the same thread')
} finally {
  socket?.close()
  if (app.exitCode===null) app.kill()
  db.close()
}
