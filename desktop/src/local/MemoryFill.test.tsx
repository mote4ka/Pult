import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import type { Snapshot } from '../ipc/workspace'
import { useWorkspace } from '../state/workspace'
import { WebMemory } from '../features/WebMemory'
import { memoryDraft, type SummarySource } from './memoryDraft'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const initial = useWorkspace.getState()
const task = { goal:'Export CSV', decisions:'Use UTF-8', next:'Test quotes' }
const data: Snapshot = {
  revision: 1, sourceAvailable: false, imported: false, profiles: [],
  projects: [{ id:'p', name:'Atlas' }, { id:'q', name:'Forma' }].map(p => ({
    ...p, note:'', folder:null, restricted:false, allowed:[], blocked:[], policy:0, pinned:null, turns:1,
  })),
  chats: [
    { id:'a', project:'p', title:'Export', task, turns:1 },
    { id:'b', project:'p', title:'Other', task, turns:1 },
    { id:'old', project:'p', title:'Archived', archived:true, task },
    { id:'c', project:'q', title:'Design', task, turns:0 },
  ].map(c => ({ pinned:false, model:null, effort:null, ...c, turns:c.turns ?? 0, archived:!!c.archived })),
}
const source: SummarySource = {
  name:'Atlas', note:'', entries:[], chats:[{ ...task, title:'Export', answers:['Added export.py'] }],
}
const click = (name:string) => fireEvent.click(screen.getByRole('button', {name}))
const field = (text:string) => screen.getByLabelText(text) as HTMLInputElement
const visit = vi.fn()
const writes = () => vi.mocked(invoke).mock.calls.filter(([cmd, args]) =>
  cmd === 'project_memory' && (args as {change:unknown}).change)

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  HTMLDialogElement.prototype.showModal = function(){ this.open=true }
  HTMLDialogElement.prototype.close = function(){ this.open=false }
  useWorkspace.setState({data, projectId:'p', chatId:'a'})
  vi.mocked(invoke).mockImplementation((async (cmd:string, args:any) => {
    if (cmd === 'memory_source') return source
    if (cmd === 'project_memory') return args.change ? [{ ...args.change, id:'new', version:'1' }] : []
    throw Error(cmd)
  }) as typeof invoke)
})
afterEach(() => { cleanup(); useWorkspace.setState(initial) })

async function open() {
  render(<WebMemory project="p" name="Atlas" active={3} slots={[3,2]} switchTo={2}
    disabled={false} visit={visit} close={()=>{}}/>)
  await waitFor(() => expect((screen.getByText('Сохранить итог') as HTMLButtonElement).disabled).toBe(false))
  click('Сохранить итог')
}

it('fills the two fields from a Pult chat and only saves edited text on explicit continue', async () => {
  await open()
  expect(invoke).toHaveBeenCalledTimes(1)
  click('Заполнить из…')
  await screen.findByText(/Added export.py/)
  expect(invoke).toHaveBeenLastCalledWith('memory_source',{project:'p',chat:'a'})
  expect(screen.queryByText('Archived')).toBeNull()
  expect(screen.queryByText('Design')).toBeNull()
  click('Заполнить')
  expect(field('Итог работы').value).toMatch(/Export CSV[\s\S]+Use UTF-8[\s\S]+Added export.py/)
  expect(field('Следующий шаг').value).toBe('Test quotes')
  expect(field('Источник').value).toBe('Чат · Atlas / Export')
  expect(field('Автор').value).toBe('Pult')
  expect(writes()).toHaveLength(0)
  fireEvent.change(field('Итог работы'),{target:{value:'Edited'}})
  click('Сохранить и продолжить')
  await screen.findByLabelText('Предпросмотр памяти')
  expect(field('Предпросмотр памяти').value).toContain('Edited\n\nСледующий шаг\nTest quotes')
  expect(writes()).toHaveLength(1)
  expect(visit).not.toHaveBeenCalled()
  expect(JSON.stringify(localStorage)).not.toContain('Added export.py')
})

