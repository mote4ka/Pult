import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { Agents } from './AgentQueue'
import { MemoryProvider } from './Memory'
import { PlanTransfer } from './PlanTransfer'
import { decryptDraft, draftOf, encryptDraft, previewDecisions } from './transfer'
import { task, type Plan } from './queue'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn(),Channel:class{}}))
beforeEach(()=>{vi.stubGlobal('crypto',webcrypto)})
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.resetAllMocks()})

const password='Use a separate passphrase'
const entry={decision:'Use UTF-8',source:'Report',author:'QA',id:'local-id',version:'local-version'}
const plan:Plan={memory:'Separate note',goal:'Export',tasks:[task('writer','input','expect',{name:'qwen',digest:'1'})]}
function open(){fireEvent.click(screen.getByText('Перенос плана между устройствами'))}
function enter(){fireEvent.change(screen.getByLabelText('Пароль для переноса'),{target:{value:password}})}

it('exports only the checked decision without its local references or other project contents',async()=>{
  render(<PlanTransfer plan={plan} entries={[entry]} unavailable={false} update={vi.fn()} receive={vi.fn()}/>)
  open()
  fireEvent.click(screen.getByText(/Данные для экспорта/))
  fireEvent.click(await screen.findByLabelText('Цель, задания и зависимости'))
  fireEvent.click(screen.getByText('Use UTF-8'))
  fireEvent.click(screen.getByText('Проверить состав экспорта'))
  expect(screen.queryByText('Separate note')).toBeNull()
  enter()
  fireEvent.click(screen.getByText('Зашифровать пакет'))
  const packet=(await screen.findByLabelText('Зашифрованный пакет',{},{timeout:5000}) as HTMLTextAreaElement).value
  expect(packet.startsWith('PULT-PLAN-2.')).toBe(true)
  expect(await decryptDraft(packet,password)).toEqual({goal:'',steps:[],decisions:[{decision:'Use UTF-8',source:'Report',author:'QA'}]})
  await expect(decryptDraft(packet.replace('PLAN-2','PLAN-1'),password)).rejects.toContain('пароль')
},15000)

it('rejects invalid entries, identifies exact duplicates and matches the destination versions only',()=>{
  expect(()=>draftOf(plan,[{...entry,source:' '}])).toThrow()
  expect(()=>draftOf(plan,[{...entry,author:'api_key=12345'}])).toThrow()
  expect(()=>draftOf(plan,Array(13).fill(entry))).toThrow()
  const matches=previewDecisions([entry,{...entry,decision:'Use UTF-16'}],[entry])
  expect(matches[0]!.exists).toBe(true)
  expect(matches[1]!.exists).toBe(false)
  expect(matches[1]!.incoming.seen).toEqual([{id:entry.id,version:entry.version}])
})

it('compares destination decisions and submits an atomic change without any model calls',async()=>{
  const packet=await encryptDraft(draftOf(plan,[{...entry,decision:'Use UTF-16',id:'sender',version:'s'} as typeof entry]),password)
  const writes:any[]=[]
  const local={...plan,goal:'Receive',project:'p',memory:'Local note'}
  vi.mocked(invoke).mockImplementation((async(cmd:string,args:any)=>{
    if(cmd==='shared_skills')return []
    if(cmd==='project_memory')return [entry]
    if(cmd!=='local_document')throw Error(cmd)
    if(!args.change)return {version:8,body:JSON.stringify(local)}
    writes.push(args)
    return {version:9,body:args.change[1]}
  }) as typeof invoke)
  render(<MemoryProvider project="p"><Agents project="p" models={[]} review={()=>null}/></MemoryProvider>)
  await screen.findByText('Перенос плана между устройствами')
  open()
  enter()
  fireEvent.change(screen.getByLabelText('Зашифрованный пакет'),{target:{value:packet}})
  fireEvent.click(screen.getByText('Открыть для просмотра'))
  fireEvent.click(await screen.findByText(/Тот же источник/,{},{timeout:5000}))
  expect(writes).toHaveLength(0)
  expect((screen.getByText(/Добавить только записи/) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('Use UTF-16'))
  fireEvent.click(screen.getByText('Принять план и записи (1)'))
  await waitFor(()=>expect(writes).toHaveLength(1))
  expect(writes[0].change[0]).toBe(8)
  const next=JSON.parse(writes[0].change[1])
  expect(next.goal).toBe('Export')
  expect(next.memory).toBe('Local note')
  expect(next.alternate.goal).toBe('Receive')
  expect(next.tasks[0]).toMatchObject({state:'interrupted',memory:false,model:{name:'',digest:''}})
  expect(writes[0].memoryImport).toEqual([{source:'Report',author:'QA',decision:'Use UTF-16',seen:[{id:entry.id,version:entry.version}]}])
  await screen.findByText(/Импорт завершён/)
  expect(vi.mocked(invoke).mock.calls.every(([cmd])=>['local_document','project_memory','shared_skills'].includes(cmd))).toBe(true)
},15000)
