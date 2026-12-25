import http from 'node:http'
import { addAbortSignal } from 'node:stream'
import { check, Problem } from './process.mjs'

export const localProfiles = new Map([
  ['ollama-fast', {name:'Fast', model:'qwen2.5:1.5b'}],
  ['ollama-coding', {name:'Coding', model:'qwen2.5-coder:7b'}]
])

const invalid = 'Некорректный ответ Ollama.'
const unavailable = 'Запустите Ollama на 127.0.0.1:11434 и повторите проверку.'
const missing = model => 'Загрузите модель командой ollama pull '+model

// Direct socket, no environment proxy, redirects, cookies or configurable URLs.
function open(port, path, signal, body) {
  return new Promise((resolve,reject)=>{
    const req=http.request({
      hostname:'127.0.0.1', port, path, signal, agent:false,
      method:body?'POST':'GET', headers:{'Content-Type':'application/json'}
    },resolve)
    req.on('error',reject)
    req.end(body && JSON.stringify(body))
  })
}

async function* records(port,path,signal,model,body) {
  let res
  try {
    res=await open(port,path,signal,body)
    addAbortSignal(signal,res)
    check(res.statusCode!==404,missing(model))
    check(res.statusCode===200,'Ошибка Ollama (HTTP '+res.statusCode+').')
    let buffer='', total=0
    res.setEncoding('utf8')
    for await (const chunk of res) {
      total+=chunk.length
      check(total<=4*1024*1024,'Слишком большой ответ Ollama.')
      buffer+=chunk
      if (path==='/api/chat') {
        const lines=buffer.split('\n')
        buffer=lines.pop()
        for (const line of lines) if (line.trim()) yield JSON.parse(line)
      }
    }
    if (buffer.trim()) yield JSON.parse(buffer)
  } catch(e) {
    signal.throwIfAborted()
    if (e instanceof Problem) throw e
    throw new Problem(e instanceof SyntaxError ? invalid : unavailable)
  } finally { res?.destroy() }
}

async function inspect(port,signal,model) {
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(10000)])
  const [tags]=await Array.fromAsync(records(port,'/api/tags',timeout,model))
  check(Array.isArray(tags?.models),invalid)
  const item=tags.models.find(m=>m?.name===model)
  if (!item) return {ready:false,reason:missing(model)}
  const [info]=await Array.fromAsync(records(port,'/api/show',timeout,model,{model}))
  check(!item.remote_model && !item.remote_host && !info?.remote_model && !info?.remote_host &&
    info?.details?.format==='gguf' && info.model_info?.['general.architecture'] &&
    typeof item.digest==='string' && /^[a-f0-9]{64}$/.test(item.digest),
    'Не удалось подтвердить локальные веса Ollama.')
  return {ready:true,identity:model+'@'+item.digest}
}

export async function runOllama(profile,signal,request,port=11434) {
  const model=localProfiles.get(profile.id)?.model
  check(model,'Неизвестный профиль Ollama.')
  const status=await inspect(port,signal,model)
  if (!request) return status
  check(status.ready,status.reason)
  check(status.identity===request.identity,'Модель изменилась. Обновите статус и проверьте получателя.')
  signal.throwIfAborted()
  const messages=[...request.history,{role:'user',content:request.prompt}]
  request.started()
  let answer=''
  for await (const part of records(port,'/api/chat',signal,model,{
    model,messages,stream:true,options:{num_predict:768}
  })) {
    check(!part?.error,'Ollama не завершила ответ. Проверьте модель и свободную память.')
    check(part?.model===model && typeof part.done==='boolean' &&
      part.message?.role==='assistant' && typeof part.message.content==='string',invalid)
    const text=part.message.content
    if (text) { answer+=text; request.delta(text) }
    if (part.done) {
      check(answer.trim(),'Ollama вернула пустой ответ.')
      return {answer}
    }
  }
  throw new Problem('Поток Ollama прервался до завершения ответа.')
}