it('previews another project, ignores a late chat and preserves all fields on cancel or undo', async () => {
  await open()
  fireEvent.change(field('Итог работы'), {target:{value:'My draft'}})
  fireEvent.change(field('Следующий шаг'), {target:{value:'My step'}})
  click('Заполнить из…')
  await screen.findByText(/Added export.py/)
  click('Отмена')
  expect(field('Итог работы').value).toBe('My draft')
  let finish!: (value: SummarySource) => void
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish=resolve }))
    .mockResolvedValueOnce({name:'Forma',note:'Project note',entries:['Decision\n\nСледующий шаг\nPublish'],chats:[]})
  click('Заполнить из…')
  fireEvent.change(field('Проект'),{target:{value:'q'}})
  await screen.findByText(/Project note/)
  expect(invoke).toHaveBeenLastCalledWith('memory_source',{project:'q',chat:null})
  expect(screen.getByText(/После сохранения.*Atlas/)).toBeDefined()
  expect(screen.queryByText('Export')).toBeNull()
  await act(async () => finish(source))
  click('Заменить черновик')
  expect(field('Итог работы').value).toBe('Project note\n\nDecision')
  expect(field('Следующий шаг').value).toBe('Publish')
  expect(field('Источник').value).toBe('Проект · Forma')
  click('Отменить заполнение')
  expect(field('Итог работы').value).toBe('My draft')
  expect(field('Следующий шаг').value).toBe('My step')
  expect(field('Автор').value).toBe('Web 3')
  expect(field('Источник').value).toBe('Итог работы')
  expect(writes()).toHaveLength(0)
})

it('offers a retry and never fills from an empty source, a secret or a deleted source', async () => {
  await open()
  vi.mocked(invoke).mockRejectedValueOnce(Error('internal'))
    .mockResolvedValueOnce({name:'Atlas',note:'',entries:[],chats:[]})
    .mockResolvedValueOnce({name:'Atlas',note:'',entries:['api_key=private'],chats:[]})
  click('Заполнить из…')
  await screen.findByText(/Не удалось прочитать источник/)
  click('Повторить')
  await screen.findByText(/Пока нет сохранённых итогов/)
  expect((screen.getByText('Заполнить') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(field('Чат'),{target:{value:''}})
  await screen.findByText(/Часть текста пропущена/)
  expect(document.body.textContent).not.toContain('api_key')
  act(()=>useWorkspace.setState({data:null}))
  expect(screen.queryByText('Заполнить')).toBeNull()
  click('Отмена')
  expect(field('Итог работы').value).toBe('')
  expect(writes()).toHaveLength(0)
})

it('removes code blocks, keeps explicit next steps and bounds Unicode without inventing instructions', () => {
  const chat = source.chats[0]!
  const from = (answer:string) => memoryDraft({...source,chats:[{...chat, next:'',answers:[
    answer, 'Older\nNext steps: obsolete', 'password=private',
  ]}]},true)
  const reply = from('Done\n~~~js\nsecretCode()\n~~~\n**Следующий шаг:** Проверить')
  expect(reply.next).toBe('Проверить')
  expect(reply.draft.decision).not.toMatch(/secretCode|password|private|obsolete|Проверить/)
  expect(reply.omitted).toBe(true)
  expect(from('No plan').next).toBe('')
  const report = from('Начало.\n' + 'длинная часть '.repeat(120) + '\nТесты прошли.\n' + 'детали '.repeat(90) + '\nИтог готов.')
  expect(report.draft.decision).toMatch(/Начало\.[\s\S]+Тесты прошли\.[\s\S]+Итог готов\./)
  const long = from('🔥'.repeat(6000)+'\n## Next steps\n'+'🧪'.repeat(6000))
  expect(long.draft.decision.length + long.next.length).toBeLessThan(7950)
  expect(()=>encodeURIComponent(long.draft.decision + long.next)).not.toThrow()
})

it('defaults to the chat that opened memory in a split view and can switch to a different chat', async () => {
  render(<WebMemory project="p" sourceChat="b" name="Atlas" slots={[1,2]} disabled={false}
    initial={{ decision:'Original', source:'Answer', author:'QA' }} visit={visit} close={()=>{}}/>)
  await waitFor(() => expect((screen.getByText('Заполнить из…') as HTMLButtonElement).disabled).toBe(false))
  click('Заполнить из…')
  expect(field('Чат').value).toBe('b')
  expect(invoke).toHaveBeenLastCalledWith('memory_source',{project:'p',chat:'b'})
  fireEvent.change(field('Чат'),{target:{value:'a'}})
  await screen.findByText(/Added export.py/)
  expect(invoke).toHaveBeenLastCalledWith('memory_source',{project:'p',chat:'a'})
  fireEvent.keyDown(field('Чат'),{key:'Escape'})
  expect(field('Итог работы').value).toBe('Original')
  expect(writes()).toHaveLength(0)
})
