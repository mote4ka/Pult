import { dependencies, task, type Plan, type Task, type Variant } from './queue'
import { usage } from './budget'

type Step={role:string,input:string,expected:string,wait:number[]}
export type Draft={goal:string,steps:Step[]}
const prefix='PULT-PLAN-1.'
const invalid='Проверьте пароль, версию и целостность пакета.'
const encoder=new TextEncoder()
const forbidden=/(?:-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:ghp_|github_pat_|sk-proj-)[\w-]{10,}|\bbearer\s+[\w.-]{8,}|\b(?:password|access_token|api[_-]?key|proxy)\s*[:=]\s*\S+)/i

function field(value:unknown,max:number):string{
  if(typeof value!=='string' || value.length>max || value.includes('\0'))throw invalid
  if(forbidden.test(value))throw 'В тексте возможен секрет. Уберите его перед переносом.'
  return value
}
function parse(input:Draft):Draft{
  const goal=field(input?.goal,6000)
  if(!Array.isArray(input.steps) || input.steps.length>12 || (!input.steps.length && !goal.trim()))throw invalid
  const steps=input.steps.map((s,i)=>{
    if(!Array.isArray(s?.wait) || s.wait.length>i || new Set(s.wait).size!==s.wait.length ||
      s.wait.some(n=>!Number.isInteger(n) || n<0 || n>=i))throw invalid
    return {role:field(s.role,80),input:field(s.input,12000),expected:field(s.expected,1000),wait:[...s.wait]}
  })
  return {goal,steps}
}

// Only reconstruct fields on the allowlist. Project IDs, records, credentials,
// recipients, results and execution state are never serialized into the packet.
export function draftOf(plan:Plan):Draft{
  return parse({goal:plan.goal,steps:plan.tasks.map(t=>({
    role:t.role,input:t.input,expected:t.expected,wait:dependencies(plan,t).map(d=>plan.tasks.indexOf(d)),
  }))})
}

async function derive(password:string,salt:Uint8Array<ArrayBuffer>){
  if(!crypto.subtle) throw 'Шифрование на этом устройстве недоступно.'
  if(password.trim().length<12 || password.length>256)throw 'Введите пароль от 12 до 256 символов.'
  const base=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey'])
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,hash:'SHA-256',iterations:600000},base,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}
export async function encryptDraft(draft:Draft,password:string){
  const payload=encoder.encode(JSON.stringify(parse(draft)))
  if(payload.byteLength>700000)throw 'Сократите задания для переноса.'
  const salt=crypto.getRandomValues(new Uint8Array(16))
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const key=await derive(password,salt)
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(prefix)},key,payload)
  const data=new Uint8Array(28+encrypted.byteLength)
  data.set(salt)
  data.set(iv,16)
  data.set(new Uint8Array(encrypted),28)
  let encoded=''
  for(let offset=0;offset<data.length;offset+=8192) encoded+=String.fromCharCode(...data.subarray(offset,offset+8192))
  return prefix+btoa(encoded)
}
export async function decryptDraft(packet:string,password:string):Promise<Draft>{
  if(packet.length>940000 || !packet.startsWith(prefix))throw invalid
  try{
    const raw=atob(packet.slice(prefix.length))
    if(raw.length<45 || raw.length>700044)throw invalid
    const data=Uint8Array.from(raw,c=>c.charCodeAt(0))
    const key=await derive(password,data.slice(0,16))
    const payload=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(16,28),additionalData:encoder.encode(prefix)},key,data.slice(28))
    return parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload)))
  }catch(e){throw typeof e==='string'?e:invalid}
}

function current(plan:Plan):Variant{
  return {goal:plan.goal,tasks:plan.tasks,parallelism:plan.parallelism}
}
export function imported(plan:Plan,source:Draft):Partial<Plan>{
  if(plan.alternate)throw 'Выберите одну из двух версий до следующего импорта.'
  const draft=parse(source)
  const tasks:Task[]=[]
  for(const s of draft.steps){
    tasks.push({...task(s.role,s.input,s.expected,{name:'',digest:''}),state:'interrupted',
      error:'Перенесённый шаг. Проверьте текст и выберите исполнителя.',dependsOn:s.wait.map(i=>tasks[i]!.id)})
  }
  return {goal:draft.goal,tasks,parallelism:1,spent:usage(plan),alternate:plan.goal||plan.tasks.length?current(plan):undefined}
}
export function swap(plan:Plan):Partial<Plan>{
  if(!plan.alternate)throw invalid
  return {...plan.alternate,alternate:current(plan),spent:usage(plan)}
}
