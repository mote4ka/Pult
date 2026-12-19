import http from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { Chat, describe } from './chat.mjs'
import { check, dataRoot, Problem } from './process.mjs'

const assets=new Map([['/','index.html','text/html'],['/app.js','app.js','text/javascript'],
  ['/router.js','router.js','text/javascript'],
  ['/app.css','app.css','text/css']].map(([path,name,type])=>[path,{type,body:readFileSync(new URL('../public/'+name,import.meta.url))}]))

async function body(req) {
  let chunks=[],size=0
  for await (const chunk of req) {
    size+=chunk.length
    check(size<300000,'Слишком большой запрос.')
    chunks.push(chunk)
  }
  try {
    const obj=JSON.parse(Buffer.concat(chunks).toString())
    if (obj && typeof obj==='object' && !Array.isArray(obj)) return obj
  } catch {}
  throw new Problem('Неизвестный формат запроса.')
}

export function makeServer(getChat, shutdown) {
  const server=http.createServer(async(req,res)=>{
    const host='127.0.0.1:'+server.address().port
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (req.headers.host!==host) {res.writeHead(403).end();return}
    const asset=assets.get(req.url)
    if (req.method==='GET' && asset) {
      res.writeHead(200,{'Content-Type':asset.type+'; charset=utf-8','X-Pult-Local':'1'}).end(asset.body)
      return
    }
    if (req.method!=='POST' || req.headers.origin!=='http://'+host || req.headers['x-pult']!=='1' ||
        req.headers['content-type']!=='application/json') {
      res.writeHead(403).end();return
    }
    const emit=event=>{ if (!res.destroyed) res.write(JSON.stringify(event)+'\n') }
    const json=data=>res.end(JSON.stringify(data))
    res.setHeader('Content-Type','application/json; charset=utf-8')
    try {
      const chat=getChat(), b=await body(req)
      switch(req.url) {
        case '/state': return json(chat.state(b.project))
        case '/check': await chat.refresh(b.profile);break
        case '/profile': return json({id:chat.addProfile(b.provider,b.name)})
        case '/project': return json({id:chat.addProject(b.name)})
        case '/pool': chat.toggle(b.profile,b.enabled);break
        case '/note': chat.note(b.project,b.text,b.revision);break
        case '/reset': chat.reset(b);break
        case '/stop': chat.stop(b.operation);break
        case '/quit':
          check(shutdown,'Не удалось завершить работу.')
          chat.idle()
          res.once('finish',shutdown)
          break
        case '/send': {
          res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'})
          res.flushHeaders()
          res.on('close',()=>{if(!res.writableEnded && chat.active?.id===b.operation) chat.stop(b.operation)})
          await chat.send(b,emit)
          res.end()
          return
        }
        default: res.writeHead(404).end();return
      }
      json({ok:true})
    } catch (e) {
      if (res.headersSent) {emit({type:'error',error:describe(e)});res.end()}
      else {res.statusCode=e instanceof Problem?400:500;json({error:describe(e)})}
    }
  })
  server.requestTimeout=15000
  return server
}

if (resolve(process.argv[1]||'')===fileURLToPath(import.meta.url)) {
  const port=Number(process.env.PULT_PORT||43177)
  const url='http://127.0.0.1:'+port+'/'
  const open=()=>{
    if(!process.argv.includes('--open')) return
    const exe=process.platform==='win32'?'explorer.exe':process.platform==='darwin'?'open':'xdg-open'
    const proc=spawn(exe,[url],{stdio:'ignore',windowsHide:true,detached:true})
    proc.on('error',()=>console.log(url))
    proc.unref()
  }
  let chat
  const shutdown=()=>{
    chat?.active?.controller.abort()
    server.close(()=>{chat?.db.close();process.exit(0)})
  }
  const server=makeServer(()=>chat,shutdown)
  server.on('error',async e=>{
    if(e.code==='EADDRINUSE' && process.argv.includes('--open')) {
      try {
        const res=await fetch(url,{signal:AbortSignal.timeout(2000),redirect:'error'})
        if(res.headers.get('x-pult-local')==='1') return open()
      } catch {}
    }
    if(e.code==='EADDRINUSE') console.error('Порт занят. Если Пульт уже работает, откройте '+url)
    else console.error('Не удалось запустить локальный сервер.',e.code)
    process.exitCode=1
  })
  server.listen(port,'127.0.0.1',()=>{
    mkdirSync(dataRoot,{recursive:true,mode:0o700})
    chat=new Chat(join(dataRoot,'chat.sqlite'))
    console.log('Пульт · '+url+'   Ctrl+C для остановки')
    open()
  })
  for(const name of ['SIGINT','SIGTERM']) process.on(name,shutdown)
}
