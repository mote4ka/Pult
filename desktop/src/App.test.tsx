import { teamPending, useTeams } from './state/team'
import { refreshPacks } from './features/SkillLibrary'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { readLinks, saveLink } from './features/webLinks'
import { Dialogs } from './features/Dialogs'
import { useNight } from './features/NightMode'
import { saveSubagentLimit, subagentLimit } from './state/subagentLimit'
import { useHelpers } from './state/helpers'
import { useConsultations } from './state/consultations'
import { useStreams } from './state/streams'
import { Answer } from './features/Message'
import { PermissionCard } from './features/AgentPermissions'
import { rights, type Rules } from './state/agentPermissions'
import { FileChanges, Steps } from './features/Activity'
import { Usage, type Status } from './features/Usage'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Snapshot } from './ipc/workspace'
import { publish, until, useWorkspace } from './state/workspace'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn(() => false), Channel: class {} }))

function seed(): Snapshot {
  return {
    revision: 3, imported: false, sourceAvailable: true,
    profiles: [
      { id: 'a', name: 'Студия', provider: 'codex', enabled: true, eventKind: null, eventDate: null },
      { id: 'b', name: 'Личный', provider: 'codex', enabled: true, eventKind: null, eventDate: null },
    ],
    chats: ['atlas','forma'].map(id => ({
      id, project: id, task: { goal: '', decisions: '', next: '' }, title: '', pinned: false, archived: false, turns: 0, model: null, effort: null,
    })),
    projects: [
      { id: 'atlas', name: 'Atlas', restricted: false, allowed: [], note: '', folder: null, blocked: [], policy: 0, pinned: null, turns: 0 },
      { id: 'forma', name: 'Forma', restricted: true, allowed: ['a'], note: '', folder: null, blocked: [], policy: 0, pinned: 'a', turns: 0 },
    ],
  }
}

beforeEach(() => {
  refreshPacks()
  vi.resetAllMocks()
  vi.mocked(isTauri).mockReturnValue(false)
  localStorage.clear()
  localStorage.setItem('theme', 'standard')
  localStorage.setItem('pult.release.seen', import.meta.env.VITE_PULT_VERSION)
  useNight.setState({enabled:false, online:false, entries:[], error:''})
  useHelpers.setState({choices:{},connections:{},defaultHelper:undefined})
  useConsultations.setState({jobs:[]})
  useTeams.setState({jobs:{}})
  useStreams.setState({ jobs: {}, status: {}, errors: {}, views: {} })
  useWorkspace.setState({ data: null, busy: false, error: '', projectId: '', chatId: '' })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.mocked(invoke).mockResolvedValueOnce(seed()).mockResolvedValue([])
})
afterEach(cleanup)

describe('Workspace', () => {
  it('delegates the normal message automatically and applies reviewed patches only on click even after quota runs out', async () => {
    const data = seed()
    data.projects[0]!.files = '/work/atlas'
    let depleted = false
    let allow!:()=>void
    const permission = new Promise<void>(resolve=>{allow=resolve})
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd:string, args:any) => {
      if (cmd === 'workspace') return data
      if (cmd === 'history' || cmd === 'agent_tasks') return []
      if (cmd === 'inspect_profile') return { ready:!depleted, identity:args.profile, user:'me', version:'1', space:'', plan:'Pro',
        windows:[{label:'5 ч',left:depleted ? 0 : args.profile === 'a' ? 45 : 80,reset:null},
          {label:'Неделя',left:args.profile === 'a' ? 67 : 0.6,reset:null}], models:[{id:'astra',label:'Astra',default:true,efforts:['high'],preferred:'high'}] }
      if (cmd === 'orchestrate') {
        args.stream.onmessage({kind:'accepted'})
        args.stream.onmessage({kind:'permission',value:{id:'read',right:'read',detail:'Read page',host:false,once:[]}})
        await permission
        args.stream.onmessage({kind:'permission',value:null})
        args.updates.onmessage({slot:0,event:{kind:'assignments',value:[{slot:1,task:'Create page'}]}})
        args.updates.onmessage({slot:1,event:{kind:'tokens',value:22}})
        args.updates.onmessage({slot:1,event:{kind:'finished',value:true}})
        args.updates.onmessage({slot:0,event:{kind:'review'}})
        depleted = true
        return {token:'apply',approved:true,tasks:[{slot:1,task:'Create page'}],conflicts:[],reports:['Created page'],report:'',
          edits:[{path:'index.html',slot:1,created:true,diff:'+hello'}]}
      }
      if (cmd === 'apply_team') return true
    }) as typeof invoke)
    render(<App/>)
    await screen.findByText('Astra')
    fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value:'Build a site'}})
    fireEvent.click(await screen.findByLabelText('Оркестратор'))
    const setup = within(await screen.findByRole('dialog',{name:'Оркестратор'}))
    expect(setup.queryByRole('textbox')).toBeNull()
    expect(setup.getByText('5 ч 45%')).toBeTruthy()
    expect(setup.getByText('Неделя 67%')).toBeTruthy()
    expect(setup.getByText('5 ч 80%')).toBeTruthy()
    expect(setup.getByText('Неделя <1%')).toBeTruthy()
    fireEvent.click(await setup.findByText('Личный'))
    fireEvent.click(setup.getByText('Включить оркестратор'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByDisplayValue('Build a site')).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('orchestrate',expect.anything())
    fireEvent.keyDown(screen.getByLabelText('Сообщение'),{key:'Enter'})
    await screen.findByText('Read page')
    fireEvent.click(screen.getByLabelText('Оркестратор'))
    const planning=within(screen.getByRole('dialog',{name:'Оркестратор'}))
    expect(planning.getByText('Read page')).toBeTruthy()
    expect(screen.getAllByText('Read page')).toHaveLength(1)
    fireEvent.click(planning.getByLabelText('Закрыть'))
    await act(async()=>allow())
    await screen.findByText(/Проверить правки/)
    expect(invoke).toHaveBeenCalledWith('orchestrate',expect.objectContaining({
      request:expect.objectContaining({text:'Build a site',profile:'a',fresh:false,context:'',approval:null}),
      members:[{profile:'b',identity:'b',version:'1'}],
    }))
    expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
    expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('')
    fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value:'Next task'}})
    expect((screen.getByLabelText('Отправить') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Оркестратор'))
    const dialog = within(screen.getByRole('dialog',{name:'Оркестратор'}))
    expect(dialog.getByText('Create page')).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('apply_team',expect.anything())
    expect(dialog.getByText('+hello')).toBeTruthy()
    expect(teamPending(useTeams.getState().jobs.atlas)).toBe(true)
    await waitFor(()=>expect(screen.getByLabelText('Получатель').querySelector<HTMLOptionElement>('option[value="a"]')?.disabled).toBe(true))
    fireEvent.click(dialog.getByText('Применить правки (1)'))
    await dialog.findByText('Правки применены')
    expect(invoke).toHaveBeenCalledWith('apply_team',expect.objectContaining({token:'apply'}))
    expect(teamPending(useTeams.getState().jobs.atlas)).toBe(false)
  })

  it('keeps the pool on for direct replies, restores failed drafts and returns to solo sending when switched off',async()=>{
    const data=seed()
    data.projects[0]!.files='/work/atlas'
    let fail=true
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async(cmd:string,args:any)=>{
      if(cmd==='workspace') return data
      if(cmd==='history'||cmd==='agent_tasks') return []
      if(cmd==='inspect_profile') return {ready:true,identity:args.profile,user:'me',version:'1',space:'',plan:'Pro',
        windows:[{label:'5h',left:80,reset:null}],models:[{id:'astra',label:'Astra',default:true,efforts:['high'],preferred:'high'}]}
      if(cmd==='orchestrate'){
        if(fail) throw 'lost'
        args.stream.onmessage({kind:'accepted'})
        return null
      }
    }) as typeof invoke)
    render(<App/>)
    await screen.findByText('Astra')
    const open=()=>fireEvent.click(screen.getByLabelText('Оркестратор'))
    open()
    fireEvent.click(await within(screen.getByRole('dialog')).findByText('Личный'))
    fireEvent.click(screen.getByText('Включить оркестратор'))
    const field=screen.getByLabelText('Сообщение') as HTMLTextAreaElement
    const send=()=>fireEvent.click(screen.getByLabelText('Отправить'))
    fireEvent.change(field,{target:{value:'Question'}})
    send()
    await waitFor(()=>expect(useStreams.getState().jobs.atlas).toBeUndefined())
    expect(field.value).toBe('Question')
    fail=false
    send()
    await waitFor(()=>expect(useStreams.getState().jobs.atlas).toBeUndefined())
    expect(useTeams.getState().jobs.atlas).toBeUndefined()
    expect(field.value).toBe('')
    expect(screen.getByLabelText('Оркестратор').getAttribute('aria-pressed')).toBe('true')
    open()
    fireEvent.click(screen.getByText('Выключить оркестратор'))
    fireEvent.change(field,{target:{value:'Solo'}})
    send()
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('send_message',expect.objectContaining({
      request:expect.objectContaining({text:'Solo'}),
    })))
  })

  it('reviews a proposed action, persists save consent and runs locally only on request', async () => {
    const data = seed()
    data.projects[0]!.files = '/work/atlas'
    vi.mocked(isTauri).mockReturnValue(true)
    let automatic = false
    const recipe = { title:'Check Atlas', cwd:'.', folder:1, checks:['npm:test'] }
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd:string, args:any) => {
      if (cmd === 'workspace') return data
      if (cmd === 'history') return []
      if (cmd === 'inspect_profile') return { ready:true, identity:args.profile, user:'me', version:'1', space:'', plan:'Pro',
        windows:[], models:[{id:'astra',label:'Astra',default:true,efforts:['high'],preferred:'high'}] }
      if (cmd === 'quick_actions') {
        if (args.edit.type === 'approve') automatic = args.edit.always
        return { scope:'key', roots:['/work/atlas'], commands:[['npm:test','npm test']], automatic, items:[{id:'saved',recipe,pending:!automatic}] }
      }
      if (cmd === 'run_quick_action') return {ok:false,steps:[{check:'npm:test',ms:200,exit:1,evidence:'bad test'}]}
    }) as typeof invoke)
    render(<App />)
    await screen.findByText('Astra')
    const field = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
    fireEvent.change(field, {target:{value:'/test'}})
    fireEvent.keyDown(field, {key:'Enter'})
    const dialog = within(await screen.findByRole('dialog',{name:'Быстрые действия'}))
    expect(field.value).toBe('')
    fireEvent.click(await dialog.findByText('Всегда разрешать'))
    const launch = await dialog.findByText('Запустить')
    expect(invoke).toHaveBeenCalledWith('quick_actions', expect.objectContaining({
      project:'atlas', expected:'key', edit:{type:'approve',id:'saved',always:true}
    }))
    expect(invoke).not.toHaveBeenCalledWith('run_quick_action',expect.anything())
    fireEvent.click(launch)
    expect(await dialog.findByText('bad test')).toBeDefined()
    fireEvent.click(dialog.getByText('Добавить ошибку в черновик'))
    expect(field.value).toContain('bad test')
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'run_quick_action')).toHaveLength(1)
    expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
  })
  it('checks shared skills for the new account without repeating creation if repair fails', async () => {
    const data = seed()
    const profile = { ...data.profiles[0]!, id:'new-id', name:'New account' }
    useWorkspace.setState({ data, projectId:'atlas' })
    const created = vi.fn()
    vi.mocked(invoke).mockReset()
      .mockResolvedValueOnce({ ...data, revision:4, profiles:[...data.profiles,profile] })
      .mockRejectedValueOnce('Repair offline')
    render(<Dialogs model={{kind:'newProfile'}} project={data.projects[0]!} data={data} close={vi.fn()} created={created} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, {target:{value:profile.name}})
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(useWorkspace.getState().error).toContain('Repair offline'))
    expect(created).toHaveBeenCalledWith('new-id')
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenLastCalledWith('sync_shared_skills', {profile:'new-id'})
    expect(useWorkspace.getState().data?.profiles.at(-1)?.id).toBe('new-id')
  })
  it('applies the Settings assistant to the next project request without changing the main model', async()=>{
    const data = seed()
    data.projects[0]!.files = '/work/atlas'
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd:string, args:any)=>{
      if (cmd === 'workspace') return data
      if (cmd === 'history') return []
      if (cmd === 'inspect_profile') return {ready:true,identity:args.profile,user:'me',version:'1',space:'',plan:'Pro',windows:[],
        models:[{id:'astra',label:'Astra',default:true,efforts:['high'],preferred:'high'},
          {id:'sol',label:'Sol',default:false,efforts:['low'],preferred:'low'}]}
    }) as typeof invoke)
    render(<App/>)
    await screen.findByText('Astra')
    fireEvent.click(screen.getByLabelText('Настройки'))
    fireEvent.click(screen.getByRole('button',{name:'Ассистент'}))
    const panel=within(screen.getByRole('dialog'))
    expect(panel.getByText('Ассистент по умолчанию')).toBeDefined()
    fireEvent.change(panel.getByLabelText('Провайдер'),{target:{value:'codex'}})
    fireEvent.change(panel.getByLabelText('Модель ассистента'),{target:{value:'sol'}})
    fireEvent.click(panel.getByText('Сохранить по умолчанию'))
    fireEvent.click(panel.getByRole('button',{name:'Готово'}))
    const assistant = await screen.findByRole('button',{name:/Ассистент · Codex · sol/})
    expect(assistant.textContent).toBe('Ассистентsol')
    fireEvent.click(screen.getByTitle(/^Включить субагентов в этом чате/))
    expect(assistant.closest('.composer-modes')?.textContent).toContain('Субагенты')
    fireEvent.click(screen.getByTitle(/^Выключить субагентов в этом чате/))
    fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value:'Run checks'}})
    fireEvent.click(screen.getByLabelText('Отправить'))
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('send_message',expect.objectContaining({
      request:expect.objectContaining({generation:expect.objectContaining({model:'astra',effort:'high'}),
        helper:{provider:'codex',model:'sol',effort:'low'}}),
    })))
  })

  it('lists skills on demand, switches profiles and verifies toggles in Settings', async () => {
    const user = userEvent.setup()
    const state = seed()
    state.projects[0]!.pinned = 'b'
    const skill = { name:'lint', scope:'user', description:'Inspect changes', path:'/profile/b/skills/lint/SKILL.md', enabled:true }
    const calls: unknown[] = []
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd !== 'codex_skills') return []
      calls.push(args)
      if (args.profile === 'a') return { skills:[], errors:[] }
      return { skills:[{...skill, enabled:args.change?.enabled ?? true}], errors:[{path:'/broken/SKILL.md'}] }
    }) as typeof invoke)
    render(<App />)
    await user.click(await screen.findByLabelText('Настройки'))
    expect(calls).toEqual([])
    await user.click(screen.getByRole('button',{name:'Навыки'}))
    expect(screen.getByRole('tab',{name:'Общие навыки'}).getAttribute('aria-selected')).toBe('true')
    expect(calls).toEqual([])
    expect(screen.queryByText('Inspect changes')).toBeNull()
    await user.click(screen.getByRole('tab',{name:'По аккаунтам'}))
    expect(await screen.findByText('Inspect changes')).toBeDefined()
    expect(screen.getByText('/broken/SKILL.md')).toBeDefined()
    expect(screen.getByText(skill.path)).toBeDefined()
    const search = screen.getByLabelText('Поиск навыков')
    fireEvent.change(search, {target:{value:'no match'}})
    expect(screen.queryByText('Inspect changes')).toBeNull()
    fireEvent.change(search, {target:{value:'LINT'}})
    await user.click(screen.getByRole('switch',{name:'lint'}))
    await screen.findByText('Включено навыков — 0 из 1')
    expect(calls).toEqual([{profile:'b',change:null},{profile:'b',change:{name:'lint',path:skill.path,enabled:false}}])
    await user.selectOptions(screen.getByLabelText('Профиль'),'a')
    await screen.findByText('Codex не нашёл навыков для этого профиля.')
    expect(screen.queryByText('Inspect changes')).toBeNull()
    await user.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Обновить список'}))
    expect(calls.slice(-2)).toEqual([{profile:'a',change:null},{profile:'a',change:null}])
  })

  it('inserts enabled skills in the project draft without sending or copying local paths', async () => {
    const user = userEvent.setup()
    const state = seed()
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'history') return []
      if (cmd === 'inspect_profile') return { ready:true, identity:args.profile, user:'me', version:'1', space:'', plan:'Pro',
        models:[{id:'m',label:'Model',default:true,efforts:['low'],preferred:'low'}], windows:[] }
      if (cmd === 'codex_skills') return { errors:[], skills:['lint','off','docs'].map(name =>
        ({name,description:name,scope:'user',path:'/private/' + name,enabled:name !== 'off'})) }
    }) as typeof invoke)
    render(<App />)
    const pick = await screen.findByLabelText('Выбрать навык')
    const draft = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
    fireEvent.change(draft,{target:{value:'check files'}})
    await user.click(pick)
    await screen.findByRole('button',{name:'$lint'})
    expect(screen.queryByText('$off')).toBeNull()
    expect(screen.queryByText(/private/)).toBeNull()
    await user.click(screen.getByRole('button',{name:'$lint'}))
    expect(draft.value).toBe('$lint check files')
    await user.click(pick)
    expect((await screen.findByRole('button',{name:'$lint'}) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button',{name:'$docs'}))
    expect(draft.value).toBe('$docs $lint check files')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message')).toBe(false)
  })

  it('keeps Ollama opt-in, saves the local reply and leaves the Codex draft alone', async () => {
    const user = userEvent.setup()
    const model = { name: 'qwen2.5:1.5b', digest: 'abc' }
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'ollama_models') return [model]
      if (cmd === 'local_document') return { version: 0, body: '{}' }
      if (cmd === 'ollama_chat') return 'Локальный ответ'
      if (cmd === 'history') return []
      return []
    }) as typeof invoke)
    render(<App />)
    const button = await screen.findByLabelText('Ollama')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd.startsWith('ollama_'))).toBe(false)
    const draft = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: 'private draft' } })
    await user.click(button)
    const field = await screen.findByLabelText('Сообщение для Ollama') as HTMLTextAreaElement
    expect(field.value).toBe('')
    fireEvent.change(field, { target: { value: 'Привет' } })
    await user.click(await screen.findByText('Отправить локально'))
    await screen.findByText('Локальный ответ')
    expect(invoke).toHaveBeenCalledWith('ollama_chat', expect.objectContaining({
      model, economy: true, personal: true, messages: [{ role: 'user', content: 'Привет' }],
    }))
    expect(invoke).toHaveBeenCalledWith('local_document', expect.objectContaining({
      project: 'atlas', section: 'chat', change: [0, expect.stringContaining('Локальный ответ')],
    }))
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message')).toBe(false)
    expect(draft.value).toBe('private draft')
  })

  it.each([false, true])('retains a fresh session and files after rejection, with follow-up %s', async followup => {
    const user = userEvent.setup()
    const state = seed()
    state.chats[0]!.turns = 1
    const status = (identity: string) => ({
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }],
      ready: true, version: '1', identity, user: identity, space: '', plan: 'Pro', windows: [],
    })
    const requests: unknown[] = []
    let rejectSend!: (reason: string) => void
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'history') return [
        { id: 1, profile: 'a', cursor: 'a', text: 'old', answer: 'prior answer', state: 'done' },
      ]
      if (cmd === 'inspect_profile') return status(args.profile)
      if (cmd === 'send_message') {
        requests.push(args.request)
        return new Promise((_, reject) => { rejectSend = reject })
      }
    }) as typeof invoke)
    render(<App />)
    await screen.findByText('prior answer')
    const field = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
    const send = () => user.click(screen.getByRole('button', { name: 'Отправить' }))
    await user.click(await screen.findByLabelText('Новая сессия'))
    fireEvent.change(field, { target: { value: 'original' } })
    fireEvent.paste(field, { clipboardData: { files: [new File(['body'], 'a.txt')] } })
    await screen.findByText('a.txt')
    await send()
    if (followup) fireEvent.change(field, { target: { value: 'next' } })
    await act(async () => { rejectSend('Preflight rejected') })
    await screen.findByText('Preflight rejected')
    if (followup) {
      expect(field.value).toBe('next')
      expect(screen.queryByText('a.txt')).toBeNull()
      await user.click(screen.getByRole('button', { name: /Другой черновик/ }))
    }
    expect(field.value).toBe('original')
    expect(screen.getByLabelText('Новая сессия').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('a.txt')).toBeDefined()
    await send()
    await act(async () => { rejectSend('Rejected again') })
    await screen.findByText('Rejected again')
    const expected = expect.objectContaining({
      text: 'original', fresh: true, profile: 'a', approval: null, context: '',
      attachments: [{ kind: 'document', name: 'a.txt', text: 'body' }],
    })
    expect(requests).toEqual([expected, expected])
    if (followup) {
      await user.click(screen.getByRole('button', { name: /Другой черновик/ }))
      expect(field.value).toBe('next')
      expect(screen.getByLabelText('Новая сессия').getAttribute('aria-pressed')).toBe('false')
      expect(screen.queryByText('a.txt')).toBeNull()
    }
  })


  it('keeps the sidebar active and preserves the draft while switching web services', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    try {
      render(<App />)
      const field = await screen.findByLabelText('Сообщение')
      fireEvent.change(field, {target:{value:'мой черновик'}})
      fireEvent.click(screen.getByText('Codex Web'))
      const service = await screen.findByLabelText('Веб-сервис')
      fireEvent.change(service,{target:{value:'deepseek'}})
      expect((service as HTMLSelectElement).value).toBe('deepseek')
      expect(document.querySelector('aside')?.closest('[inert]')).toBeNull()
      expect(document.querySelector('main > .web-workspace')).toBeTruthy()
      fireEvent.click(screen.getByLabelText('Вернуться в чат Pult'))
      expect((await screen.findByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('мой черновик')
      expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd.startsWith('ollama_') || cmd==='login_profile')).toBe(false)
    } finally { vi.unstubAllGlobals() }
  })

  it('browses local Codex history on demand without editing the project or losing the draft', async () => {
    const user = userEvent.setup()
    const row = { id: 'one', title: 'Local note', folder: 'Design', updatedAt: 1710000000 }
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'list_codex_threads') return {
        data: args.archived ? [] : args.cursor ? [{ ...row, id: 'two', title: 'Older note' }] : [row],
        nextCursor: args.archived || args.cursor ? null : 'next',
      }
      if (cmd === 'read_codex_thread') return {
        data: args.cursor ? [{ user: true, text: 'Previous question', images: 1 }] : [{ user: false, text: '**Result**' }],
        nextCursor: args.cursor ? null : 'older',
      }
      return []
    }) as typeof invoke)
    render(<App />)
    const field = await screen.findByLabelText('Сообщение') as HTMLTextAreaElement
    fireEvent.change(field, { target: { value: 'draft' } })
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'list_codex_threads')).toBe(false)
    const toggle = screen.getByRole('button', { name: 'Локальные чаты Codex', expanded: false })
    await user.click(toggle)
    await screen.findByText('Local note')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'read_codex_thread')).toBe(false)
    await user.click(screen.getByText('Ещё чаты'))
    await user.click(await screen.findByText('Older note'))
    expect((await screen.findByText('Result')).tagName).toBe('STRONG')
    await user.click(screen.getByText('Предыдущие сообщения'))
    await screen.findByText('Previous question')
    expect(invoke).toHaveBeenCalledWith('read_codex_thread', { threadId: 'two', cursor: 'older' })
    expect(screen.getByText('Изображения · 1')).toBeTruthy()
    await user.click(toggle)
    expect(screen.queryByText('Local note')).toBeNull()
    expect(screen.getByText('Result')).toBeTruthy()
    await user.click(toggle)
    await user.click(screen.getByRole('button', { name: 'Архив', pressed: false }))
    await screen.findByText('Архив пуст')
    await user.click(screen.getByLabelText('Вернуться к чатам Pult'))
    expect(screen.queryByText('Result')).toBeNull()
    expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('draft')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['send_message', 'apply_change'].includes(cmd))).toBe(false)
  })

  it('reviews a text-only local handoff in a new project chat and sends only on explicit submit', async () => {
    let state = seed()
    state.profiles.unshift({ ...state.profiles[0]!, id: 'codex', name: 'Codex' })
    state.projects[0]!.blocked = ['a']
    const status = (id: string) => ({
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }],
      ready: true, version: '1', identity: id + '-login', user: id, space: '', plan: 'Pro', windows: [],
    })
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'history') return []
      if (cmd === 'inspect_profile') return status(args.profile)
      if (cmd === 'list_codex_threads') return { data: [{ id: 'native', title: 'Local note', folder: 'Demo' }] }
      if (cmd === 'read_codex_thread') return { nextCursor: 'more', data: [
        { user: true, text: 'Original', images: 1 }, { user: false, text: 'Local answer' },
      ] }
      if (cmd === 'apply_change') {
        state = { ...state, revision: 4, chats: [...state.chats, { ...state.chats[0]!, id: 'copy' }] }
        return state
      }
      if (cmd === 'choose_profile') return [state, status(args.choice.profile)]
      if (cmd === 'approve_context') return 'grant'
    }) as typeof invoke)
    render(<App />)
    fireEvent.click(await screen.findByText('Локальные чаты Codex'))
    fireEvent.click(await screen.findByText('Local note'))
    await screen.findByText('Local answer')
    fireEvent.click(screen.getByText('Продолжить в Pult'))
    expect(await screen.findByText(/Ранние сообщения не загружены/)).toBeTruthy()
    const target = screen.getByLabelText('Получатель') as HTMLSelectElement
    await waitFor(() => expect(Array.from(target.options, o => o.value)).toEqual(['', 'b']))
    fireEvent.change(target, { target: { value: 'b' } })
    fireEvent.click(screen.getByText('Создать чат и проверить текст'))
    const preview = await screen.findByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
    expect(preview.value).toBe('Вы: Original\nОтвет: Local answer')
    fireEvent.click(screen.getByText('Снять выбор'))
    expect(preview.value).toBe('')
    fireEvent.click(screen.getByText('Выбрать всё'))
    expect(preview.value).toBe('Вы: Original\nОтвет: Local answer')
    fireEvent.change(preview, { target: { value: 'Edited excerpt' } })
    fireEvent.click(screen.getByText('Перейти с контекстом'))
    await screen.findByText('Переданный контекст')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd.startsWith('send_'))).toBe(false)
    fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Continue' } })
    fireEvent.click(screen.getByLabelText('Отправить'))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('send_message', expect.objectContaining({
      request: expect.objectContaining({ chat: 'copy', project: 'atlas', identity: 'b-login', context: 'Edited excerpt', approval: 'grant' }),
    })))
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_codex_thread')).toBe(false)
  })

  it('resumes the selected local thread with its last turn and native identity, never a project', async () => {
    const state = seed()
    state.profiles.push({ ...state.profiles[0]!, id: 'codex', name: 'Codex' })
    const status = (id: string) => ({
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }],
      ready: true, version: '1', identity: id + '-login', user: id, space: '', plan: 'Pro', windows: [],
    })
    let sent = false
    let fail = true
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'inspect_profile') return status(args.profile)
      if (cmd === 'list_codex_threads') return { data: [{ id: 'native', title: 'Local note', folder: 'Demo' }] }
      if (cmd === 'read_codex_thread') return { head: sent ? 't2' : 't1', data: [
        { user: true, text: 'Original' }, ...(sent ? [{ user: false, text: 'Resumed' }] : []),
      ] }
      if (cmd === 'send_codex_thread') {
        if (fail) throw 'Busy thread'
        sent = true
        return 'Resumed'
      }
    }) as typeof invoke)
    render(<App />)
    fireEvent.click(await screen.findByText('Локальные чаты Codex'))
    fireEvent.click(await screen.findByText('Local note'))
    await screen.findByText('Original')
    const fill = () => fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Follow up' } })
    fill()
    fireEvent.click(screen.getByLabelText('Отправить'))
    await screen.findByText('Busy thread')
    await screen.findByDisplayValue('Follow up')
    expect(invoke).toHaveBeenCalledWith('send_codex_thread', expect.objectContaining({
      head: 't1', request: expect.objectContaining({ chat: 'local:native', text: 'Follow up',
        profile: 'codex', project: '', identity: 'codex-login', fresh: false, context: '' }),
    }))
    fail = false
    await waitFor(() => expect((screen.getByLabelText('Отправить') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByLabelText('Отправить'))
    await screen.findByText('Resumed')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['send_message', 'apply_change'].includes(cmd))).toBe(false)
  })

  it('ignores a stale local transcript and retries a failed title search', async () => {
    const row = { id: 'one', title: 'Local note', folder: '', updatedAt: 1710000000 }
    let resolve!: (value: unknown) => void
    const pending = new Promise<unknown>(done => { resolve = done })
    let attempts = 0
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'list_codex_threads') {
        if (args.query && !attempts++) throw 'unavailable'
        return { data: args.query ? [] : [row, { ...row, id: 'two', title: 'Other note' }] }
      }
      if (cmd === 'read_codex_thread') return args.threadId === 'one' ? pending :
        { data: [{ user: false, text: 'Second answer' }] }
      return []
    }) as typeof invoke)
    render(<App />)
    fireEvent.click(await screen.findByText('Локальные чаты Codex'))
    fireEvent.click(await screen.findByText('Local note'))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('read_codex_thread', { threadId: 'one', cursor: null }))
    fireEvent.click(screen.getByText('Other note'))
    await screen.findByText('Second answer')
    await act(async () => resolve({ data: [{ user: false, text: 'Old answer' }] }))
    expect(screen.queryByText('Old answer')).toBeNull()
    fireEvent.change(screen.getByLabelText('Поиск по названию'), { target: { value: ' sample ' } })
    fireEvent.click(await screen.findByText('Повторить'))
    await screen.findByText('Ничего не найдено')
    expect(invoke).toHaveBeenCalledWith('list_codex_threads', { archived: false, query: 'sample', cursor: null })
  })

  it('pastes an attachment, moves it with the composer and restores it on a rejected file-only send', async () => {
    const user = userEvent.setup()
    const state = seed()
    const status = (identity: string) => ({
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }],
      ready: true, version: '1', identity, user: 'user-' + identity, space: '', plan: 'Pro', windows: [],
    })
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'inspect_profile') return status(args.profile)
      if (cmd === 'choose_profile') return [state, status(args.choice.profile)]
      if (cmd === 'send_message') throw 'Preflight rejected'
    }) as typeof invoke)
    render(<App />)
    const field = await screen.findByLabelText('Сообщение')
    await waitFor(() => expect(field.hasAttribute('disabled')).toBe(false))
    fireEvent.paste(field, { clipboardData: { files: [new File(['test body'], 'note.txt')] } })
    await screen.findByText('note.txt')
    await user.selectOptions(screen.getByLabelText('Получатель'), 'b')
    await user.click(screen.getByRole('button', { name: 'Перейти' }))
    expect(screen.getByText('note.txt')).toBeDefined()
    await user.selectOptions(screen.getByLabelText('Получатель'), 'a')
    await user.click(screen.getByRole('button', { name: 'Перейти' }))
    await screen.findByText('note.txt')
    await user.click(screen.getByRole('button', { name: 'Отправить' }))
    await screen.findByText('Preflight rejected')
    expect(invoke).toHaveBeenCalledWith('send_message', expect.objectContaining({
      request: expect.objectContaining({ text: '', profile: 'a', attachments: [
        { name: 'note.txt', text: 'test body', kind: 'document' },
      ] }),
    }))
    await user.click(screen.getByLabelText('Убрать note.txt'))
    expect(screen.queryByText('note.txt')).toBeNull()
  })

  it('switches the live workspace language without remounting chats or translating user data', async () => {
    const user = userEvent.setup()
    const state = seed()
    state.projects[0]!.name = 'Новый проект'
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
      if (cmd === 'workspace') return state
      if (cmd === 'history') return []
      if (cmd === 'inspect_profile') return { models: [], identity: 'test', ready: true, version: '1',
        user: 'user', plan: 'Pro', windows: [], space: '', checkedAt: 0 }
    }) as typeof invoke)
    render(<App />)
    const input = await screen.findByLabelText('Сообщение')
    await waitFor(() => expect(input.hasAttribute('disabled')).toBe(false))
    await user.type(input, '草稿 draft')
    await user.click(screen.getByLabelText('Настройки'))
    await user.selectOptions(screen.getByLabelText('Язык'), 'en')
    expect(screen.getByText('Keyboard shortcuts')).toBeDefined()
    expect(document.documentElement.lang).toBe('en')
    await user.selectOptions(screen.getByLabelText('Language'), 'zh-CN')
    expect(screen.getByText('键盘快捷键')).toBeDefined()
    await user.click(screen.getByText('完成'))
    expect(screen.getByLabelText('消息')).toBe(input)
    expect(screen.getByDisplayValue('草稿 draft')).toBe(input)
    expect(screen.getAllByText('Новый проект').length).toBeGreaterThan(0)
    expect(localStorage.getItem('pult.language')).toBe('zh-CN')
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'workspace')).toHaveLength(1)
  })

  it('requires confirmation of the selected backup and keeps the dialog usable on failure', async () => {
    const user = userEvent.setup()
    const first = { id: 'one', created: 1710000000000, bytes: 4096 }
    const second = { id: 'two', created: 1720000000000, bytes: 8192 }
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'list_backups') return [first]
      if (cmd === 'backup_workspace') return [second, first]
      if (cmd === 'restore_workspace') throw 'Копия повреждена'
      return []
    }) as typeof invoke)
    render(<App />)
    await user.click(await screen.findByLabelText('Настройки'))
    await user.click(screen.getByText('Резервные копии'))
    await screen.findByLabelText('Сохранённые копии')
    await user.click(screen.getByText('Создать копию'))
    await screen.findByText('Копия сохранена и проверена.')
    await user.click(screen.getByText('Восстановить…'))
    await user.selectOptions(screen.getByLabelText('Сохранённые копии'), 'one')
    expect(screen.queryByText('Заменить базу')).toBeNull()
    await user.click(screen.getByText('Восстановить…'))
    await user.click(screen.getByText('Отмена'))
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'restore_workspace')).toBe(false)
    await user.click(screen.getByText('Восстановить…'))
    await user.click(screen.getByText('Заменить базу'))
    await screen.findByText('Копия повреждена')
    expect(invoke).toHaveBeenCalledWith('restore_workspace', { id: 'one', revision: 3 })
    await user.click(screen.getByText('Готово'))
    expect(screen.queryByText('Создать копию')).toBeNull()
  })

  it('shows daily tokens, usage and quota blocks in order and leaves models collapsed', async () => {
    const now = new Date()
    const day = +new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const user = userEvent.setup()
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'usage_report') return [
        { day, project: 'atlas', chat: 'atlas', profile: 'a', model:'astra', requests: 2, timed: 1, elapsed: 90000, measured: 1, tokens: 70, detailed:1, breakdown:{calls:2,input:50,cached:40,output:20,reasoning:5} },
        { day, project: 'atlas', chat: 'atlas', profile: 'a', model:'sol', requests: 0, timed: 0, elapsed: 0, measured: 0, tokens: 5, helperCalls:1, helperMeasured:1, helperTokens:5 },
        { day, project: 'forma', chat: 'forma', profile: 'b', requests: 1, timed: 1, elapsed: 10000, measured: 1, tokens: 15 },
      ]
      return []
    }) as typeof invoke)
    render(<App />)
    await screen.findByLabelText('Сообщение')
    await user.keyboard('{Control>}2{/Control}')
    const heat = await screen.findByRole('region', {name:'Расход токенов за месяц'})
    const blocks = Array.from(document.querySelectorAll('section.quota-settings h2'), h => h.textContent)
    expect(blocks).toEqual(['Расход токенов за месяц', 'Статистика использования', 'Журнал лимитов', 'Прогноз лимитов'])
    expect(screen.getByText('Доступность моделей').closest('details')?.open).toBe(false)
    expect(screen.queryByText('Календарь подписок')).toBeNull()
    await within(heat).findByText('90*')
    expect(heat.querySelector('[aria-current=date]')?.getAttribute('data-level')).toBe('5')
    await user.selectOptions(within(heat).getByLabelText('Фильтр по аккаунту'), 'b')
    expect(heat.querySelector('output')?.textContent).toContain('Токены 15')
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'usage_report')).toHaveLength(1)
    expect(screen.getByText('90*')).toBeDefined()
    await user.selectOptions(screen.getByLabelText('Группировать по'), 'model')
    const models = within(screen.getByRole('table'))
    expect(models.getByText('Модель не указана')).toBeDefined()
    expect(models.getByText('astra').closest('tr')?.textContent).toContain('70*')
    expect(models.getByText('sol').closest('tr')?.textContent).toContain('5')
    expect(models.getByText('Вызовы ассистента')).toBeDefined()
    expect(models.getByText('Токены ассистента')).toBeDefined()
    expect(Array.from(document.querySelectorAll('.token-details b'),n=>n.textContent)).toEqual(['85*','5','10','40','20'])
    expect(models.getAllByTitle('Доля учтённых токенов')).toHaveLength(3)
    await user.selectOptions(screen.getByLabelText('Фильтр по проекту'), 'atlas')
    expect(models.queryByText('Модель не указана')).toBeNull()
    await user.selectOptions(screen.getByLabelText('Группировать по'), 'chat')
    const table = within(screen.getByRole('table'))
    expect(table.getByText('75*')).toBeDefined()
    expect(table.getByText('00:01:30*')).toBeDefined()
    await user.click(within(heat).getByRole('button', {name:'Предыдущий месяц'}))
    expect(await within(heat).findByText('Текущий месяц')).toBeDefined()
    await user.click(within(heat).getByText('Текущий месяц'))
    expect(within(heat).getByRole('button',{name:'Следующий месяц'}).hasAttribute('disabled')).toBe(true)
  })

  it('offers Codex once on a clean start and keeps the chosen theme', async () => {
    localStorage.removeItem('theme')
    const user = userEvent.setup()
    const first = render(<App />)
    const welcome = await screen.findByRole('dialog', { name: 'Выберите тему' })
    expect(document.documentElement.dataset.theme).toBe('codex')
    const buttons = within(welcome).getAllByRole('button')
    expect(buttons[0]?.textContent).toBe('Стандартная')
    expect(buttons[1]).toBe(within(welcome).getByRole('button', { name: 'Codex', pressed: true }))
    expect(document.activeElement).toBe(buttons[1])
    await user.click(within(welcome).getByRole('button', { name: 'Claude Code' }))
    expect(document.documentElement.dataset.theme).toBe('claude')
    await user.click(within(welcome).getByRole('button', { name: 'Продолжить' }))
    first.unmount()
    vi.mocked(invoke).mockResolvedValueOnce(seed())
    render(<App />)
    await screen.findByLabelText('Сообщение')
    expect(screen.queryByText('Выберите тему')).toBeNull()
    expect(document.documentElement.dataset.theme).toBe('claude')
  })

  it('switches the app and native icons with winter mode even with motion paused', async () => {
    localStorage.setItem('pult-eco','true')
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation(async cmd => {
      if (cmd === 'workspace') return seed()
      if (cmd === 'inspect_profile') return { windows:[], ready:false, models:[] }
      return []
    })
    render(<App />)
    fireEvent.click(await screen.findByLabelText('Настройки'))
    const brand = () => document.querySelector<HTMLImageElement>('.brand-mark')!.src
    expect(brand()).toContain('transparent.png')
    fireEvent.click(screen.getByText('Кастомизация'))
    fireEvent.click(await screen.findByText('Зимний режим', {}, {timeout:4000}))
    expect(brand()).toContain('winter.png')
    expect(invoke).toHaveBeenCalledWith('set_winter_icon', {winter:true})
    fireEvent.click(screen.getByRole('button',{name:'Обновления'}))
    expect(document.querySelector<HTMLImageElement>('.update-version img')!.src).toBe(brand())
    fireEvent.click(screen.getByText('Кастомизация'))
    fireEvent.click(await screen.findByText('Зимний режим'))
    expect(brand()).toContain('transparent.png')
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'set_winter_icon').at(-1)?.[1]).toEqual({winter:false})
  })

  it('manages personal memory, opt-in and suggestions without exposing them in workspace data', async () => {
    const user = userEvent.setup()
    const state = {...seed(),pendingMemories:1}
    const suggestion = {id:'hint', text:'I prefer Rust', model:'test-model', pending:true, updated:1}
    let book = {version:'0',codex:false,ollama:false,mode:'manual',entries:[suggestion]}
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd !== 'personal_memory') return []
      if (!args.change) return book
      const [version, op] = args.change
      if (version !== book.version) throw 'memoryChanged'
      if (op.kind === 'configure') book = {...book, codex:op.codex, ollama:op.ollama, mode:op.mode}
      if (op.kind === 'save') {
        if (op.text === 'duplicate') throw 'duplicateMemory'
        const entry = {...suggestion, id:op.id ?? 'new', text:op.text, pending:false}
        book = {...book, entries:[...book.entries.filter(e => e.id !== op.id), entry]}
      }
      if (op.kind === 'remove') book = {...book, entries:book.entries.filter(e => e.id !== op.id)}
      if (op.kind === 'clear') book = {...book, entries:[]}
      book = {...book,version:String(Number(version)+1)}
      return book
    }) as typeof invoke)
    render(<App />)
    const button = (name:string) => screen.getByRole('button',{name})
    await user.click(await screen.findByLabelText('Предложения для памяти (1)'))
    await screen.findByText('I prefer Rust')
    expect(screen.queryByLabelText('Как Codex пополняет память')).toBeNull()
    await user.click(screen.getByLabelText(/Чаты проектов Codex/))
    await user.selectOptions(await screen.findByLabelText('Как Codex пополняет память'),'review')
    expect(book).toMatchObject({codex:true,ollama:false,mode:'review'})
    await user.click(button('Принять'))
    expect(screen.queryByLabelText('Предложения для памяти (1)')).toBeNull()
    expect(JSON.stringify(useWorkspace.getState().data)).not.toContain('I prefer Rust')
    await user.click(button('Добавить запись'))
    const field = () => screen.getByLabelText('Текст записи') as HTMLInputElement
    expect((button('Сохранить') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(field(),{target:{value:'duplicate'}})
    await user.click(button('Сохранить'))
    await screen.findByText('Такая запись уже есть.')
    expect(field().value).toBe('duplicate')
    fireEvent.change(field(),{target:{value:'Пиши кратко'}})
    await user.click(button('Сохранить'))
    await user.click(button('Изменить запись «Пиши кратко»'))
    fireEvent.change(field(),{target:{value:'Краткие ответы'}})
    book = {...book,version:'99',entries:book.entries.filter(e=>e.id!=='new')}
    await user.click(button('Сохранить'))
    expect(field().value).toBe('Краткие ответы')
    await user.click(button('Сохранить отдельно'))
    await user.click(button('Удалить запись «Краткие ответы»'))
    await user.click(button('Удалить'))
    expect(book.entries).toHaveLength(1)
    await user.click(button('Очистить память'))
    await user.click(button('Отмена'))
    expect(book.entries).toHaveLength(1)
    await user.click(button('Очистить память'))
    await user.click(button('Удалить'))
    expect(book.entries).toEqual([])
    await user.click(button('Готово'))
  }, 20000)

  it('restores the selected theme independently of the current chat', async () => {
    const user = userEvent.setup()
    const first = render(<App />)
    expect(document.documentElement.dataset.theme).toBe('standard')
    await user.click(await screen.findByLabelText('Настройки'))
    await user.click(screen.getByText('Кастомизация'))
    // Customization is a lazy chunk. Wait for the panel on a cold CI worker.
    await screen.findByText('Оформление', {}, { timeout: 4000 })
    for (const [label, id] of [['Codex', 'codex'], ['Claude Code', 'claude']] as const) {
      await user.click(await screen.findByRole('button', { name: label }))
      expect(document.documentElement.dataset.theme).toBe(id)
      expect(localStorage.getItem('theme')).toBe(id)
    }
    first.unmount()
    vi.mocked(invoke).mockResolvedValueOnce(seed())
    render(<App />)
    await screen.findByText('Чем могу помочь?')
    expect(document.documentElement.dataset.theme).toBe('claude')
  })

  // This scenario mounts the full app twice and exercises both theme dialogs.
  it('previews, cancels and persists a custom theme with its own identity', { timeout: 20_000 }, async () => {
    localStorage.setItem('theme', 'codex')
    const user = userEvent.setup()
    const first = render(<App />)
    const root = document.documentElement
    const click = async (name: string) => user.click(await screen.findByRole('button', { name }))
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    await click('Настройки')
    await click('Кастомизация')
    await click('Создать тему')
    fill('Акцент', '#9e83ff')
    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(document.querySelector<HTMLElement>('.theme-sample')!.style.getPropertyValue('--accent')).toBe('#9e83ff')
    await click('Развернуть предпросмотр')
    const preview = screen.getByRole('dialog', { name: 'Предпросмотр темы' })
    expect(within(preview).getByRole('img').style.getPropertyValue('--accent')).toBe('#9e83ff')
    expect(root.style.getPropertyValue('--accent')).toBe('')
    await click('Закрыть предпросмотр')
    fireEvent(preview, new Event('close'))
    expect(screen.getByLabelText<HTMLInputElement>('Акцент').value).toBe('#9e83ff')
    await click('Отмена')
    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(root.dataset.theme).toBe('codex')
    await click('Создать тему')
    fill('Название темы', 'Codex')
    expect(screen.getByText('Это название уже занято.')).toBeDefined()
    fill('Название темы', 'Сирень')
    fill('Акцент', '9e83ff')
    await click('Сохранить тему')
    await click('Готово')
    first.unmount()
    vi.mocked(invoke).mockResolvedValueOnce(seed())
    render(<App />)
    expect(root.dataset.theme).toBe('codex')
    expect(root.style.getPropertyValue('--accent')).toBe('#9e83ff')
    await click('Настройки')
    await click('Кастомизация')
    await click('Изменить Сирень')
    fill('Название темы', 'Сумерки')
    await click('Сохранить')
    await click('Удалить Сумерки')
    await click('Удалить')
    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(root.dataset.theme).toBe('codex')
    expect(screen.queryByText('Сумерки')).toBeNull()
  })

  it('opens a recent chat from another project and searches with a collapsed sidebar', async () => {
    const user = userEvent.setup()
    const state = seed()
    state.chats[0]!.title = 'План'
    state.chats[1]!.title = 'Проработка идеи'
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(state)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Проработка идеи' }))
    expect(useWorkspace.getState().projectId).toBe('forma')
    expect(document.querySelectorAll('.thread.current')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Скрыть панель' }))
    await user.keyboard('{Control>}k{/Control}')
    const search = screen.getByRole('textbox', { name: 'Поиск чатов' })
    expect(document.activeElement).toBe(search)
    await user.type(search, 'atlas')
    expect(screen.queryByRole('button', { name: 'Проработка идеи' })).toBeNull()
    await user.click(screen.getByTitle('Atlas / План'))
    expect(useWorkspace.getState().chatId).toBe('atlas')
  })

  it('keeps the active model, reasoning level and draft scoped to their chat', async () => {
    const user = userEvent.setup()
    const state = seed()
    useWorkspace.getState().select('atlas', 'atlas')
    state.chats.push({ ...state.chats[0]!, id: 'sibling', title: 'Второй чат' })
    const models = [
      { id: 'one', label: 'One', default: true, efforts: ['low'], preferred: 'low' },
      { id: 'two', label: 'Two', default: false, efforts: ['medium', 'high'], preferred: 'medium' },
    ]
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'inspect_profile') return { models, ready: true, identity: args.profile, version: '1',
        user: 'studio', plan: 'Pro', windows: [] }
      if (cmd === 'apply_change') {
        const { type, id, model, effort } = args.change
        if (type !== 'setModel' || id !== 'atlas') throw Error('Unexpected change')
        state.chats = state.chats.map(c => c.id === id ? { ...c, model, effort } : c)
        return { ...state }
      }
      throw Error('Unexpected IPC')
    }) as typeof invoke)
    render(<App />)
    await screen.findByText('One')
    expect(useWorkspace.getState().chatId).toBe('atlas')
    await user.type(screen.getByLabelText('Сообщение'), 'черновик')
    await user.click(screen.getByLabelText('Выбрать модель'))
    await user.click(screen.getByRole('button', { name: 'Модели аккаунта' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'One' }))
    await user.keyboard('{ArrowDown}{Enter}')
    expect(invoke).toHaveBeenLastCalledWith('apply_change', {
      revision: 3, change: { type: 'setModel', id: 'atlas', model: 'two', effort: 'medium' },
    })
    expect(screen.getByRole('button', { name: 'Two' }).getAttribute('aria-pressed')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Уровень рассуждения' }))
    const slider = screen.getByRole('slider', { name: 'Уровень рассуждения' })
    expect(slider.getAttribute('max')).toBe('1')
    fireEvent.change(slider, { target: { value: '1' } })
    await waitFor(() => expect(state.chats[0]!.effort).toBe('high'))
    expect(screen.getByRole('slider', { name: 'Уровень рассуждения' })).toBe(slider)
    await user.click(screen.getByLabelText('Вернуть уровень по умолчанию'))
    await waitFor(() => expect(state.chats[0]!.effort).toBe('medium'))
    expect(slider.getAttribute('aria-valuetext')).toBe('Средний')
    await user.click(screen.getByLabelText('Настройки'))
    expect(screen.queryByRole('slider', { name: 'Уровень рассуждения' })).toBeNull()
    await user.click(screen.getByLabelText('Использовать классический выбор модели'))
    await user.click(screen.getByText('Готово'))
    expect(JSON.parse(localStorage.getItem('daily-settings')!).classicPicker).toBe(true)
    await user.click(screen.getByLabelText('Выбрать модель'))
    await user.click(screen.getByRole('button', { name: /Рассуждение/ }))
    await user.click(screen.getByRole('button', { name: 'Высокий' }))
    expect(screen.getByRole('button', { name: 'Высокий' }).getAttribute('aria-pressed')).toBe('true')
    await user.click(screen.getAllByTitle('Atlas / Второй чат')[0]!)
    expect(screen.getByText('One')).toBeDefined()
    expect(screen.queryByDisplayValue('черновик')).toBeNull()
    await user.click(screen.getByTitle('Atlas / Новый чат'))
    expect(screen.getByText('Two')).toBeDefined()
    expect(screen.getByText('Высокий')).toBeDefined()
    expect(screen.getByDisplayValue('черновик')).toBeDefined()
  })

  it('formats answers and code without loading remote images or active content', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(navigator.clipboard, 'writeText')
    const { container } = render(<Answer text={[
      '## Ответ', '', '**Список**', '', '```ts', 'const a = 1', '```', '',
      '![пиксель](https://example.org/a.png) [клик](javascript:alert)', '<script>alert(1)</script>',
    ].join('\n')} />)
    expect(screen.getByRole('heading', { name: 'Ответ' })).toBeDefined()
    expect(container.querySelector('img,script,a')).toBeNull()
    expect(container.querySelector('strong')?.textContent).toBe('Список')
    await user.click(screen.getByRole('button', { name: 'Копировать код' }))
    expect(copy).toHaveBeenCalledWith('const a = 1\n')
  })

  it('resizes the sidebar by keyboard, clamps it and resets to theme defaults', async () => {
    const user = userEvent.setup()
    render(<App />)
    const handle = await screen.findByRole('separator', { name: 'Ширина боковой панели' })
    handle.setPointerCapture = vi.fn()
    handle.focus()
    await user.keyboard('{End}')
    expect(localStorage.getItem('sidebar-width')).toBe('488')
    await user.keyboard('{Home}')
    expect(localStorage.getItem('sidebar-width')).toBe('204')
    await user.dblClick(handle)
    expect(localStorage.getItem('sidebar-width')).toBeNull()
  })

  it('previews the sidebar width without reflowing chats until the active pointer is released', async () => {
    render(<App />)
    const handle = await screen.findByRole('separator', { name: 'Ширина боковой панели' })
    handle.setPointerCapture = vi.fn()
    const layout = handle.parentElement!
    fireEvent.keyDown(handle, { key: 'Home' })
    layout.style.gridTemplateColumns = '204px 820px'
    const down = {pointerId:5,isPrimary:true,button:0,clientX:204}
    fireEvent.pointerDown(handle, down)
    fireEvent.pointerMove(handle, {...down, clientX:294})
    expect(handle.style.transform).toBe('translateX(90px)')
    expect(layout.style.getPropertyValue('--side-width')).toBe('204px')
    expect(localStorage.getItem('sidebar-width')).toBe('204')
    fireEvent.pointerUp(handle, {...down, pointerId:6})
    expect(handle.dataset.width).toBe('294')
    fireEvent.pointerCancel(handle, down)
    expect(handle.style.transform).toBe('')
    expect(handle.dataset.width).toBeUndefined()
    fireEvent.pointerDown(handle, down)
    fireEvent.pointerMove(handle, {...down, clientX:900})
    expect(handle.dataset.width).toBe('488')
    fireEvent.pointerUp(handle, {...down, clientX:310})
    expect(handle.style.transform).toBe('')
    expect(layout.style.getPropertyValue('--side-width')).toBe('310px')
    expect(localStorage.getItem('sidebar-width')).toBe('310')
  })

  it('only offers allowed profiles and confirms pausing an existing pin', async () => {
    const user = userEvent.setup()
    const off = seed()
    off.profiles[0]!.enabled = false
    vi.mocked(invoke).mockImplementation(async cmd => cmd === 'apply_change' ? off : [])
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(await screen.findByRole('button', { name: 'Forma' }))
    expect(screen.queryByRole('button', { name: 'Закрепить Личный' })).toBeNull()
    await user.click(screen.getByRole('switch', { name: 'Студия в пуле' }))
    expect(screen.getByText('Закрепление приостановится')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Выключить' }))
    expect(invoke).toHaveBeenLastCalledWith('apply_change', { revision: 3, change: { type: 'pool', profile: 'a', enabled: false } })
    expect(await screen.findByText('Приостановлен')).toBeDefined()
    expect(screen.getByText(/Нет доступных аккаунтов/)).toBeDefined()
  })

  it('explicit empty access is distinct from allowing every profile', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockResolvedValueOnce(seed())
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Доступ' }))
    await user.click(screen.getByLabelText('Только выбранные'))
    expect(screen.getByText(/закрыт для всех/)).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(invoke).toHaveBeenLastCalledWith('apply_change', {
      revision: 3, change: { type: 'access', project: 'atlas', restricted: true, allowed: [], blocked: [] },
    })
  })

  it('keeps unsaved notes open when the native revision check fails', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockRejectedValueOnce('Обновите список.')
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Заметка проекта' }))
    const field = screen.getByLabelText('Текст заметки') as HTMLTextAreaElement
    await user.type(field, 'Следующий шаг')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(field.value).toBe('Следующий шаг')
  })

  it('reads history for the selected project only', async () => {
    const state = seed()
    state.chats[0]!.turns = 1
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(state).mockResolvedValueOnce([
      { id: 5, text: 'Тест', profile: 'a', context: '', answer: 'Только Atlas', state: 'done', created: 1 },
    ])
    const user = userEvent.setup()
    render(<App />)

    await screen.findByText('Только Atlas')
    expect(invoke).toHaveBeenLastCalledWith('history', { chat: 'atlas' })
    await user.click(screen.getByRole('button', { name: 'Forma' }))
    await waitFor(() => expect(screen.queryByText('Только Atlas')).toBeNull())
    expect(screen.getByText('Чем могу помочь?')).toBeDefined()
  })
})

it('shows remaining quota, streams a reply and drops shared context when switching profiles', async () => {
  const user = userEvent.setup()
  vi.mocked(isTauri).mockReturnValue(true)
  const state = seed()
  state.projects[0]!.note = 'Private note'
  let resolve!: () => void
  const pending = new Promise<void>(done => { resolve = done })
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'approve_context') return 'approved-token'
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }], ready: true, version: '1', identity: args.profile, user: 'user-' + args.profile, space: '', plan: 'Pro',
      windows: [{ label: 'Неделя', left: 67, reset: null }],
    }
    if (cmd === 'choose_profile') return [state, { models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }], ready: true, identity: args.choice.profile, user: 'user-b', plan: 'Pro', space: '', version: '1', windows: [] }]
    if (cmd === 'send_message') {
      args.stream.onmessage('partial')
      return pending
    }
    if (cmd === 'cancel_turn') resolve()
  }) as typeof invoke)
  render(<App />)
  await screen.findAllByText('67%')

  await user.click(screen.getByRole('button', { name: 'Контекст' }))
  await user.click(screen.getByRole('checkbox', { name: 'Заметка проекта' }))
  await user.click(screen.getByRole('button', { name: 'Применить' }))
  expect(screen.queryByDisplayValue('Private note')).toBeNull()
  expect(screen.getByText('Переданный контекст')).toBeDefined()
  await user.selectOptions(screen.getByLabelText('Получатель'), 'b')
  await user.click(screen.getByRole('button', { name: 'Перейти' }))
  expect(screen.queryByDisplayValue('Private note')).toBeNull()
  await user.type(screen.getByLabelText('Сообщение'), 'hello{Enter}')
  await screen.findByText('partial')
  expect(invoke).toHaveBeenCalledWith('send_message', expect.objectContaining({
    request: expect.objectContaining({ profile: 'b', identity: 'b', context: '', text: 'hello', project: 'atlas' }),
  }))
  await user.keyboard('{Control>}k{/Control}{Escape}')
  expect(invoke).not.toHaveBeenCalledWith('cancel_turn', expect.anything())
  expect(document.activeElement).toBe(screen.getByLabelText('Сообщение'))
  await user.keyboard('{Escape}')
  await screen.findByRole('button', { name: 'Отправить' })
  expect(invoke).toHaveBeenCalledWith('cancel_turn', expect.objectContaining({ operation: expect.any(String) }))
})

it('passes the complete chat to a new recipient in one user-initiated request', async () => {
  const state = seed()
  state.chats[0]!.turns = 2
  state.projects[0]!.note = 'Private notes'
  const first = 'start ' + '文🙂'.repeat(10000) + ' end'
  const expected = 'Вы: One\nОтвет: ' + first + '\n\nВы: Two\nОтвет: Done'
  const status = (id: string) => ({
    models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
    ready: true, version: '1', identity: id, user: id, space: '', plan: 'Pro', windows: [],
  })
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return status(args.profile)
    if (cmd === 'history') return [
      { id: 1, profile: 'a', text: 'One', answer: first, state: 'done', context: 'earlier private attachment' },
      { id: 2, profile: 'a', text: 'Two', answer: 'Done', state: 'done', cursor: 'a' },
    ]
    if (cmd === 'choose_profile') return [state, status(args.choice.profile)]
    if (cmd === 'approve_context') return 'grant'
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Done')
  fireEvent.change(screen.getByLabelText('Получатель'), { target: { value: 'b' } })
  expect((await screen.findByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value).toBe(expected)
  fireEvent.click(screen.getByText('Перейти с контекстом'))
  await screen.findByText('Переданный контекст')
  const sends = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd.startsWith('send_'))
  expect(sends()).toHaveLength(0)
  expect(invoke).toHaveBeenCalledWith('approve_context', { review: expect.objectContaining({
    context: expected, shared: [1, 2].map(id => ({ id, shortened: false })),
  }) })
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Continue' } })
  fireEvent.click(screen.getByLabelText('Отправить'))
  await waitFor(() => expect(sends()).toHaveLength(1))
  expect(sends()[0]![1]).toMatchObject({ request: { context: expected, text: 'Continue', profile: 'b', approval: 'grant' } })
})

it('only loads the requested file edit, renders code as text and handles expired previews', async () => {
  vi.mocked(invoke).mockReset().mockResolvedValueOnce('@@ -1 +1 @@\n-old\n+<img src="test">\n').mockResolvedValueOnce(null)
  const change = { id: 'one', added: 1, removed: 1, truncated: true }
  const action = { id: 'step1', kind: 'write', status: 'done', detail: 'src/one.ts', change } as const
  const { container } = render(<FileChanges steps={[action, { ...action, id: 'step2', detail: 'two.ts', change: { ...change, id: 'two' } },
    { ...action, id: 'step3', status: 'failed' }]} />)
  fireEvent.click(screen.getByText('Правки файлов · 2'))
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('src/one.ts'))
  await screen.findByText('+<img src="test">')
  expect(container.querySelector('img')).toBeNull()
  expect(invoke).toHaveBeenCalledWith('preview_change', { id: 'one' })
  expect(screen.getByText('Показано начало большой правки.')).toBeTruthy()
  fireEvent.click(screen.getByText('two.ts'))
  await screen.findByText(/Предпросмотр недоступен/)
  expect(screen.queryByText('-old')).toBeNull()
})

it('shows only this login’s receipts and approves source IDs for unedited excerpts only', async () => {
  const state = seed()
  state.chats[0]!.turns = 4
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }],
      ready: true, version: '1', identity: args.profile, user: args.profile, space: '', plan: 'Pro', windows: [],
    }
    if (cmd === 'history') return [
      { id: 1, profile: 'b', text: 'initial', answer: 'one', state: 'done' },
      { id: 2, profile: 'a', cursor: 'other', text: 'prior login', answer: 'two', state: 'done',
        contextInfo: { shared: [{ id: 1, shortened: false }], window: [85, 100] } },
      { id: 3, profile: 'a', cursor: 'a', text: 'own', answer: 'three', state: 'done',
        contextInfo: { shared: [{ id: 1, shortened: true }], window: [124, 500] } },
      { id: 4, profile: 'b', text: 'recent', answer: 'x'.repeat(25000), state: 'done' },
    ]
    if (cmd === 'approve_context') return 'grant'
  }) as typeof invoke)
  render(<App />)
  expect((await screen.findByRole('meter')).getAttribute('aria-valuenow')).toBe('25')
  fireEvent.click(screen.getByLabelText('Контекст'))
  await screen.findByText('Передан фрагмент')
  expect(screen.queryByText('Передано полностью')).toBeNull()
  const preview = screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(preview.value).toBe('Вы: recent\nОтвет: ' + 'x'.repeat(25000))
  expect(screen.getByText(/Текст может не поместиться/)).toBeTruthy()
  expect((screen.getByText('Применить') as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(screen.getByText('Память чата по аккаунтам'))
  expect(screen.getByText('Фрагменты · 1')).toBeTruthy()
  expect(screen.getByText('Не передано · 2')).toBeTruthy()
  const toggle = screen.getByLabelText('Сократить на устройстве до 24 000 знаков')
  fireEvent.click(toggle)
  expect(preview.value).toContain('[…]')
  expect(preview.value).not.toContain('initial')
  expect(preview.value.length).toBeLessThanOrEqual(24000)
  fireEvent.click(screen.getByText('Применить'))
  fireEvent.click(await screen.findByText('Переданный контекст'))
  expect(invoke).toHaveBeenCalledWith('approve_context', { review: expect.objectContaining({ shared: [{ id: 4, shortened: true }] }) })
  fireEvent.change(screen.getByLabelText('Предпросмотр контекста'), { target: { value: 'x'.repeat(512001) } })
  expect((screen.getByText('Применить') as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/Сверх лимита · 1 зн/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Предпросмотр контекста'), { target: { value: 'edited' } })
  fireEvent.click(screen.getByText('Применить'))
  await screen.findByText('Переданный контекст')
  expect(invoke).toHaveBeenCalledWith('approve_context', { review: expect.objectContaining({ context: 'edited', shared: [] }) })
})

it('selects only context missing from the recipient session, including previously skipped exchanges', async () => {
  const state = seed()
  state.projects[0]!.note = 'Known note'
  const rows = [
    { id: 1, profile: 'b', text: 'full', answer: 'one', state: 'done' },
    { id: 2, profile: 'b', text: 'excerpt', answer: 'two', state: 'done' },
    { id: 3, profile: 'b', text: 'skipped', answer: 'three', state: 'done' },
    { id: 4, profile: 'a', text: 'old login', answer: 'four', state: 'done', cursor: 'other',
      contextInfo: { turns: [4], shared: [{ id: 3, shortened: false }], window: null } },
    { id: 5, profile: 'a', text: 'earlier', answer: 'five', state: 'done', context: 'Known note\n\nMore text' },
    { id: 6, profile: 'a', text: 'current', answer: 'six', state: 'done', cursor: 'a',
      contextInfo: { turns: [5, 6], shared: [{ id: 1, shortened: false }, { id: 2, shortened: true }], window: null } },
    { id: 7, profile: 'b', text: 'partial', answer: 'seven', state: 'stopped' },
    { id: 8, profile: 'b', text: 'recent', answer: 'eight', state: 'done' },
  ]
  state.chats[0]!.turns = rows.length
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [],
    }
    if (cmd === 'history') return rows
    if (cmd === 'approve_context') return 'grant'
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('eight')
  fireEvent.click(screen.getByLabelText('Контекст'))
  const preview = screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  const all = screen.getByRole('button', { name: 'Выбрать всё' })
  const fresh = screen.getByLabelText('Начать новую сессию')
  expect(preview.value).toBe('Вы: recent\nОтвет: eight')
  fireEvent.click(fresh)
  fireEvent.click(screen.getByText('Снять выбор'))
  fireEvent.click(all)
  expect(preview.value).toContain('Known note')
  for (const row of rows) expect(preview.value).toContain(row.text)

  fireEvent.click(fresh)
  fireEvent.click(screen.getByText('Передано полностью'))
  expect(preview.value).toContain('Вы: full')
  fireEvent.change(preview, { target: { value: 'manual edit' } })
  fireEvent.click(all)
  expect(preview.value).toBe([
    'Вы: skipped\nОтвет: three', 'Вы: old login\nОтвет: four',
    'Прерванный запрос: partial\nЧасть ответа: seven', 'Вы: recent\nОтвет: eight',
  ].join('\n\n'))
  expect(invoke).not.toHaveBeenCalledWith('approve_context', expect.anything())
  fireEvent.click(screen.getByText('Применить'))
  await screen.findByText('Переданный контекст')
  expect(invoke).toHaveBeenCalledWith('approve_context', { review: expect.objectContaining({
    fresh: false, shared: [3, 4, 7, 8].map(id => ({ id, shortened: false })),
  }) })
})

it('moves the editor on a confirmed switch and only proposes completed turns newer than the target cursor', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.chats[0]!.turns = 3
  const status = (id: string) => ({
    models: [{ id: 'm', label: 'Model', default: true, efforts: ['low'], preferred: 'low' }], ready: true, version: '1', identity: id, user: 'user-' + id, space: '', plan: 'Pro',
    windows: [],
  })
  let reject = true
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'approve_context') return 'approved-token'
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return status(args.profile)
    if (cmd === 'history') return [
      { id: 1, profile: 'a', cursor: 'a', text: 'first', answer: 'redact me', state: 'done' },
      { id: 2, profile: 'a', text: 'partial', answer: 'interrupted', state: 'stopped' },
      { id: 3, profile: 'b', text: 'last', answer: 'handoff', state: 'done' },
    ]
    if (cmd === 'choose_profile') {
      if (reject) throw 'Смена входа'
      return [state, status(args.choice.profile)]
    }
    throw new Error('Unexpected send')
  }) as typeof invoke)
  render(<App />)

  await screen.findByText('handoff')
  const input = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
  const picker = screen.getByLabelText('Получатель') as HTMLSelectElement
  await user.type(input, 'draft A')
  await user.selectOptions(picker, 'b')
  const preview = () => (screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value
  expect(preview()).toContain('redact me')
  expect(preview()).not.toContain('interrupted')
  await user.click(screen.getByText('Перейти с контекстом'))
  await screen.findByText('Смена входа', { selector: 'dialog p' })
  expect(picker.value).toBe('a')
  expect(input.value).toBe('draft A')
  reject = false
  await user.clear(screen.getByLabelText('Предпросмотр контекста'))
  await user.type(screen.getByLabelText('Предпросмотр контекста'), 'approved')
  await user.click(screen.getByText('Перейти с контекстом'))
  expect(picker.value).toBe('b')
  expect(input.value).toBe('draft A')
  expect(screen.queryByDisplayValue('approved')).toBeNull()
  expect(screen.getByText('Переданный контекст')).toBeDefined()
  expect(screen.getAllByText('Аккаунт изменён с «Студия» на «Личный».').length).toBeGreaterThan(0)
  await user.click(screen.getByText('Переданный контекст'))
  expect(preview()).toBe('approved')
  await user.click(screen.getByLabelText('Закрыть'))
  await user.clear(input)
  await user.type(input, 'draft B')
  await user.click(screen.getByText('Вернуться'))
  expect(preview()).toContain('handoff')
  expect(preview()).not.toContain('redact me')
  await user.click(screen.getByText('Без контекста'))
  expect(picker.value).toBe('a')
  expect(input.value).toBe('draft B')
  expect(screen.queryByDisplayValue('approved')).toBeNull()
  await user.click(screen.getByText('Forma'))
  expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('')
  expect(screen.queryByText('Вернуться')).toBeNull()
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message')).toBe(false)
})

it('counts local calendar days across a year boundary', () => {
  const date = new Date(2026, 11, 31, 23, 58)
  expect(until('2026-12-30', date)).toBe('Уточнить дату')
  expect(until('2026-12-31', date)).toBe('Сегодня')
  expect(until('2027-01-01', date)).toBe('Завтра')
  expect(until('2027-01-02', date)).toBe('Через 2 дня')
  expect(until('2027-01-11', date)).toBe('Через 11 дней')
  expect(until('2027-01-21', date)).toBe('Через 21 день')
})

it('picks the next model and effort during a reply without changing the active turn or its follow-ups', async () => {
  const state = seed()
  const sent: { model: string, effort: string }[] = []
  let finish!: () => void
  const models = [
    { id: 'm', label: 'Vision', default: true, efforts: ['low', 'high'], preferred: 'low', images: true },
    { id: 'n', label: 'Text', efforts: ['low', 'high'], preferred: 'low', images: false },
  ]
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return { models, ready: true, version: '1',
      identity: args.profile, user: 'user', plan: 'Pro', windows: [] }
    if (cmd === 'send_message') {
      sent.push(args.request.generation)
      args.stream.onmessage({ kind: 'accepted' })
      return new Promise<void>(resolve => { finish = resolve })
    }
    if (cmd === 'apply_change') {
      const { id, model, effort } = args.change
      state.chats = state.chats.map(c => c.id === id ? { ...c, model, effort } : c)
      return { ...state, revision: ++state.revision }
    }
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Vision')
  const field = screen.getByLabelText('Сообщение')
  const enter = (value: string) => {
    fireEvent.change(field, { target: { value } })
    fireEvent.keyDown(field, { key: 'Enter' })
  }
  enter('First')
  await screen.findByLabelText('Остановить')
  fireEvent.click(screen.getByLabelText('Выбрать модель'))
  expect(screen.getByText('Для следующего запроса')).toBeDefined()
  fireEvent.click(screen.getByLabelText('Модели аккаунта'))
  fireEvent.click(screen.getByRole('button', { name: 'Text' }))
  await waitFor(() => expect(useWorkspace.getState().busy).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Уровень рассуждения' }))
  fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } })
  await waitFor(() => expect(useWorkspace.getState().busy).toBe(false))
  expect(screen.getByText('Для следующего запроса')).toBeDefined()
  expect(useStreams.getState().jobs.atlas?.model).toBe('m')
  fireEvent.pointerDown(field)
  enter('Clarify')
  await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(''))
  expect(invoke).toHaveBeenCalledWith('steer_turn', { message: expect.objectContaining({ text: 'Clarify' }) })
  expect(sent).toEqual([{ model: 'm', effort: 'low' }])
  await act(async () => { finish() })
  await waitFor(() => expect(screen.queryByLabelText('Остановить')).toBeNull())
  enter('Second')
  expect(sent[1]).toEqual({ model: 'n', effort: 'high' })
  await act(async () => { finish() })
})

it('sends an in-flight follow-up once, waits for confirmation and retains a rejected draft', async () => {
  const state = seed()
  let finish!: () => void
  let confirm!: () => void
  let operation = ''
  let count = 0
  let probeFailed = false
  let emit!: (event: unknown) => void
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile' && probeFailed && args.profile === 'a') throw 'Codex quota check timed out.'
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile + '-login', user: 'user', plan: 'Pro', windows: [],
    }
    if (cmd === 'send_message') {
      operation = args.request.operation
      emit = args.stream.onmessage
      emit({ kind: 'accepted' })
      emit({ kind: 'commentary', value: 'Before follow-up' })
      return new Promise<void>(resolve => { finish = resolve })
    }
    if (cmd === 'steer_turn') {
      if (++count === 1) return new Promise<void>(resolve => { confirm = resolve })
      throw 'Follow-up rejected'
    }
    if (cmd === 'cancel_turn') finish()
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Model')
  const field = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
  const enter = (value: string) => {
    fireEvent.change(field, { target: { value } })
    fireEvent.keyDown(field, { key: 'Enter' })
  }
  enter('First message')
  await screen.findByLabelText('Остановить')
  probeFailed = true
  fireEvent.click(screen.getByLabelText('Обновить список'))
  await screen.findByText('Истекло время проверки лимитов Codex.')
  expect(field.disabled).toBe(false)
  fireEvent.paste(field, { clipboardData: { files: [new File(['body'], 'extra.txt')] } })
  await screen.findByText('extra.txt')
  enter('Also check this')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(count).toBe(1)
  expect(field.readOnly).toBe(true)
  expect(field.value).toBe('Also check this')
  expect(invoke).toHaveBeenCalledWith('steer_turn', { message: {
    chat: 'atlas', profile: 'a', identity: 'a-login', operation, text: 'Also check this', afterStep: 1,
    attachments: [{ kind: 'document', name: 'extra.txt', text: 'body' }],
  } })
  await act(async () => {
    emit({ kind: 'commentary', value: 'During acknowledgement' })
    confirm()
  })
  await screen.findByText('Also check this')
  act(() => emit({ kind: 'action', value: { id: 'tool', kind: 'read', status: 'done', detail: 'after.md' } }))
  const order = Array.from(document.querySelectorAll('.step-list > *'), node => node.textContent)
  expect(order[0]).toBe('Before follow-up')
  expect(order[1]).toContain('Also check this')
  expect(order[2]).toBe('During acknowledgement')
  expect(order[3]).toContain('after.md')
  expect(field.value).toBe('')
  fireEvent.change(field, { target: { value: 'Keep this draft' } })
  fireEvent.click(screen.getByLabelText('Отправить'))
  await screen.findByText('Follow-up rejected')
  expect(field.readOnly).toBe(false)
  expect(field.value).toBe('Keep this draft')
  fireEvent.click(screen.getByLabelText('Остановить'))
  await waitFor(() => expect(screen.queryByLabelText('Остановить')).toBeNull())
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'send_message')).toHaveLength(1)
  expect(invoke).toHaveBeenCalledWith('cancel_turn', { operation })
  expect((screen.getByLabelText('Отправить') as HTMLButtonElement).disabled).toBe(true)
})

it('reviews the exact text for an independent profile and never injects the result automatically', async () => {
  const state = seed()
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models:[{id:args.profile,label:'Model ' + args.profile,default:true,efforts:['low','high'],preferred:'low'}],
      ready:true,identity:'login-' + args.profile,version:'1',user:'test',plan:'Pro',windows:[],
    }
    if (cmd === 'approve_consultation') return 'separate-grant'
    if (cmd === 'consult') return 'Independent finding'
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Model a')
  fireEvent.change(screen.getByLabelText('Сообщение'), {target:{value:'private draft'}})
  fireEvent.click(await screen.findByLabelText('Оркестратор'))
  fireEvent.click(await screen.findByText('Спросить другой аккаунт отдельно'))
  const panel = within(screen.getByRole('dialog',{name:'Независимые субагенты'}))
  fireEvent.change(panel.getAllByRole('combobox')[0]!, {target:{value:'b'}})
  fireEvent.change(panel.getByLabelText('Уровень рассуждения'), {target:{value:'high'}})
  fireEvent.change(panel.getByLabelText('Задача субагента'), {target:{value:'Review'}})
  fireEvent.change(panel.getByLabelText('Предпросмотр контекста'), {target:{value:'Only this'}})
  fireEvent.click(panel.getByText('Проверить задачу'))
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'consult')).toBe(false)
  fireEvent.click(panel.getByText('Отправить в «Личный»'))
  await panel.findByText('Independent finding')
  expect(invoke).toHaveBeenCalledWith('consult', expect.objectContaining({request:expect.objectContaining({
    text:'Review',context:'Only this',profile:'b',identity:'login-b',approval:'separate-grant',
    generation:{model:'b',effort:'high'},fresh:true,
  })}))
  fireEvent.click(panel.getByText('Проверить для «Студия»'))
  expect((screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value).toContain('Independent finding')
  expect(screen.getByDisplayValue('private draft')).toBeDefined()
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['send_message','approve_context','choose_profile'].includes(cmd))).toBe(false)
})

it('keeps unsent text and previous approval separate after a failed connection check', async () => {
  const state = seed()
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models:[{id:'m',label:'Model',default:true,efforts:[],preferred:null}],
      ready:true,identity:'login-' + args.profile,version:'1',user:'test',plan:'Pro',windows:[],
    }
    if (cmd === 'approve_context') return 'grant-for-a'
    if (cmd === 'send_message') throw 'Preflight rejected'
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Model')
  const field = screen.getByLabelText('Сообщение')
  fireEvent.change(field, {target:{value:'my unsent text'}})
  fireEvent.click(screen.getByLabelText('Контекст'))
  fireEvent.change(screen.getByLabelText('Предпросмотр контекста'),{target:{value:'reviewed earlier'}})
  fireEvent.click(screen.getByText('Применить'))
  await screen.findByText('Переданный контекст')
  fireEvent.click(screen.getByRole('button',{name:'Отправить'}))
  await screen.findByText('Preflight rejected')
  expect((field as HTMLTextAreaElement).value).toBe('my unsent text')
  fireEvent.change(screen.getByLabelText('Получатель'), {target:{value:'b'}})
  const preview = await screen.findByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(preview.value).toBe('')
  expect(screen.queryByLabelText('Добавить текст черновика')).toBeNull()
  fireEvent.click(screen.getByLabelText('Добавить контекст неотправленного запроса'))
  expect(preview.value).toBe('reviewed earlier')
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'approve_context')).toHaveLength(1)
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'send_message')).toHaveLength(1)
})

it('offers a reviewed recovery to a second account when the first is exhausted, without moving the queue', async () => {
  const state = seed()
  state.draftScope = 'alternate'
  const chat = state.chats[0]!
  chat.recipient = { id:'a', identity:'login-a' }
  chat.turns = 1
  chat.interrupted = true
  const queueKey = 'pult.queue.v1:alternate'
  const queue = JSON.stringify([{chat:chat.id,project:chat.project,profile:'a',identity:'login-a',items:['next task']}])
  localStorage.setItem(queueKey,queue)
  const status = (id:string) => ({
    models:[{id:'m',label:'Model',default:true,efforts:[],preferred:null}],
    ready:id === 'b',version:'1',identity:'login-' + id,user:'test',plan:'Pro',windows:[],
  })
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return status(args.profile)
    if (cmd === 'choose_profile') return [state,status(args.choice.profile)]
    if (cmd === 'history') return [{
      id:8,profile:'a',text:'Task A',context:'earlier material',answer:'partial',error:'The connection to Codex was interrupted.',state:'failed',
      steps:[{id:'write',kind:'write',status:'done',detail:'changed.ts',change:{id:'temp',added:3,removed:1}}],
    }]
    if (cmd === 'approve_context') return 'approved'
  }) as typeof invoke)
  render(<App />)
  fireEvent.change(await screen.findByLabelText('Продолжить с другим аккаунтом'), {target:{value:'b'}})
  const preview = await screen.findByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(preview.value).toContain('Task A')
  expect(preview.value).toContain('partial')
  expect(preview.value).toContain('Причина · Соединение с Codex прервано.')
  expect(preview.value).toContain('changed.ts (+3 −1)')
  expect(preview.value).not.toContain('temp')
  fireEvent.click(screen.getByLabelText('Добавить сохранённые шаги и имена файлов'))
  expect(preview.value).not.toContain('changed.ts')
  expect(preview.value).not.toContain('earlier material')
  fireEvent.click(screen.getByLabelText('Добавить сохранённые шаги и имена файлов'))
  expect(preview.value).toContain('changed.ts (+3 −1)')
  expect(preview.value).not.toContain('earlier material')
  const expected = preview.value
  fireEvent.click(screen.getByText('Перейти с контекстом'))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('approve_context', {review:expect.objectContaining({
    context:expected,profile:'b',identity:'login-b',fresh:true,shared:[{id:8,shortened:false}],
  })}))
  expect(localStorage.getItem(queueKey)).toBe(queue)
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['send_message','start_agent'].includes(cmd))).toBe(false)
})

it('recovers the last interrupted request alone, keeping the next message and requiring approval', async () => {
  const state = seed()
  state.draftScope = 'restore'
  state.chats[0]!.turns = 2
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [],
    }
    if (cmd === 'history') return [
      { id: 1, profile: 'b', text: 'Previous question', answer: 'Unrelated', state: 'done' },
      { id: 2, profile: 'a', text: 'Interrupted question', answer: 'Partial response', state: 'stopped', error: 'Запрос был прерван.' },
    ]
    if (cmd === 'approve_context') return 'grant'
  }) as typeof invoke)
  render(<App />)
  const shortcut = await screen.findByText('Проверить прерванный запрос для «Студия»')
  await screen.findByText('Model')
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Keep my draft' } })
  fireEvent.click(shortcut)
  const preview = screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(preview.value).toContain('Interrupted question')
  expect(preview.value).toContain('Partial response')
  expect(preview.value).not.toContain('Unrelated')
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'approve_context')).toBe(false)
  fireEvent.click(screen.getByText('Применить'))
  await screen.findByText('Переданный контекст')
  expect(screen.getByDisplayValue('Keep my draft')).toBeDefined()
  expect(invoke).toHaveBeenCalledWith('approve_context', { review: expect.objectContaining({ fresh: true, shared: [{ id: 2, shortened: false }] }) })
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd.startsWith('send_'))).toBe(false)
})

it('reopens each chat with its own last sender even when the project pins another account', async () => {
  const state = seed()
  state.draftScope = 'accounts'
  state.projects[0]!.pinned = 'a'
  const chat = state.chats[0]!
  const sibling = { ...chat, id: 'sibling', title: 'Второй чат' }
  state.chats.push(sibling)
  chat.title = 'Первый чат'
  chat.turns = 1
  chat.recipient = { id: 'b', identity: 'login-b' }
  let login = 'login-b'
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'history') return [{ id: 1, profile: 'b', text: 'Question', answer: 'Answer', state: 'done' }]
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile === 'b' ? login : 'login-a', user: args.profile, plan: 'Pro', windows: [],
    }
  }) as typeof invoke)
  const picker = () => screen.getByLabelText('Получатель') as HTMLSelectElement
  const first = render(<App />)
  await screen.findByText('Answer')
  await screen.findByText('Model')
  expect(picker().value).toBe('b')
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Only for B' } })
  fireEvent.click(screen.getAllByTitle('Atlas / Второй чат')[0]!)
  expect(picker().value).toBe('a')
  expect(screen.queryByDisplayValue('Only for B')).toBeNull()
  fireEvent.click(screen.getAllByTitle('Atlas / Первый чат')[0]!)
  first.unmount()
  useWorkspace.setState({ data: null, projectId: '', chatId: '' })
  const second = render(<App />)
  await screen.findByDisplayValue('Only for B')
  expect(picker().value).toBe('b')
  second.unmount()
  login = 'other-login'
  useWorkspace.setState({ data: null, projectId: '', chatId: '' })
  render(<App />)
  await screen.findByText('Model')
  expect(picker().value).toBe('')
  expect(screen.queryByDisplayValue('Only for B')).toBeNull()
  expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).disabled).toBe(true)
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message' || cmd === 'choose_profile')).toBe(false)
})

it('keeps a confirmed switch before the first send until a newer turn is recorded', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.draftScope = 'switch'
  const status = (identity: string) => ({
    models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
    ready: true, version: '1', identity, user: identity, plan: 'Pro', windows: [],
  })
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return status(args.profile)
    if (cmd === 'choose_profile') return [state, status(args.choice.profile)]
    if (cmd === 'history') return [{ id: 1, profile: 'a', text: 'Question', answer: 'Answer', state: 'done' }]
  }) as typeof invoke)
  const first = render(<App />)
  await screen.findByText('Model')
  await user.selectOptions(screen.getByLabelText('Получатель'), 'b')
  await user.click(screen.getByRole('button', { name: 'Перейти' }))
  first.unmount()
  useWorkspace.setState({ data: null, projectId: '', chatId: '' })
  const second = render(<App />)
  await screen.findByText('Model')
  expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('b')
  second.unmount()
  state.chats[0]!.turns = 1
  state.chats[0]!.recipient = { id: 'a', identity: 'a' }
  useWorkspace.setState({ data: null, projectId: '', chatId: '' })
  render(<App />)
  await screen.findByText('Answer')
  expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('a')
})

it('restores a project draft on restart but hides it from a different login', async () => {
  const state = seed()
  state.draftScope = 'projects'
  let identity = 'first'
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity, user: 'user', plan: 'Pro', windows: [],
    }
  }) as typeof invoke)
  const first = render(<App />)
  await screen.findByText('Model')
  fireEvent.click(screen.getByText('Forma'))
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'From Forma' } })
  first.unmount()
  useWorkspace.setState({ data: null, projectId: '', chatId: '' })
  const second = render(<App />)
  await screen.findByDisplayValue('From Forma')
  expect(screen.getByText('Текст черновика восстановлен. Перед отправкой проверьте файлы и контекст.')).toBeDefined()
  expect(useWorkspace.getState().projectId).toBe('forma')
  second.unmount()
  identity = 'other'
  useWorkspace.setState({ data: null, projectId: '', chatId: '' })
  render(<App />)
  await screen.findByText('Model')
  expect(screen.queryByDisplayValue('From Forma')).toBeNull()
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd.startsWith('send_'))).toBe(false)
})

it('reopens a verified local draft once and protects it during update and restore', async () => {
  const state = seed()
  state.draftScope = 'native'
  state.profiles.unshift({ ...state.profiles[0]!, id: 'codex', name: 'Codex' })
  const metadata = { id: 'n', title: 'Local note', folder: 'Demo', archived: false }
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [],
    }
    if (cmd === 'list_codex_threads') return { data: [metadata] }
    if (cmd === 'read_codex_thread') return { metadata, head: 't1', data: [{ user: true, text: 'Native history' }] }
    if (cmd === 'check_update') return { version: '0.23.0', blocked: null }
    if (cmd === 'list_backups') return [{ id: 'copy', created: 1710000000000, bytes: 1024 }]
  }) as typeof invoke)
  const first = render(<App />)
  await screen.findByText('Model')
  fireEvent.click(screen.getByText('Локальные чаты Codex'))
  fireEvent.click(await screen.findByText('Local note'))
  await screen.findByText('Native history')
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Native draft' } })
  first.unmount()
  useWorkspace.setState({ data: null, projectId: '', chatId: '' })
  render(<App />)
  await screen.findByDisplayValue('Native draft')
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'read_codex_thread')).toHaveLength(2)
  fireEvent.click(screen.getByLabelText('Вернуться к чатам Pult'))
  fireEvent.click(screen.getByLabelText('Настройки'))
  fireEvent.click(screen.getByText('Обновления'))
  fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
  const install = await screen.findByRole<HTMLButtonElement>('button', { name: 'Установить' })
  expect(install.disabled).toBe(false)
  const key = 'pult.draft.v1:native:["local:n","codex"]'
  localStorage.removeItem(key)
  fireEvent.click(install)
  expect(install.disabled).toBe(true)
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'install_update')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Управление черновиками' }))
  const manager = within(screen.getByRole('dialog', { name: 'Черновики' }))
  fireEvent.click(manager.getByRole('button', { name: 'Повторить' }))
  expect(localStorage.getItem(key)).toBe('Native draft')
  fireEvent.click(manager.getByRole('button', { name: 'Закрыть' }))
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Установить' }).disabled).toBe(false)
  fireEvent.click(screen.getByText('Общие'))
  fireEvent.click(screen.getByLabelText('Сохранять текст черновиков на этом устройстве'))
  fireEvent.click(screen.getByText('Обновления'))
  expect(screen.getByRole('button', { name: 'Установить' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByText('Резервные копии'))
  await screen.findByLabelText('Сохранённые копии')
  expect(screen.queryByText('Восстановить…')).toBeNull()
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => ['send_codex_thread', 'install_update', 'restore_workspace'].includes(cmd))).toBe(false)
})

it.each([true, false])('distinguishes confirmed delivery from an active session when recovering (cursor %s)', async active => {
  const state = seed()
  const shared = [{ id: 1, shortened: false }, { id: 2, shortened: true }]
  const rows = [
    {id: 1, profile:'a', text:'Full transfer', answer:'one', state:'done'},
    {id: 2, profile:'a', text:'Excerpt', answer:'two', state:'done'},
    {id: 3, profile:'b', text:'Prior reply', answer:'three', state:'done', deliveredTo:'b', timeline:{shared,followUps:[],stepOffset:0},
      cursor:active ? 'b' : null, contextInfo:active ? {turns:[3], shared} : null},
    {id: 4, profile:'b', text:'Other login', answer:'four', state:'done', deliveredTo:'wrong'},
    {id: 5, profile:'a', text:'Interrupted', answer:'partial', state:'stopped'},
  ]
  state.chats[0]!.turns = rows.length
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd:string, args:any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id:'m', label:'Model', default:true, efforts:[], preferred:null }],
      ready:true, version:'1', identity:args.profile, user:'user', plan:'Pro', windows:[],
    }
    if (cmd === 'history') return rows
  }) as typeof invoke)
  render(<App/>)
  fireEvent.change(await screen.findByLabelText('Продолжить с другим аккаунтом'), {target:{value:'b'}})
  const panel = within(await screen.findByRole('dialog'))
  const preview = panel.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(preview.value).toContain('Interrupted')
  expect(preview.value).not.toContain('Prior reply')
  expect(panel.getAllByText('Новое')).toHaveLength(1)
  expect(panel.getByText('Новое').parentElement?.textContent).toContain('Other login')
  if (active) {
    expect(panel.getByText('Уже в сессии')).toBeTruthy()
    expect(panel.getByText('Передано полностью')).toBeTruthy()
    expect(panel.getByText('Передан фрагмент')).toBeTruthy()
    const toggle = panel.getByLabelText('Начать новую сессию') as HTMLInputElement
    expect(toggle.checked).toBe(false)
    fireEvent.click(toggle)
  } else {
    expect(panel.queryByLabelText('Начать новую сессию')).toBeNull()
  }
  expect(panel.getAllByText('Новое')).toHaveLength(1)
  expect(panel.getByText('В прошлой сессии')).toBeTruthy()
  expect(panel.getByText('Передано ранее')).toBeTruthy()
  expect(panel.getByText('Ранее передан фрагмент')).toBeTruthy()
  fireEvent.click(panel.getByText('Выбрать всё'))
  expect(preview.value).toContain('Prior reply')
  fireEvent.click(panel.getByLabelText('Закрыть'))
  fireEvent.change(screen.getByLabelText('Получатель'), {target:{value:'b'}})
  const ordinary = within(await screen.findByRole('dialog'))
  const normalPreview = ordinary.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(normalPreview.value.includes('Prior reply')).toBe(!active)
  expect(ordinary.getAllByText('Новое')).toHaveLength(1)
})

it('preselects the latest failure when switching accounts, respects receipts and omits steps on deselection', async () => {
  const state = seed()
  const rows = [
    {id: 1, profile: 'a', text: 'Previous failure', answer: '', error: 'Request interrupted.', state: 'failed',
      steps: ['old action']},
    {id: 2, profile: 'b', text: 'Resume', answer: 'Completed', state: 'done', cursor: 'b',
      contextInfo: {turns: [2], shared: [{id:1, shortened:false}], window:null}},
    {id: 3, profile: 'a', text: 'New work', answer: 'Here', state: 'done'},
    {id: 4, profile: 'a', text: '', answer: '', error: 'Request interrupted.', state: 'failed',
      steps: ['latest note', {id:'check',kind:'command',status:'failed',detail:'npm test',exitCode:1}]},
  ]
  state.chats[0]!.turns = rows.length
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd:string, args:any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready:true, version:'1', identity:args.profile, user:'user', plan:'Pro', windows:[],
    }
    if (cmd === 'history') return rows
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('New work')
  fireEvent.change(screen.getByLabelText('Получатель'), {target:{value:'b'}})
  const panel = within(await screen.findByRole('dialog'))
  const preview = panel.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(preview.value).toContain('New work')
  expect(preview.value).toContain('Причина · Запрос был прерван.')
  expect(preview.value).toContain('latest note')
  expect(preview.value).toContain('npm test · Код выхода 1')
  expect(preview.value).not.toContain('old action')
  fireEvent.click(panel.getByText('Запрос был прерван.'))
  expect(preview.value).not.toContain('latest note')
  expect(preview.value).not.toContain('npm test')
  fireEvent.click(panel.getByText('Выбрать всё'))
  expect(preview.value).not.toContain('old action')
  expect(preview.value).toContain('latest note')
  fireEvent.click(panel.getByLabelText('Начать новую сессию'))
  fireEvent.click(panel.getByText('Выбрать всё'))
  expect(preview.value).toContain('old action')
  fireEvent.click(panel.getByText('Снять выбор'))
  expect(preview.value).toBe('')
  expect(invoke).not.toHaveBeenCalledWith('approve_context', expect.anything())
})

it('keeps excluded steps out of a reopened preview without recording empty exchanges', async () => {
  const state = seed()
  state.chats[0]!.turns = 2
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd:string, args:any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models:[{id:'m',label:'Model',default:true,efforts:[],preferred:null}],
      ready:true, version:'1', identity:args.profile, user:'user', plan:'Pro', windows:[],
    }
    if (cmd === 'history') return [
      {id:1,profile:'a',text:'Task',answer:'Partial',error:'Request interrupted.',state:'stopped',steps:['first note']},
      {id:2,profile:'a',text:'',answer:'',error:'',state:'stopped',steps:['only note']},
    ]
    if (cmd === 'approve_context') return 'grant'
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Task')
  fireEvent.click(screen.getByLabelText('Контекст'))
  const steps = () => screen.getByLabelText('Добавить сохранённые шаги и имена файлов') as HTMLInputElement
  const preview = () => (screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value
  expect(preview()).toContain('only note')
  fireEvent.click(steps())
  expect(preview()).toBe('')
  fireEvent.click(screen.getByText('Выбрать всё'))
  fireEvent.click(steps())
  expect(preview()).toContain('Partial')
  expect(preview()).not.toContain('note')
  fireEvent.click(screen.getByText('Применить'))
  fireEvent.click(await screen.findByText('Переданный контекст'))
  expect(invoke).toHaveBeenCalledWith('approve_context', {review:expect.objectContaining({
    shared:[{id:1,shortened:true}],
  })})
  expect(steps().checked).toBe(false)
  expect(preview()).not.toContain('note')
  fireEvent.click(steps())
  expect(preview()).toContain('first note')
  expect(preview()).not.toContain('only note')
})

it('preselects the latest failed request but still requires review', async () => {
  const state = seed()
  state.chats[0]!.turns = 1
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [],
    }
    if (cmd === 'history') return [{ id: 1, profile: 'a', text: 'Old request', answer: 'Partial', state: 'failed',
      error: 'No activity from Codex for 10 minutes. The request was stopped.' }]
    if (cmd === 'approve_context') return 'grant'
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Old request')
  fireEvent.click(screen.getByLabelText('Контекст'))
  const field = screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  expect(field.value).toContain('Причина · От Codex не было событий 10 минут. Запрос остановлен.')
  fireEvent.click(screen.getByText('Снять выбор'))
  expect(field.value).toBe('')
  fireEvent.click(screen.getByText('Незавершённый запрос · выбрать вручную'))
  expect(field.value).toContain('Old request')
  expect(field.value).toContain('Partial')
  fireEvent.click(screen.getByText('Применить'))
  await screen.findByText('Переданный контекст')
  expect(invoke).toHaveBeenCalledWith('approve_context', { review: expect.objectContaining({ shared: [{ id: 1, shortened: false }] }) })
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd.startsWith('send_'))).toBe(false)
})

it('steers a native thread without resuming it twice or starting a project turn', async () => {
  const state = seed()
  state.profiles.unshift({ ...state.profiles[0]!, id: 'codex', name: 'Codex' })
  let finish!: () => void
  let operation = ''
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return {
      models: [{ id: 'm', label: 'Model', default: true, efforts: ['low', 'high'], preferred: 'low' }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [],
    }
    if (cmd === 'list_codex_threads') return { data: [{ id: 'n', title: 'Local note', folder: 'Demo' }] }
    if (cmd === 'read_codex_thread') return { head: 't1', data: [{ user: true, text: 'Original' }] }
    if (cmd === 'send_codex_thread') {
      operation = args.request.operation
      args.stream.onmessage({ kind: 'accepted' })
      return new Promise<void>(resolve => { finish = resolve })
    }
  }) as typeof invoke)
  render(<App />)
  fireEvent.click(await screen.findByText('Локальные чаты Codex'))
  fireEvent.click(await screen.findByText('Local note'))
  await screen.findByText('Original')
  const field = screen.getByLabelText('Сообщение')
  fireEvent.change(field, { target: { value: 'First' } })
  await waitFor(() => expect(screen.getByLabelText('Отправить').hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByLabelText('Отправить'))
  await screen.findByLabelText('Остановить')
  fireEvent.click(screen.getByLabelText('Выбрать модель'))
  expect(screen.getByText('Для следующего запроса')).toBeDefined()
  fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } })
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('Высокий')
  fireEvent.pointerDown(field)
  fireEvent.change(field, { target: { value: 'More details' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await screen.findByText('More details')
  expect(invoke).toHaveBeenCalledWith('steer_turn', { message: {
    chat: 'local:n', operation, profile: 'codex', identity: 'codex', text: 'More details',
  } })
  await act(async () => { finish() })
  await waitFor(() => expect(screen.queryByLabelText('Остановить')).toBeNull())
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'send_codex_thread')).toHaveLength(1)
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message')).toBe(false)
})

it('runs two chats independently, keeps drafts and only stops the current operation', { timeout: 15_000 }, async () => {
  const user = userEvent.setup()
  const state = seed()
  state.chats[0]!.title = 'First'
  state.chats[1]!.title = 'Second'
  const pending = new Map<string, { op: string, resolve: () => void }>()
  const results: Record<string, unknown[]> = {}
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return structuredClone(state)
    if (cmd === 'inspect_profile') return { models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [] }
    if (cmd === 'history') return results[args.chat] ?? []
    if (cmd === 'send_message') {
      const { chat, operation, text } = args.request
      args.stream.onmessage('partial-' + chat)
      await new Promise<void>(resolve => pending.set(chat, { op: operation, resolve }))
      results[chat] = [{ id: 1, profile: 'a', cursor: 'a', text, answer: 'final-' + chat, state: 'done' }]
      state.chats.find(c => c.id === chat)!.turns++
      state.revision++
      return
    }
    if (cmd === 'cancel_turn') {
      expect(args.operation).toBe(pending.get('forma')?.op)
      pending.get('forma')?.resolve()
    }
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Model')
  const input = () => screen.getByLabelText('Сообщение')
  await user.type(input(), 'question A{Enter}')
  await screen.findByText('partial-atlas')
  await user.type(input(), 'next draft')
  await user.click(screen.getByLabelText('Настройки'))
  await user.click(screen.getByText('Кастомизация'))
  await user.click(await screen.findByRole('button', { name: 'Codex' }, { timeout: 4000 }))
  await user.click(screen.getByText('Готово'))
  await user.click(screen.getByRole('button', { name: /Аккаунты/ }))
  await user.click(screen.getByTitle('Forma / Second'))
  expect(screen.queryByText('partial-atlas')).toBeNull()
  await user.type(input(), 'question B{Enter}')
  await screen.findByText('partial-forma')
  await user.click(screen.getByLabelText('Остановить'))
  await screen.findByText('final-forma')
  await user.click(screen.getAllByTitle('Atlas / First')[0]!)
  await screen.findByText('partial-atlas')
  expect(screen.getByDisplayValue('next draft')).toBeDefined()
  pending.get('atlas')!.resolve()
  await screen.findByText('final-atlas')
  expect(screen.queryByText('final-forma')).toBeNull()
  expect(screen.getAllByText('question A')).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Контекст' }))
  expect((screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value).toBe('')
  await user.click(screen.getByRole('button', { name: 'Закрыть' }))
  expect(screen.getByDisplayValue('next draft')).toBeDefined()
})
it('adds only selected context, binds it to the local Git state and excludes the folder path', async () => {
  const user = userEvent.setup()
  const state = seed()
  state.projects[0]!.folder = 'C:/private/repository'
  state.projects[0]!.note = 'Private project note'
  state.chats[0]!.task = { goal: 'Draft a plan', decisions: 'No network', next: 'Write tests' }
  const requests: { context: string, approval: string | null }[] = []
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return { models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: args.profile, user: 'user', plan: 'Pro', windows: [] }
    if (cmd === 'repository_status') return { branch: 'main', head: 'abc123456', changes: 3, stamp: 'git-state' }
    if (cmd === 'approve_context') {
      expect(args.review.stamp).toBe('git-state')
      expect(args.review.identity).toBe('a')
      return 'one-time'
    }
    if (cmd === 'send_message') { requests.push(args.request); return }
    throw Error('Unexpected command')
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Model')
  await user.click(screen.getByRole('button', { name: 'Контекст' }))
  const preview = screen.getByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
  await screen.findByLabelText('Ветка, коммит и число правок')
  await user.click(screen.getByRole('button', { name: 'Выбрать всё' }))
  expect(preview.value).toContain('Private project note')
  expect(preview.value).toContain('Write tests')
  expect(preview.value).toContain('abc123456')
  await user.click(screen.getByText('Снять выбор'))
  expect(preview.value).toBe('')
  await user.click(screen.getByLabelText('Карточка задачи', { selector: 'input' }))
  expect(preview.value).toContain('Write tests')
  expect(preview.value).not.toContain('main')
  await user.click(screen.getByLabelText('Ветка, коммит и число правок'))
  const selected = preview.value
  expect(selected).toContain('abc123456')
  expect(selected).not.toContain('Private project note')
  expect(selected).not.toContain('C:/private')
  await user.click(screen.getByText('Применить'))
  await user.type(screen.getByLabelText('Сообщение'), 'one{Enter}')
  await screen.findByRole('button', { name: 'Отправить' })
  await user.type(screen.getByLabelText('Сообщение'), 'two{Enter}')
  await waitFor(() => expect(requests.length).toBe(2))
  expect(requests[0]).toMatchObject({ context: selected, approval: 'one-time' })
  expect(requests[1]).toMatchObject({ context: '', approval: null })
})

it('reuses blank composers without cluttering search, keeping named chats, tasks and drafts', async () => {
  const user = userEvent.setup()
  const state = seed()
  const blank = state.chats[0]!
  state.chats.unshift({ ...blank, id: 'existing', title: 'История проекта' })
  state.chats.push({ ...blank, id: 'old-empty' }, { ...blank, id: 'task', task: { ...blank.task, goal: 'Important' } })
  const changes: string[] = []
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return { models: [], identity: args.profile, plan: 'Pro', windows: [], ready: true }
    if (cmd === 'apply_change') {
      expect(args.change.type).toBe('reuseChat')
      changes.push(args.change.id)
      return { ...state, revision: ++state.revision }
    }
    throw Error(cmd)
  }) as typeof invoke)
  render(<App />)
  const rows = () => screen.queryAllByTitle('Atlas / Новый чат')
  const goBack = () => user.click(screen.getAllByTitle('Atlas / История проекта')[0]!)
  await screen.findByText('Чем могу помочь?')
  expect(rows()).toHaveLength(1) // task only
  await user.keyboard('{Control>}n{/Control}')
  expect(rows()).toHaveLength(2)
  await user.type(screen.getByLabelText('Сообщение'), '   ')
  await goBack()
  expect(rows()).toHaveLength(1)
  await user.keyboard('{Control>}k{/Control}')
  expect(rows()).toHaveLength(1)
  await user.keyboard('{Escape}')
  await user.click(screen.getByLabelText('Создать чат'))
  expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('')
  await user.type(screen.getByLabelText('Сообщение'), 'оставь меня')
  await goBack()
  expect(rows()).toHaveLength(2)
  await user.click(screen.getByLabelText('Новый чат в проекте Atlas'))
  expect(changes).toEqual(['atlas','atlas','old-empty'])
  expect(rows()).toHaveLength(3)
  await user.click(rows()[0]!)
  expect(screen.getByDisplayValue('оставь меня')).toBeDefined()
  expect(rows()).toHaveLength(2)
})

it('routes tray and keyboard choices through project access and reviewed context', async () => {
  const state = seed()
  const user = userEvent.setup()
  state.profiles.push({...state.profiles[0]!, id:'paused', name:'Отключённый', enabled:false})
  state.projects[0]!.blocked = ['b']
  const profile = (id: string) => ({
    identity: id, ready: true, version:'1', user: id + '@example.org', plan:'Pro', space:'studio@example.org', models:[], windows:[],
  })
  let tray!: { onmessage: (value: string) => void }
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'connect_tray') { tray = args.channel; return true }
    if (cmd === 'inspect_profile') return profile(args.profile)
    if (cmd === 'choose_profile') return [state, profile(args.choice.profile)]
    throw Error('Unexpected request')
  }) as typeof invoke)
  render(<App />)
  await screen.findByText(/a@example.org/)
  await user.click(screen.getByLabelText('Настройки'))
  await user.click(screen.getByLabelText('Скрывать адреса аккаунтов'))
  await user.click(screen.getByText('Готово'))
  expect(document.body.textContent).not.toContain('example.org')
  expect(localStorage.getItem('daily-settings')).toContain('"masked":true')
  await act(async () => tray.onmessage('search'))
  expect(screen.queryByLabelText('Выбрать профиль Отключённый')).toBeNull()
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
  await screen.findByText('Перейти в Личный')
  expect(screen.queryByLabelText('Предпросмотр контекста')).toBeNull()
  expect(document.body.textContent).not.toContain('example.org')
  await act(async () => tray.onmessage('accounts'))
  expect(screen.queryByText('Пул аккаунтов')).toBeNull()
  await user.click(screen.getByText('Перейти'))
  await waitFor(() => expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('b'))
  await user.click(screen.getByText('Forma'))
  await user.keyboard('{Control>}k{/Control}')
  expect(screen.getByLabelText('Выбрать профиль Студия')).toBeDefined()
  expect(screen.queryByLabelText('Выбрать профиль Личный')).toBeNull()
  await user.keyboard('{Escape}')
  await act(async () => tray.onmessage('accounts'))
  await screen.findByText('Пул аккаунтов')
  expect(document.body.textContent).not.toContain('example.org')
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message' || cmd === 'approve_context')).toBe(false)
})

it('waits for a meaningful reset before counting down, including the first message and compact view', () => {
  const start = 1_800_000_000
  const sample = (checkedAt: number, left: number, reset: number): Status => ({
    identity: 'test', ready: true, checkedAt, login: null, models: [], plan: 'Pro',
    reason: '', user: 'Test', space: '', version: '1',
    windows: [{ label: '5 ч', left, reset, durationMins: 300 }],
  })
  const initial = sample(start, 100, start + 18000)
  const { rerender, container } = render(<Usage status={initial} now={start} />)
  expect(screen.getByText('Лимит полный')).toBeDefined()
  rerender(<Usage status={initial} now={start + 90} />)
  expect(screen.getByText('Лимит полный')).toBeDefined()
  const refreshed = sample(start + 90, 100, start + 18090)
  rerender(<Usage status={refreshed} now={start + 90} compact />)
  expect(container.querySelector('.quota')?.getAttribute('title')).toContain('После следующего запроса')
  const active = sample(start + 100, 99, start + 18090)
  rerender(<Usage status={active} now={start + 75} />)
  expect(screen.getByText('через 4 ч 59 мин').parentElement!.title).toMatch(/^Сброс /)
  rerender(<Usage status={sample(start, 100, start + 12230)} now={start} />)
  expect(screen.getByText('через 3 ч 23 мин')).toBeDefined()
})

it('counts down to quota resets in Accounts, keeping the exact time on hover', async () => {
  const state = seed()
  state.profiles[1]!.enabled = false
  const user = userEvent.setup()
  const start = Math.floor(Date.now() / 1000)
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') return { user:'A', identity:'A', plan:'Pro', ready:true, models:[], checkedAt:start,
      windows:[
        { label:'5 ч', reset:start + 2 * 3600 + 60, left:95 },
        { label:'Неделя', reset:start + 5 * 86400 + 4 * 3600 + 60, left:65 },
        { label:'Основной', reset:null, left:80 },
      ] }
    return false
  }) as typeof invoke)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(start * 1000)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    const label = await screen.findByText('через 2 ч 1 мин')
    const tooltip = label.parentElement!.title
    expect(tooltip).toMatch(/^Сброс .*\d\d:\d\d/)
    expect(screen.getByText('через 5 д 4 ч')).toBeDefined()
    expect(screen.getByText('Время сброса неизвестно')).toBeDefined()
    vi.setSystemTime((start + 60) * 1000)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByText('через 2 ч').parentElement!.title).toBe(tooltip)
    vi.setSystemTime((start + 2 * 3600 + 30) * 1000)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByText('меньше минуты')).toBeDefined()
  } finally { vi.useRealTimers() }
})

it('expires known limits on wake until a fresh CLI response, skipping paused profiles', async () => {
  const state = seed()
  state.profiles[1]!.enabled = false
  let probes = 0
  let resume!: () => void
  const next = new Promise<void>(ok => {resume = ok})
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'inspect_profile') {
      expect(args.profile).toBe('a')
      probes++
      if (probes > 1) await next
      return { user:'A', identity:'A', plan:'Pro', ready:true, models:[], checkedAt:Date.now()/1000,
        windows:[{ label:'Неделя', reset:Date.now()/1000 + 60, left:probes === 1 ? 35 : 80 }] }
    }
    return false
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('35%')
  vi.useFakeTimers()
  try {
    vi.setSystemTime(Date.now()+120_000)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByText(/Лимиты устарели/)).toBeDefined()
    expect(screen.queryByText('35%')).toBeNull()
    expect((screen.getByLabelText('Контекст') as HTMLButtonElement).disabled).toBe(true)
    expect(probes).toBe(2)
    await act(async () => { resume() })
    expect(screen.getByText('80%')).toBeDefined()
    expect(screen.queryByText(/Лимиты устарели/)).toBeNull()
  } finally { vi.useRealTimers() }
})

describe('Account setup', () => {
  const loggedOut = { user: '', login: "CODEX_HOME='/example/one' codex login", identity: '', ready: false,
    checkedAt: 1, windows: [], models: [], version: '1', reason: 'Требуется вход' }
  const missing = { ...loggedOut, login: null, version: '', missingCli: true }
  const signedIn = { ...loggedOut, login: null, identity: 'demo', user: 'one@example.org',
    models: [{ id: 'm', label: 'Test Model', default: true, efforts: ['low'], preferred: 'low' }],
    space: '', plan: 'plus', ready: true, reason: '' }
  const initial = () => {
    const data = seed()
    data.profiles[0]!.enabled = false
    data.profiles[1]!.enabled = false
    data.profiles.push({ ...data.profiles[0]!, id: 'one', name: '1', enabled: true })
    return data
  }
  function mock(state: Snapshot, respond: (cmd: string, args: any) => unknown) {
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) =>
      cmd === 'workspace' ? state : respond(cmd, args)) as typeof invoke)
  }

  it('attaches a Mac area capture only to the draft, handles cancellation, permission errors and WebKit paste items',async()=>{
    let result:'cancel'|'denied'|'capture'='cancel'
    const platform=vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel')
    const bitmap=vi.fn(async()=>({width:120,height:80,close:vi.fn()}))
    vi.stubGlobal('createImageBitmap',bitmap)
    const ctx=vi.spyOn(HTMLCanvasElement.prototype,'getContext')
      .mockReturnValue({fillRect:vi.fn(),drawImage:vi.fn()} as unknown as CanvasRenderingContext2D)
    const url=vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,aW1hZ2U=')
    mock(seed(),(cmd,args)=>{
      if(cmd==='inspect_profile') return {...signedIn,identity:args.profile}
      if(cmd==='capture_screenshot') {
        if(result==='denied') throw 'private failure'
        return new ArrayBuffer(result==='cancel' ? 0 : 32)
      }
    })
    try {
      render(<App/>)
      const button=await screen.findByLabelText('Сделать скриншот') as HTMLButtonElement
      const input=screen.getByLabelText('Сообщение') as HTMLTextAreaElement
      await waitFor(()=>expect(button.disabled).toBe(false))
      fireEvent.change(input,{target:{value:'Check this'}})
      fireEvent.click(button)
      await waitFor(()=>expect(button.disabled).toBe(false))
      expect(bitmap).not.toHaveBeenCalled()
      expect(input.value).toBe('Check this')
      result='denied'
      fireEvent.click(button)
      await screen.findByText(/Разрешите запись экрана/)
      expect(document.body.textContent).not.toContain('private failure')
      result='capture'
      fireEvent.click(button)
      await screen.findByLabelText(/^Предпросмотр · Снимок экрана .+\.png$/)
      expect(bitmap).toHaveBeenCalledWith(expect.objectContaining({type:'image/png',size:32}))
      expect(screen.queryByText(/Разрешите запись экрана/)).toBeNull()
      fireEvent.click(screen.getByLabelText(/^Убрать Снимок экрана/))
      const pasted=new File(['img'],'clipboard.png',{type:'image/png'})
      const item={kind:'file',type:'image/png',getAsFile:()=>pasted}
      fireEvent.paste(input,{clipboardData:{files:[],items:[item]}})
      await screen.findByLabelText('Предпросмотр · clipboard.png')
      fireEvent.paste(input,{clipboardData:{files:[pasted],items:[item]}})
      await waitFor(()=>expect(screen.getAllByLabelText('Предпросмотр · clipboard.png')).toHaveLength(2))
      expect(input.value).toBe('Check this')
      expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd.startsWith('send_'))).toBe(false)
    } finally {
      platform.mockRestore(); ctx.mockRestore(); url.mockRestore(); vi.unstubAllGlobals()
    }
  },15000)

  it('captures a finished chat reply in project memory without its question or hidden context',async()=>{
    const state=seed()
    state.chats[0]!.turns=1
    mock(state,cmd=>{
      if(cmd==='inspect_profile') return signedIn
      if(cmd==='history') return [{id:33,text:'Private question',profile:'a',cursor:'a',
        state:'done',context:'Private context',model:'test-model',answer:'Export ready'}]
      if(cmd==='project_memory') return []
    })
    render(<App/>)
    fireEvent.click(await screen.findByLabelText('Сохранить ответ в память проекта'))
    expect((screen.getByLabelText('Итог работы') as HTMLTextAreaElement).value).toBe('Export ready')
    const save=screen.getByText('Сохранить') as HTMLButtonElement
    await waitFor(()=>expect(save.disabled).toBe(false))
    fireEvent.click(save)
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('project_memory',{project:'atlas',change:{
      type:'save',decision:'Export ready',source:'Ответ в чате №33',author:'test-model'
    }}))
    expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd.startsWith('ollama_'))).toBe(false)
  })

  it('links the chosen Web slot to one verified recipient and keeps the device login local', async () => {
    const state = seed()
    state.draftScope = 'db1'
    const account = (id: string) => ({ ...signedIn, identity:'identity-' + id, user:id + '@example.org' })
    mock(state, (cmd, args) => {
      if (cmd === 'inspect_profile') return account(args.profile)
      if (cmd === 'history') return []
      if (cmd === 'choose_profile') return [state, account(args.choice.profile)]
    })
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(250, 50, 950, 730))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    try {
      localStorage.setItem('pult.web.atlas', JSON.stringify({ service: 'gemini', slot: 3 }))
      render(<App/>)
      fireEvent.change(await screen.findByLabelText('Получатель'), {target:{value:'connect-web'}})
      expect((await screen.findByLabelText('Веб-сервис') as HTMLSelectElement).value).toBe('codex')
      fireEvent.change(screen.getByLabelText('Профиль чата'), {target:{value:'b'}})
      fireEvent.click(await screen.findByText('Связать и открыть чат'))
      const recipient = await screen.findByLabelText('Получатель') as HTMLSelectElement
      expect(recipient.value).toBe('b')
      expect(recipient.selectedOptions[0]?.textContent).toBe('Личный · Web 3')
      expect(readLinks('db1','atlas')).toEqual({3:{profile:'b',identity:'identity-b'}})
      expect(readLinks('db2','atlas')).toEqual({})
      expect(readLinks('db1','forma')).toEqual({})
      expect(invoke).toHaveBeenCalledWith('choose_profile', {choice:expect.objectContaining({profile:'b',identity:'identity-b'})})
      fireEvent.change(recipient, {target:{value:'connect-web'}})
      fireEvent.change(await screen.findByLabelText('Веб-профиль'), {target:{value:'2'}})
      expect(screen.queryByLabelText('Отвязать Web 3')).toBeNull()
      fireEvent.change(screen.getByLabelText('Профиль чата'), {target:{value:'a'}})
      fireEvent.change(screen.getByLabelText('Веб-профиль'), {target:{value:'3'}})
      expect((screen.getByLabelText('Профиль чата') as HTMLSelectElement).value).toBe('b')
      fireEvent.click(screen.getByLabelText('Отвязать Web 3'))
      expect(readLinks('db1','atlas')).toEqual({})
      expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
    } finally { bounds.mockRestore(); vi.unstubAllGlobals() }
  })

  it.each([
    [{identity:'new-login'},'Перепривязать'],
    [{ready:false,windows:[{label:'Неделя',left:0,reset:null}]},'0%'],
    [{stale:true},'Проверить снова'],
    [{login:'login',ready:false,identity:''},'Требуется вход'],
  ])('keeps an unavailable Web login out of direct switching · %s', async (change, label) => {
    const state = seed()
    saveLink(undefined,'atlas',2,{profile:'b',identity:'b'})
    mock(state,(cmd,args)=>{
      if (cmd==='inspect_profile') return {...signedIn, identity:args.profile, ...(args.profile==='b' ? change : {})}
      if (cmd==='history') return []
    })
    render(<App/>)
    const slot=await screen.findByLabelText('Открыть Web 2 в этом окне')
    await waitFor(()=>expect(slot.textContent).toContain(label))
    expect(screen.queryByLabelText('Выбрать Web 2 в чате · Личный')).toBeNull()
    expect(readLinks(undefined,'atlas')[2]?.identity).toBe('b')
    expect(invoke).not.toHaveBeenCalledWith('choose_profile',expect.anything())
  })

  it('reviews the pinned Web memory from the normal chat without opening a website or moving the source draft', async () => {
    const state = seed()
    const account = (id:string) => ({...signedIn, identity:id,
      windows:[{label:'5 ч',left:83,reset:null},{label:'Неделя',left:id==='a' ? 76 : 0.4,reset:null}]})
    const entry = {id:'note',version:'v1',decision:'Pinned decision',source:'Export',author:'Web 1',updated:1,created:1,visibility:'project'}
    mock(state,(cmd,args)=>{
      if (cmd==='inspect_profile') return account(args.profile)
      if (cmd==='history') return []
      if (cmd==='project_memory') return [{...entry,id:'latest',decision:'Private decision'},entry]
      if (cmd==='choose_profile') return [state,account(args.choice.profile)]
      if (cmd==='approve_context') return 'single-use'
    })
    saveLink(undefined,'atlas',1,{profile:'a',identity:'a'})
    saveLink(undefined,'atlas',2,{profile:'b',identity:'b'})
    localStorage.setItem('pult.web.switch:["","atlas"]:pins', JSON.stringify([{id:'note',version:'v1'}]))
    render(<App/>)
    const second=await screen.findByLabelText('Выбрать Web 2 в чате · Личный')
    expect(second.textContent).toContain('<1%')
    expect(second.title).toContain('Неделя')
    fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value:'Private draft'}})
    fireEvent.click(screen.getByText('С памятью'))
    fireEvent.click(second)
    const preview=await screen.findByLabelText('Предпросмотр памяти') as HTMLTextAreaElement
    expect(preview.value).toContain('Pinned decision')
    expect(preview.value).not.toContain('Private')
    fireEvent.click(screen.getByLabelText('Закрыть предпросмотр'))
    expect(screen.getByDisplayValue('Private draft')).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('choose_profile',expect.anything())
    fireEvent.click(second)
    fireEvent.click(await screen.findByText('Проверить в чате Pult · Личный'))
    expect((await screen.findByLabelText('Предпросмотр контекста') as HTMLTextAreaElement).value).toBe(preview.value)
    fireEvent.click(screen.getByText('Перейти с контекстом'))
    await screen.findByLabelText('Убрать контекст')
    expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('b')
    expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('')
    expect(vi.mocked(invoke).mock.calls.map(([cmd])=>cmd)).not.toContain('web_chat')
    expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
  })

  it('opens the linked Web slot from Accounts and returns to the verified profile in the project chat', async () => {
    const state = seed()
    const account = (id:string) => ({...signedIn, identity:id})
    mock(state,(cmd,args)=>{
      if(cmd==='inspect_profile') return account(args.profile)
      if(cmd==='history') return []
      if(cmd==='choose_profile') return [state,account(args.choice.profile)]
    })
    saveLink(undefined,'atlas',1,{profile:'a',identity:'a'})
    saveLink(undefined,'atlas',4,{profile:'b',identity:'b'})
    vi.stubGlobal('ResizeObserver',class { observe(){} disconnect(){} })
    try {
      render(<App/>)
      fireEvent.click(await screen.findByRole('button',{name:/Аккаунты/}))
      fireEvent.click(await screen.findByLabelText('Открыть Web 4 для Личный'))
      expect((await screen.findByLabelText('Веб-профиль') as HTMLSelectElement).value).toBe('4')
      expect((screen.getByLabelText('Профиль чата') as HTMLSelectElement).value).toBe('b')
      fireEvent.click(screen.getByLabelText('Вернуться в чат Pult'))
      fireEvent.click(screen.getByRole('button',{name:/Аккаунты/}))
      fireEvent.click(await screen.findByLabelText('Выбрать Личный в чате'))
      await waitFor(()=>expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('b'))
      expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
    } finally { vi.unstubAllGlobals() }
  })

  it('switches linked Web recipients in chat and opens the exact website without changing the draft', async () => {
    const state=seed()
    const account=(id:string)=>({...signedIn,identity:id,user:id+'@example.org'})
    mock(state,(cmd,args)=>{
      if(cmd==='inspect_profile') return account(args.profile)
      if(cmd==='history') return []
      if(cmd==='choose_profile') return [state,account(args.choice.profile)]
    })
    saveLink(undefined,'atlas',1,{profile:'a',identity:'a'})
    saveLink(undefined,'atlas',2,{profile:'b',identity:'b'})
    const bounds=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue(new DOMRect(250,150,740,550))
    vi.stubGlobal('ResizeObserver',class { observe(){} disconnect(){} })
    try {
      render(<App/>)
      fireEvent.click(await screen.findByLabelText('Выбрать Web 2 в чате · Личный'))
      const recipient=()=> (screen.getByLabelText('Получатель') as HTMLSelectElement).value
      await waitFor(()=>expect(recipient()).toBe('b'))
      expect(invoke).not.toHaveBeenCalledWith('web_chat',expect.anything())
      fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value:'Личный черновик'}})
      fireEvent.click(screen.getByLabelText('Открыть Web 1 в этом окне'))
      await waitFor(()=>expect(invoke).toHaveBeenCalledWith('web_chat',expect.objectContaining({slot:1,service:'codex'})))
      fireEvent.click(screen.getByLabelText('Открыть Web 2 в этом окне'))
      await waitFor(()=>expect(invoke).toHaveBeenCalledWith('web_chat',expect.objectContaining({slot:2,service:'codex'})))
      expect((screen.getByLabelText('Профиль чата') as HTMLSelectElement).value).toBe('b')
      fireEvent.click(screen.getByLabelText('Вернуться в чат Pult'))
      await screen.findByDisplayValue('Личный черновик')
      fireEvent.click(screen.getByLabelText('Выбрать Web 1 в чате · Студия'))
      expect(recipient()).toBe('b')
      fireEvent.click(await screen.findByText('Перейти'))
      await waitFor(()=>expect(recipient()).toBe('a'))
      expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('')
      expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
    } finally { bounds.mockRestore(); vi.unstubAllGlobals() }
  },15000)

  it.each(['send','unlink','blocked','stale','brief'])('reviews Web memory in a linked chat with explicit account and model checks · %s',async mode=>{
    const state=seed()
    state.draftScope='db'
    state.chats[0]!.turns=1
    if(mode==='blocked') state.projects[0]!.blocked=['b']
    const account=(id:string)=>({...signedIn,identity:id,user:id+'@example.org'})
    const note={id:'one',version:'v1',decision:'Selected summary',author:'Web 1',source:'CSV',updated:1,created:1,visibility:'project'}
    mock(state,(cmd,args)=>{
      if(cmd==='inspect_profile') return account(args.profile)
      if(cmd==='history') return [{id:1,profile:'a',text:'Private question',answer:'Private reply',state:'done',cursor:'a'}]
      if(cmd==='project_memory') return [note,{...note,id:'two',decision:'Private note'}]
      if(cmd==='memory_source') return {name:'Atlas',note:'Selected summary',entries:[],chats:[],revision:'snapshot'}
      if(cmd==='choose_profile') return [state,account(args.choice.profile)]
      if(cmd==='approve_context') {
        if (mode==='stale') throw 'Записи изменились. Обновите память проекта и проверьте выбор.'
        return 'memory-token'
      }
    })
    saveLink('db','atlas',1,{profile:'a',identity:'a'})
    saveLink('db','atlas',2,{profile:'b',identity:'b'})
    vi.stubGlobal('ResizeObserver',class { observe(){} disconnect(){} })
    try {
      render(<App/>)
      await screen.findByText('Private reply')
      fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value:'Private draft'}})
      fireEvent.click(await screen.findByLabelText('Открыть Web 1 в этом окне'))
      fireEvent.click(await screen.findByText('С памятью'))
      fireEvent.click(screen.getByLabelText('Открыть Web 2 в этом окне'))
      if(mode==='brief') fireEvent.click(await screen.findByText('Сводка проекта'))
      const fieldLabel=mode==='brief' ? 'Сводка проекта' : 'Предпросмотр памяти'
      const draft=await screen.findByLabelText(fieldLabel) as HTMLTextAreaElement
      if(mode==='brief') fireEvent.change(draft,{target:{value:draft.value+' (edited)'}})
      const text=draft.value
      expect(text).toContain('Selected summary')
      expect(text).not.toContain('Private')
      const action='Проверить в чате Pult · Личный'
      if(mode==='blocked') {
        expect(screen.queryByText(action)).toBeNull()
        return
      }
      fireEvent.click(await screen.findByText(action))
      const preview=await screen.findByLabelText('Предпросмотр контекста') as HTMLTextAreaElement
      expect(preview.readOnly).toBe(true)
      expect(preview.value).toBe(text)
      expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd.startsWith('send_') || cmd==='approve_context')).toBe(false)
      if(mode==='unlink') act(()=>{ saveLink('db','atlas',2) })
      fireEvent.click(screen.getByText('Перейти с контекстом'))
      if(mode==='unlink'){
        expect(invoke).not.toHaveBeenCalledWith('choose_profile',expect.anything())
        expect(invoke).not.toHaveBeenCalledWith('approve_context',expect.anything())
        return
      }
      const memory=mode==='brief' ? {model:'m',project:'atlas',records:[],brief:'snapshot'} :
        {model:'m',project:'atlas',records:[{id:'one',version:'v1'}]}
      await waitFor(()=>expect(invoke).toHaveBeenCalledWith('choose_profile',{choice:expect.objectContaining({
        profile:'b',identity:'b',memory
      })}))
      await waitFor(()=>expect(invoke).toHaveBeenCalledWith('approve_context',{review:expect.objectContaining({
        chat:'atlas',project:'atlas',profile:'b',identity:'b',version:'1',shared:[],context:text,
        memory
      })}))
      expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd.startsWith('send_'))).toBe(false)
      if(mode==='stale') {
        await screen.findByText(/Записи изменились/,{selector:'dialog [role=alert]'})
        expect(screen.queryByLabelText('Убрать контекст')).toBeNull()
        return
      }
      await screen.findByLabelText('Убрать контекст')
      const field=screen.getByLabelText('Сообщение') as HTMLTextAreaElement
      expect(field.value).toBe('')
      fireEvent.change(field,{target:{value:'Continue'}})
      fireEvent.click(screen.getByLabelText('Отправить'))
      await waitFor(()=>expect(vi.mocked(invoke).mock.calls.find(([cmd])=>cmd.startsWith('send_'))?.[1])
        .toMatchObject({request:{profile:'b',personal:false,text:'Continue',context:text,approval:'memory-token',generation:expect.objectContaining({model:'m'})}}))
    } finally { vi.unstubAllGlobals() }
  },15000)

  it('creates a separate profile from Web without leaving the slot or replacing an existing login', async () => {
    const state = seed()
    const user = userEvent.setup()
    mock(state, (cmd,args) => {
      if (cmd === 'apply_change') return { ...state, profiles: [...state.profiles, initial().profiles[2]] }
      if (cmd === 'inspect_profile') return args.profile === 'one' ? loggedOut : signedIn
      if (cmd === 'history') return []
    })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    try {
      render(<App/>)
      await user.click(await screen.findByText('Codex Web'))
      fireEvent.change(screen.getByLabelText('Веб-профиль'), {target:{value:'5'}})
      await user.click(screen.getByLabelText('Добавить профиль'))
      await user.type(screen.getByPlaceholderText('Рабочий'), '1')
      await user.click(screen.getByText('Продолжить'))
      await screen.findByText('Подключить чат')
      expect((screen.getByLabelText('Веб-профиль') as HTMLSelectElement).value).toBe('5')
      expect((screen.getByLabelText('Профиль чата') as HTMLSelectElement).value).toBe('one')
      expect(readLinks(undefined,'atlas')).toEqual({})
      expect(invoke).not.toHaveBeenCalledWith('login_profile', expect.anything())
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['changed','disabled'])('does not silently replace a %s linked identity', async reason => {
    const state = seed()
    saveLink(undefined,'atlas',1,{profile:'b', identity:'former'})
    state.profiles[1]!.enabled = reason !== 'disabled'
    mock(state, cmd => cmd === 'inspect_profile' ? signedIn : cmd === 'history' ? [] : undefined)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    try {
      render(<App/>)
      fireEvent.click(await screen.findByText('Codex Web'))
      if (reason === 'changed') {
        fireEvent.click(await screen.findByText('Перепривязать Web 1'))
        expect(readLinks(undefined,'atlas')[1]?.identity).toBe('demo')
      } else {
        expect((await screen.findByLabelText('Профиль чата') as HTMLSelectElement).value).toBe('')
        expect(screen.queryByText('Связать и открыть чат')).toBeNull()
      }
      expect(invoke).not.toHaveBeenCalledWith('choose_profile', expect.anything())
      expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
    } finally { vi.unstubAllGlobals() }
  })

  it('routes Mac navigation commands without closing dialogs or discarding drafts', async () => {
    let tray!: { onmessage: (value:string) => void }
    mock(seed(), (cmd,args) => {
      if (cmd === 'connect_tray') { tray = args.channel; return true }
      if (cmd === 'inspect_profile') return signedIn
      if (cmd === 'history' || cmd === 'ollama_models') return []
      if (cmd === 'local_document') return { version: 0, body: '{}' }
    })
    const go = (id:string) => act(async () => tray.onmessage(id))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    try {
      render(<App/>)
      fireEvent.change(await screen.findByLabelText('Сообщение'),{target:{value:'draft'}})
      await go('sidebar')
      expect(document.querySelector('aside')).toBeNull()
      await go('web')
      await screen.findByLabelText('Веб-сервис')
      await go('note')
      const dialog = await screen.findByRole('dialog',{name:'Заметка проекта'})
      await go('ollama')
      expect(screen.queryByLabelText('Локальные модели')).toBeNull()
      fireEvent.click(within(dialog).getByLabelText('Закрыть'))
      await go('chat')
      await screen.findByDisplayValue('draft')
      await go('drafts')
      fireEvent.click(within(await screen.findByRole('dialog',{name:'Черновики'})).getByLabelText('Закрыть'))
      await go('ollama')
      fireEvent.change(await screen.findByLabelText('Сообщение для Ollama'),{target:{value:'offline'}})
      await go('chat')
      expect(screen.getByDisplayValue('offline')).toBeDefined()
      expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
    } finally { vi.unstubAllGlobals() }
  })

  it('verifies two Web device logins separately and restores the selected profile and both drafts on restart', async () => {
    const state = {...seed(),draftScope:'two-devices'}
    const connected = new Set<string>()
    let complete!: () => void
    const account = (profile:string) => connected.has(profile)
      ? {...signedIn,identity:'id-'+profile,user:profile}
      : loggedOut
    mock(state,(cmd,args)=>{
      if (cmd==='inspect_profile') return account(args.profile)
      if (cmd==='history') return []
      if (cmd==='choose_profile') return [state,account(args.choice.profile)]
      if (cmd==='login_profile') {
        args.link.onmessage('TEST-'+args.profile)
        return new Promise<void>(resolve=>{
          complete=()=>{ connected.add(args.profile); resolve() }
        })
      }
    })
    const bounds=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue(new DOMRect(250,150,740,550))
    vi.stubGlobal('ResizeObserver',class { observe(){} disconnect(){} })
    const recipient=()=> (screen.getByLabelText('Получатель') as HTMLSelectElement).value
    const type=(value:string)=>fireEvent.change(screen.getByLabelText('Сообщение'),{target:{value}})
    async function login(slot:number,profile:string) {
      const picker = await screen.findByLabelText('Профиль чата') as HTMLSelectElement
      expect(picker.value).toBe(profile)
      fireEvent.click(await screen.findByText('Подключить чат'))
      await screen.findByText('TEST-'+profile)
      await waitFor(()=>expect(invoke).toHaveBeenCalledWith('web_action',expect.objectContaining({slot,action:'device'})))
      expect((screen.getByLabelText('Веб-профиль') as HTMLSelectElement).disabled).toBe(true)
      await act(async()=>complete())
      await waitFor(()=>expect(readLinks(state.draftScope,'atlas')[slot]).toEqual({profile,identity:'id-'+profile}))
    }
    try {
      const first=render(<App/>)
      const shortcut=await screen.findByLabelText('Codex Web')
      expect(shortcut.isConnected).toBe(true)
      fireEvent.click(shortcut)
      await login(1,'a')
      await waitFor(()=>expect(recipient()).toBe('a'))
      type('Draft in A')
      fireEvent.click(screen.getByLabelText('Добавить Web 2 в проект'))
      await login(2,'b')
      // A draft rules out an automatic account change on successful sign-in.
      expect(vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='choose_profile')).toHaveLength(1)
      fireEvent.click(await screen.findByText('Открыть чат'))
      fireEvent.click(await screen.findByText('Перейти'))
      await waitFor(()=>expect(recipient()).toBe('b'))
      expect(screen.queryByDisplayValue('Draft in A')).toBeNull()
      type('Draft in B')
      first.unmount()
      useWorkspace.setState({data:null,projectId:'',chatId:''})
      render(<App/>)
      await screen.findByDisplayValue('Draft in B')
      expect(recipient()).toBe('b')
      fireEvent.click(await screen.findByLabelText('Выбрать Web 1 в чате · Студия'))
      fireEvent.click(await screen.findByText('Перейти'))
      await screen.findByDisplayValue('Draft in A')
      expect(recipient()).toBe('a')
      expect(JSON.stringify(localStorage)).not.toContain('TEST-')
      expect(vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='login_profile')).toHaveLength(2)
      expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
    } finally { bounds.mockRestore(); vi.unstubAllGlobals() }
  },15000)

  it.each(['success', 'cancel', 'limited'])('connects Codex Web to chat via device code · %s', async outcome => {
    const user = userEvent.setup()
    const state = initial()
    localStorage.setItem('pult.channel::atlas', 'local')
    let finish!: () => void
    let cancel!: () => void
    let authorized = false
    mock(state, (cmd, args) => {
      if (cmd === 'inspect_profile') {
        if (!authorized) return loggedOut
        return outcome === 'limited' ? { ...signedIn, ready: false, reason: 'Лимит исчерпан' } : signedIn
      }
      if (cmd === 'login_profile') {
        args.link.onmessage('TEST-1234')
        return new Promise<void>((resolve, reject) => {
          finish = () => { authorized = true; resolve() }
          cancel = () => reject('Вход остановлен')
        })
      }
      if (cmd === 'cancel_turn') cancel()
      if (cmd === 'choose_profile') return [state, signedIn]
    })
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(250, 50, 950, 730))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    try {
      render(<App />)
      await user.click(await screen.findByText('Подключить через Codex Web'))
      await user.click(await screen.findByText('Подключить чат'))
      await screen.findByText('TEST-1234')
      expect(invoke).toHaveBeenCalledWith('login_profile', { project: 'atlas', profile: 'one', mode: 'device', link: expect.anything() })
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('web_action', expect.objectContaining({ action: 'device' })))
      expect(JSON.stringify(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'web_action'))).not.toContain('TEST-1234')
      if (outcome === 'cancel') {
        await user.click(screen.getByText('Остановить вход'))
        expect(invoke).toHaveBeenCalledWith('cancel_turn', { operation: 'login:one' })
        await screen.findByText('Подключить чат')
      } else {
        await act(async () => finish())
        if (outcome === 'limited') await screen.findByText('Лимит исчерпан')
        else {
          expect((await screen.findByLabelText('Получатель') as HTMLSelectElement).value).toBe('one')
          expect(invoke).toHaveBeenCalledWith('choose_profile', {
            choice: { project: 'atlas', profile: 'one', identity: 'demo', revision: 3, version: '1', remember: false },
          })
        }
      }
      if (outcome !== 'success') expect(invoke).not.toHaveBeenCalledWith('choose_profile', expect.anything())
      expect(readLinks(undefined, 'atlas')).toEqual(outcome === 'success' ? {1:{profile:'one',identity:'demo'}} : {})
      expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
      expect(screen.queryByText('TEST-1234')).toBeNull()
      expect(JSON.stringify(localStorage)).not.toContain('TEST-1234')
    } finally {
      bounds.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('copies a temporary login link and allows retry without launching a second login', async () => {
    const user = userEvent.setup()
    const url = 'https://auth.openai.com/test-login'
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('clipboard locked'))
    mock(initial(), (cmd, args) => {
      if (cmd === 'inspect_profile') return loggedOut
      if (cmd === 'login_profile') {
        args.link.onmessage(url)
        return new Promise(() => {})
      }
    })
    render(<App />)
    await user.click(await screen.findByText('Скопировать ссылку'))
    expect(await screen.findByText(/Не удалось скопировать ссылку/)).toBeDefined()
    await user.click(screen.getByText('Скопировать ссылку'))
    expect(await screen.findByText('Ссылка скопирована')).toBeDefined()
    expect(await navigator.clipboard.readText()).toBe(url)
    expect(invoke).toHaveBeenCalledWith('login_profile', { project: 'atlas', profile: 'one', mode: 'copy', link: expect.anything() })
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'login_profile')).toHaveLength(1)
    expect(document.body.textContent).not.toContain(url)
    copy.mockRestore()
  })

  it('installs once across profile changes, then checks every enabled account without signing in', async () => {
    const user = userEvent.setup()
    let finish!: () => void
    let installed = false
    const checked: string[] = []
    mock(seed(), (cmd, args) => {
      if (cmd === 'inspect_profile') {
        if (installed) checked.push(args.profile)
        return installed ? loggedOut : missing
      }
      if (cmd === 'install_codex_cli') {
        args.progress.onmessage({ stage: 'download', bytes: 1048576, total: 4194304 })
        return new Promise<void>(resolve => { finish = () => { installed = true; resolve() } })
      }
    })
    render(<App />)
    const start = await screen.findByText('Установить Codex CLI')
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'install_codex_cli')).toBe(false)
    await user.click(start)
    expect(invoke).toHaveBeenCalledWith('install_codex_cli', { project: 'atlas', profile: 'a', progress: expect.anything() })
    expect(screen.getByText('1 из 4 МиБ')).toBeDefined()
    await user.selectOptions(screen.getByLabelText('Профиль'), 'b')
    expect(screen.getByText('1 из 4 МиБ')).toBeDefined()
    expect(screen.queryByText('Установить Codex CLI')).toBeNull()
    await act(async () => finish())
    await screen.findByText('Войти через ChatGPT')
    expect(checked.sort()).toEqual(['a', 'b'])
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'login_profile')).toBe(false)
  })

  it('keeps the manual commands and allows another attempt after download failure', async () => {
    const user = userEvent.setup()
    let attempts = 0
    mock(initial(), cmd => {
      if (cmd === 'inspect_profile') return attempts < 2 ? missing : signedIn
      if (cmd === 'install_codex_cli' && ++attempts === 1) throw 'Не удалось скачать Codex CLI.'
    })
    render(<App />)
    await user.click(await screen.findByText('Установить Codex CLI'))
    await screen.findByText('Не удалось скачать Codex CLI.')
    await user.click(screen.getByText('Установить вручную'))
    expect(screen.getByText('npm install -g @openai/codex')).toBeDefined()
    await user.click(screen.getByText('Повторить установку'))
    await screen.findByText('Открыть чат')
    expect(attempts).toBe(2)
  })

  it('guides a single enabled profile from missing CLI to the correct chat and model without sending', async () => {
    const user = userEvent.setup()
    const state = initial()
    const checks = [missing, loggedOut, signedIn]
    mock(state, cmd => {
      if (cmd === 'inspect_profile') return checks.shift()
      if (cmd === 'choose_profile') return [state, signedIn]
    })
    render(<App />)
    await screen.findByText('Установите Codex CLI')
    expect(screen.getByText('ChatGPT · 1')).toBeDefined()
    expect(screen.queryByText('Пул аккаунтов')).toBeNull()
    await user.click(screen.getByText('Проверить установку'))
    await user.click(await screen.findByText('Войти через ChatGPT'))
    expect(invoke).toHaveBeenCalledWith('login_profile', { project: 'atlas', profile: 'one', mode: 'browser', link: expect.anything() })
    expect(await screen.findByText(/one@example.org/)).toBeDefined()
    await user.click(screen.getByText('Открыть чат'))
    expect(invoke).toHaveBeenCalledWith('choose_profile', {
      choice: { project: 'atlas', profile: 'one', revision: 3, identity: 'demo', version: '1', remember: false },
    })
    expect((await screen.findByLabelText('Получатель') as HTMLSelectElement).value).toBe('one')
    expect(screen.getByText('Test Model')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('requires a fresh read before retrying login and leaves unrelated profiles alone', async () => {
    const user = userEvent.setup()
    const state = seed()
    const calls: string[] = []
    let finish!: () => void
    const next = new Promise(resolve => { finish = () => resolve(loggedOut) })
    mock(state, (cmd, args) => {
      if (cmd === 'inspect_profile') {
        calls.push(args.profile)
        if (args.profile === 'b') return signedIn
        return calls.filter(id => id === 'a').length === 1 ? loggedOut : next
      }
      if (cmd === 'login_profile') throw 'Вход остановлен'
    })
    render(<App />)
    await user.click(await screen.findByText('Подключить профиль'))
    await user.click(screen.getByText('Войти через ChatGPT'))
    await screen.findByText('Проверяем профиль…')
    expect(screen.queryByText('Войти через ChatGPT')).toBeNull()
    await act(async () => finish())
    await screen.findByText('Вход остановлен')
    expect(calls).toEqual(['a', 'b', 'a'])
  })

  it('keeps the existing chat and opens the new profile with the correct terminal command', async () => {
    const user = userEvent.setup()
    const state = seed()
    state.profiles[1]!.enabled = false
    mock(state, (cmd, args) => {
      if (cmd === 'apply_change') return { ...state, profiles: [...state.profiles, initial().profiles[2]] }
      if (cmd === 'inspect_profile') return args.profile === 'one' ? loggedOut : signedIn
    })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Добавить профиль'))
    await user.type(screen.getByPlaceholderText('Рабочий'), '1')
    await user.click(screen.getByText('Продолжить'))
    await screen.findByText('Войти через ChatGPT')
    await user.click(screen.getByText('Войти через терминал'))
    expect(screen.getByText(loggedOut.login)).toBeDefined()
    await user.click(screen.getByText('Все профили'))
    await user.click(screen.getByText('Как подключить'))
    expect(screen.getByText('ChatGPT · 1')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('login_profile', expect.anything())
  })

  it('does not replace an authenticated profile with an exhausted quota', async () => {
    const user = userEvent.setup()
    mock(initial(), cmd => cmd === 'inspect_profile' ? { ...signedIn, ready: false, reason: 'Лимит исчерпан' } : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await screen.findByText('Вход выполнен, чат недоступен')
    expect(screen.queryByText('Войти через ChatGPT')).toBeNull()
    expect(screen.queryByText('Открыть чат')).toBeNull()
  })

  it('cancels a phone verification wait for just this profile and allows a new attempt', async () => {
    const user = userEvent.setup()
    let cancel: () => void = () => {}
    mock(initial(), cmd => {
      if (cmd === 'inspect_profile') return loggedOut
      if (cmd === 'login_profile') return new Promise((_, reject) => { cancel = () => reject('Вход остановлен') })
      if (cmd === 'cancel_turn') cancel()
    })
    render(<App />)
    await user.click(await screen.findByText('Войти через ChatGPT'))
    await user.click(screen.getByText('OpenAI просит номер телефона'))
    expect(screen.getByText(/подтвердить номер телефона отдельно от входа/)).toBeDefined()
    expect(document.querySelector('input[type=password],input[type=tel]')).toBeNull()
    await user.click(screen.getByText('Все профили'))
    await user.click(screen.getByText('Чат'))
    await user.click(screen.getByLabelText('Настройки'))
    await user.click(screen.getByText('Готово'))
    await user.click(screen.getByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Продолжить вход'))
    await user.click(screen.getByText('Остановить вход'))
    expect(invoke).toHaveBeenCalledWith('cancel_turn', { operation: 'login:one' })
    await screen.findByText('Вход остановлен')
    expect(screen.getByText('Войти через ChatGPT')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
  })

  it('keeps the guide visible when the account changes before selecting the chat', async () => {
    const user = userEvent.setup()
    let authorized = false
    mock(initial(), cmd => {
      if (cmd === 'inspect_profile') return authorized ? signedIn : loggedOut
      if (cmd === 'login_profile') authorized = true
      if (cmd === 'choose_profile') throw 'Получатель изменился'
    })
    render(<App />)
    await user.click(await screen.findByText('Войти через ChatGPT'))
    await user.click(await screen.findByText('Открыть чат'))
    await screen.findByText('Получатель изменился')
    expect(screen.getByText('Можно начать чат')).toBeDefined()
    expect(screen.queryByLabelText('Сообщение')).toBeNull()
  })

  it('keeps names and addresses masked in the guide, including the selector', async () => {
    const user = userEvent.setup()
    localStorage.setItem('daily-settings', JSON.stringify({ masked: true }))
    const state = initial()
    state.profiles[2]!.name = 'private@example.org'
    mock(state, cmd => cmd === 'inspect_profile' ? signedIn : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Как подключить'))
    await screen.findByText('Можно начать чат')
    expect(document.body.textContent).not.toContain('example.org')
  })

  it('prevents login outside a restricted project even for an enabled profile', async () => {
    const user = userEvent.setup()
    const state = initial()
    state.projects[0]!.restricted = true
    mock(state, cmd => cmd === 'inspect_profile' ? loggedOut : undefined)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByText('Войти через ChatGPT'))
    expect(screen.getByText('Профиль недоступен в этом проекте')).toBeDefined()
    expect(invoke).not.toHaveBeenCalledWith('login_profile', expect.anything())
  })

  it('preserves the history of the same identity across restarts without showing stale data for another login', async () => {
    const user = userEvent.setup()
    let status = { ...signedIn, windows: [{ label: '5 ч', left: 12, reset: null }] }
    mock(initial(), cmd => cmd === 'inspect_profile' ? status : undefined)
    const first = render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await screen.findByText(/5 ч · осталось 12%/, { selector: 'li' })
    expect(screen.getByLabelText('Скрыть уведомление').closest('.app-notifications')).not.toBeNull()
    await user.click(screen.getByText('Как подключить'))
    expect(screen.queryByLabelText('Скрыть уведомление')).toBeNull()
    await user.click(screen.getByText('Все профили'))
    expect(screen.getByLabelText('Скрыть уведомление')).toBeDefined()
    first.unmount()
    status = { ...status, checkedAt: 2, windows: [{ label: '5 ч', left: 80, reset: null }] }
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await screen.findByText(/5 ч · осталось 12%/, { selector: 'li' })
    status = { ...status, identity: 'different', checkedAt: 3, user: 'two@example.org' }
    await user.click(screen.getByLabelText('Обновить список'))
    await screen.findByText(/two@example.org/)
    expect(screen.queryByText(/5 ч · осталось 12%/)).toBeNull()
  })
})

it('supports Command shortcuts and restores keyboard focus after closing a popup', async () => {
  const user = userEvent.setup()
  render(<App />)
  await screen.findByText('Чем могу помочь?')
  const settings = screen.getByLabelText('Настройки')
  settings.focus()
  await user.keyboard('{Enter}')
  screen.getByRole('button', { name: 'Общие' }).focus()
  await user.keyboard('{End}')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Резервные копии' }))
  await user.keyboard('{Home}{ArrowDown}{Enter}')
  expect(await screen.findByRole('heading', { name: 'Оформление' }, { timeout: 4000 })).toBeDefined()
  await user.click(screen.getByText('Готово'))
  expect(document.activeElement).toBe(settings)
  await user.keyboard('{Meta>}2{/Meta}')
  await screen.findByText('Пул аккаунтов')
  await user.keyboard('{Meta>}1{/Meta}')
  await screen.findByText('Чем могу помочь?')
  await user.keyboard('{Meta>}k{/Meta}')
  expect(document.activeElement).toBe(screen.getByLabelText('Поиск чатов'))
  await user.keyboard('{Escape}')
  expect(invoke).not.toHaveBeenCalledWith('send_message', expect.anything())
})

it('invalidates cached quotas on a short resume and coalesces pageshow and focus', async () => {
  const state = seed()
  state.profiles[1]!.enabled = false
  let probes = 0
  let done!: () => void
  const pause = new Promise<void>(resolve => { done = resolve })
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
    if (cmd === 'workspace') return state
    if (cmd !== 'inspect_profile') return false
    if (++probes > 1) await pause
    return { user: 'A', identity: 'A', plan: 'Pro', ready: true, models: [], checkedAt: Math.floor(Date.now() / 1000),
      windows: [{ label: '5 ч', reset: null, left: probes === 1 ? 34 : 50 }] }
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('34%')
  await act(async () => {
    document.dispatchEvent(new Event('resume'))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    window.dispatchEvent(new Event('focus'))
  })
  expect(screen.queryByText('34%')).toBeNull()
  expect(screen.getByText(/Лимиты устарели/)).toBeDefined()
  await act(async () => done())
  await screen.findByText('50%')
  expect(probes).toBe(2)
})

describe('Context menus and project creation', () => {
  it('uses the right-clicked project even if another chat is active and requires confirmation', async () => {
    const user = userEvent.setup()
    const result = seed()
    result.revision++
    result.projects.pop()
    result.chats.pop()
    vi.mocked(invoke).mockResolvedValue(result)
    render(<App />)
    const target = await screen.findByTitle('Forma')
    const open = async () => {
      await user.pointer({ target, keys: '[MouseRight]' })
      await user.click(screen.getByRole('menuitem', { name: 'Удалить проект' }))
    }
    await open()
    expect(screen.getByText(/Проект «Forma»/)).toBeDefined()
    await user.click(screen.getByText('Отмена'))
    expect(invoke).not.toHaveBeenCalledWith('apply_change', expect.anything())
    await open()
    await user.click(screen.getByRole('button', { name: 'Удалить проект' }))
    expect(invoke).toHaveBeenCalledWith('apply_change', { revision: 3, change: { type: 'deleteProject', id: 'forma' } })
    await waitFor(() => expect(screen.queryByTitle('Forma')).toBeNull())
    expect(screen.getByTitle('Atlas')).toBeDefined()
  })

  it('cancels the native menu, supports keyboard dismissal and confirms chat removal', async () => {
    const user = userEvent.setup()
    const result = seed()
    result.chats.shift()
    result.revision++
    vi.mocked(invoke).mockResolvedValue(result)
    render(<App />)
    const row = await screen.findByTitle('Atlas / Новый чат')
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    await act(async () => { row.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
    expect(screen.getByRole('menu', { name: 'Действия с чатом' })).toBeDefined()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    await user.click(screen.getByLabelText('Действия с чатом Новый чат'))
    await user.click(screen.getByRole('menuitem', { name: 'Удалить чат' }))
    expect(invoke).not.toHaveBeenCalledWith('apply_change', expect.anything())
    await user.click(screen.getByRole('button', { name: 'Удалить чат' }))
    expect(invoke).toHaveBeenCalledWith('apply_change', { revision: 3, change: { type: 'deleteChat', id: 'atlas' } })
    expect(await screen.findByText('Начать чат')).toBeDefined()
  })

  it('autofills the folder name and submits only the selection token with the chosen project name', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockImplementation((async (cmd: string) => cmd === 'pick_project_folder'
      ? { token: 'chosen', paths: ['C:\\work\\Example','D:\\assets'] } : seed()) as typeof invoke)
    render(<App />)
    await user.click(await screen.findByLabelText('Новый проект'))
    await user.click(screen.getByText('Выбрать папку'))
    const name = await screen.findByDisplayValue('Example')
    expect(screen.getByText('2 · D:\\assets')).toBeDefined()
    await user.clear(name)
    await user.type(name, 'Demo')
    await user.click(screen.getByText('Создать'))
    expect(invoke).toHaveBeenCalledWith('apply_change', { revision: 3, folder: 'chosen', change: { type: 'createProject', name: 'Demo' } })
  })
})

describe('Per-profile proxy', () => {
  it('tests a draft with the selected lookup service, invalidates the result and saves only one account', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'test_proxy') return {ip:'192.0.2.7',city:'Sample',region:'Sample',country:'GB'}
      if (cmd === 'apply_change') return {...seed(),revision:4,proxies:{a:{enabled:true,endpoint:'socks5://localhost:1080',hasLogin:false}}}
    }) as typeof invoke)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(screen.getByLabelText('Прокси для «Студия»'))
    await user.click(screen.getByLabelText('Использовать прокси для этого профиля'))
    const address = screen.getByLabelText('Адрес и порт')
    fireEvent.change(address, {target:{value:'https://localhost:8443'}})
    expect(invoke).not.toHaveBeenCalledWith('test_proxy',expect.anything())
    await user.selectOptions(screen.getByLabelText('Сервис проверки IP'),'ipApi')
    await user.click(screen.getByText('Проверить прокси'))
    expect(await screen.findByText('192.0.2.7')).toBeDefined()
    expect(screen.getByText('Sample, GB')).toBeDefined()
    expect(invoke).toHaveBeenCalledWith('test_proxy',{profile:'a',service:'ipApi',settings:{
      endpoint:'https://localhost:8443',enabled:true,auth:{kind:'none'},
    }})
    fireEvent.change(address, {target:{value:'socks5://localhost:1080'}})
    expect(screen.queryByText('192.0.2.7')).toBeNull()
    await user.click(screen.getByRole('button',{name:'Сохранить'}))
    expect(invoke).toHaveBeenCalledWith('apply_change',{revision:3,change:{
      type:'setProxy',profile:'a',proxy:{endpoint:'socks5://localhost:1080',enabled:true,auth:{kind:'none'}},
    }})
    expect(await screen.findByText('SOCKS5')).toBeDefined()
    await user.click(screen.getByLabelText('Прокси для «Личный»'))
    expect((screen.getByLabelText('Использовать прокси для этого профиля') as HTMLInputElement).checked).toBe(false)
  })

  it('does not send a saved login to a changed proxy address', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockReset().mockResolvedValueOnce({...seed(),proxies:{a:{enabled:true,endpoint:'https://first.example:443',hasLogin:true}}}).mockResolvedValue([])
    render(<App />)
    await user.click(await screen.findByRole('button',{name:/Аккаунты/}))
    await user.click(screen.getByLabelText('Прокси для «Студия»'))
    expect(screen.getByText('Данные для входа сохранены на этом устройстве')).toBeDefined()
    fireEvent.change(screen.getByLabelText('Адрес и порт'),{target:{value:'second.example:443'}})
    expect((screen.getByLabelText('Пароль прокси') as HTMLInputElement).value).toBe('')
    expect((screen.getByText('Проверить прокси') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Account tools', () => {
  function mockPool() {
    const state = seed()
    state.chats[0]!.model = 'm'
    state.chats[0]!.effort = 'high'
    const checkedAt = Math.floor(Date.now() / 1000)
    const status = (id: string): Status => ({
      checkedAt, identity: 'login-' + id, version: '1', login: null, user: id, plan: 'Pro', space: '', reason: '',
      ready: id !== 'a',
      windows: [{ label: '5 ч', left: id === 'a' ? 0 : 73, reset: checkedAt + 600 }],
      models: id === 'a' ? [] : [
        { id: 'm', label: 'Model M', efforts: ['high'], preferred: 'high', default: true, images: true },
      ],
    })
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'history') return []
      if (cmd === 'project_memory') return [{id:'quota', version:'1',decision:'Quota handoff',author:'Web 1',source:'A',updated:1,created:1,visibility:'project'}]
      if (cmd === 'approve_context') return 'reviewed'
      if (cmd === 'inspect_profile') return status(args.profile)
      if (cmd === 'choose_profile') return [state, status(args.choice.profile)]
    }) as typeof invoke)
  }

  it('dismisses the suggestion for this chat in both views without changing its account', async () => {
    mockPool()
    const user = userEvent.setup()
    render(<App />)
    const close = 'Скрыть предложение сменить аккаунт'
    await user.click(await screen.findByLabelText(close))
    expect(screen.queryByLabelText(close)).toBeNull()
    await user.click(screen.getByRole('button', { name: /Аккаунты/ }))
    await screen.findByText('Доступность моделей')
    expect(screen.queryByLabelText(close)).toBeNull()
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'choose_profile')).toBe(false)
  })

  it('offers the verified Web recipient with project memory when the current account runs out of quota', async () => {
    mockPool()
    saveLink(undefined,'atlas',1,{profile:'a',identity:'login-a'})
    saveLink(undefined,'atlas',2,{profile:'b',identity:'login-b'})
    render(<App />)
    const button=await screen.findByRole('button',{name:'Проверить переход на «Личный»'})
    expect(button.closest('.account-suggestion')?.textContent).toContain('Личный · Web 2')
    fireEvent.click(screen.getByText('С памятью'))
    fireEvent.click(button)
    expect((await screen.findByLabelText('Предпросмотр памяти') as HTMLTextAreaElement).value).toContain('Quota handoff')
    fireEvent.click(screen.getByText('Проверить в чате Pult · Личный'))
    await screen.findByRole('dialog',{name:'Перейти в Личный'})
    expect(invoke).not.toHaveBeenCalledWith('choose_profile',expect.anything())
    fireEvent.click(screen.getByText('Перейти с контекстом'))
    await screen.findByLabelText('Убрать контекст')
    expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('b')
    expect(invoke).toHaveBeenCalledWith('approve_context',{review:expect.objectContaining({
      identity:'login-b',profile:'b',memory:{project:'atlas',model:'m',records:[{id:'quota',version:'1'}]}
    })})
    expect(invoke).not.toHaveBeenCalledWith('send_message',expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('web_chat',expect.anything())
  })

  it('offers a compatible account at zero quota and switches only after confirmation', async () => {
    mockPool()
    const user = userEvent.setup()
    render(<App />)
    const review = await screen.findByRole('button', { name: 'Проверить переход на «Личный»' })
    expect(await screen.findByText('5 ч · лимит исчерпан')).toBeDefined()
    await user.click(review)
    expect(await screen.findByRole('dialog', { name: 'Перейти в Личный' })).toBeDefined()
    expect(screen.getByText(/Модель после перехода · Model M · Высокий/)).toBeDefined()
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'choose_profile')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Перейти' }))
    await waitFor(() => expect((screen.getByLabelText('Получатель') as HTMLSelectElement).value).toBe('b'))
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'send_message')).toBe(false)
  })

  it('refreshes only the requested model list and removes stored points on clear', async () => {
    mockPool()
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Аккаунты/ }))
    await user.click(await screen.findByText('Доступность моделей'))
    expect(await screen.findByText('Высокий · Поддерживает изображения')).toBeDefined()
    expect(screen.getByText('Список моделей не подтверждён')).toBeDefined()
    vi.mocked(invoke).mockClear()
    await user.click(screen.getByLabelText('Проверить модели для «Личный»'))
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'inspect_profile')).toEqual([
      ['inspect_profile', { profile: 'b' }],
    ])
    expect(await screen.findByRole('slider')).toBeDefined()
    await user.click(screen.getByText('Очистить журнал'))
    expect(screen.queryByRole('slider')).toBeNull()
  })
})

describe('Draft management', () => {
  function prepare() {
    const data = seed()
    data.draftScope = 'ui'
    data.chats[0]!.title = 'Design'
    const status = (id: string) => ({
      models: [{ id: 'm', label: 'Model', default: true, efforts: [], preferred: null }],
      ready: true, version: '1', identity: id + '-login', user: 'user', plan: 'Pro', windows: [],
    })
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return data
      if (cmd === 'inspect_profile') return status(args.profile)
      if (cmd === 'choose_profile') return [data, status(args.choice.profile)]
    }) as typeof invoke)
    return data
  }

  it('keeps submissions in order when the last preview disappears', () => {
    const additions = [{ after: 105, text: 'first' }, { after: 105, text: 'second', pending: true }]
    const { rerender } = render(<Steps live offset={104} additions={additions} preview="note" />)
    const order = () => Array.from(document.querySelectorAll('.step-list .question'), el => el.textContent)
    expect(order()).toEqual(['first', 'second'])
    rerender(<Steps live offset={104} additions={additions} />)
    expect(order()).toEqual(['first', 'second'])
    expect(screen.getByText('second').closest('.follow-up')?.getAttribute('aria-busy')).toBe('true')
  })

  it('shows saved follow-ups between the right groups of steps on reopening a project', async () => {
    const data = seed()
    data.chats[0]!.turns = 1
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
      if (cmd === 'workspace') return data
      if (cmd === 'history') return [{
        id: 12, text: 'Start\n\nMore', profile: 'a', created: 1, state: 'done', answer: 'Done',
        steps: ['Before', 'After'], timeline: { stepOffset: 3, followUps: [{ length: 4, files: 1, after: 4 }] },
        attachments: [{ name: 'more.txt' }],
      }]
    }) as typeof invoke)
    render(<App />)
    await screen.findByText('More')
    const rows = document.querySelectorAll('.feed .question, .feed .step-note, .feed .file-strip')
    expect(Array.from(rows, item => item.textContent)).toEqual(['Start', 'Before', 'more.txt', 'More', 'After'])
  })

  it('hides other logins and restricted projects, and confirms a temporary account switch', async () => {
    prepare()
    localStorage.setItem('pult.draft.v1:ui:["atlas","a","old"]', 'different sign-in')
    localStorage.setItem('pult.draft.v1:ui:["forma","b","b-login"]', 'forbidden project')
    localStorage.setItem('pult.draft.v1:ui:["atlas","a","a-login"]', 'keep in A')
    localStorage.setItem('pult.draft.v1:ui:["atlas","b","b-login"]', 'pending text')
    render(<App />)
    await screen.findByText('Model')
    fireEvent.click(screen.getByRole('button', { name: 'Черновики' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Черновики' }))
    await dialog.findByText('pending text')
    expect(dialog.queryByText('different sign-in')).toBeNull()
    expect(dialog.queryByText('forbidden project')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: 'Открыть черновик в чате «Design» · Личный' }))
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'choose_profile')).toBe(false)
    fireEvent.click(dialog.getByText('Перейти'))
    await screen.findByDisplayValue('pending text')
    expect(localStorage.getItem('pult.draft.v1:ui:["atlas","a","a-login"]')).toBe('keep in A')
    expect(invoke).toHaveBeenCalledWith('choose_profile', { choice: expect.objectContaining({
      project: 'atlas', profile: 'b', identity: 'b-login', remember: false,
    }) })
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd.startsWith('send_'))).toBe(false)
  })

  it('can remove files only, cancel a discard and then delete just the chosen draft', async () => {
    prepare()
    render(<App />)
    await screen.findByText('Model')
    const field = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
    fireEvent.change(field, { target: { value: 'Keep my text' } })
    fireEvent.paste(field, { clipboardData: { files: [new File(['document body'], 'demo.txt')] } })
    await screen.findByText('demo.txt')
    fireEvent.click(screen.getByRole('button', { name: 'Черновики' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Черновики' }))
    fireEvent.click(dialog.getByText('Убрать вложения'))
    fireEvent.click(dialog.getByText('Убрать вложения'))
    expect(dialog.queryByText('demo.txt')).toBeNull()
    expect(dialog.getByText('Текст сохранён на устройстве')).toBeTruthy()
    fireEvent.click(dialog.getByLabelText('Удалить черновик'))
    fireEvent.click(dialog.getByText('Отмена'))
    expect(field.value).toBe('Keep my text')
    fireEvent.click(dialog.getByLabelText('Удалить черновик'))
    fireEvent.click(dialog.getByText('Удалить черновик'))
    expect(field.value).toBe('')
    expect(dialog.getByText('Черновиков нет')).toBeTruthy()
    expect(localStorage.getItem('pult.draft.v1:ui:["atlas","a","a-login"]')).toBeNull()
  })
})

describe('Agent permissions', () => {
  it('can save permissions during a reply and return to inherited rules', async () => {
    const data = seed()
    data.projects[0]!.files = '/work/atlas'
    const full = Object.fromEntries(rights.map(k => [k, 'allow'])) as Rules
    const restricted = Object.fromEntries(rights.map(k => [k, k === 'read' ? 'allow' : 'deny'])) as Rules
    const normal: Rules = { ...restricted, write: 'allow', build: 'ask', terminal: 'ask' }
    data.permissions = { defaults: normal, projects: {}, presets: { full, restricted, normal } }
    vi.mocked(invoke).mockReset().mockResolvedValueOnce(data)
    render(<App />)
    const badge = await screen.findByRole('button', { name: 'Права агента · Обычный' })
    expect(badge.textContent).toBe('')
    expect(badge.closest('.route')).toBeTruthy()
    expect(badge.classList.contains('agent-badge')).toBe(false)
    act(() => useStreams.setState({ jobs: { atlas: {
      operation: 'op', profile: 'a', identity: 'a', text: 'test', rows: [], started: Date.now(),
      answer: '', steps: [], accepted: true,
    } } }))
    fireEvent.click(badge)
    expect(await screen.findByText(/Сохранённые права действуют/)).toBeDefined()
    const group = await screen.findByRole('group', { name: 'Наборы разрешений' })
    const filters = within(screen.getByRole('group', { name: 'Фильтр прав' }))
    fireEvent.click(filters.getByRole('button', { name: /Спрашивать 2/ }))
    expect(screen.queryByLabelText('Чтение файлов проекта')).toBeNull()
    expect(screen.getByLabelText('Прочие команды терминала')).toBeTruthy()
    fireEvent.click(filters.getByRole('button', { name: /Все права 14/ }))
    fireEvent.click(within(group).getByText('Полный доступ'))
    expect(screen.getByText(/Программы запускаются с вашими/)).toBeDefined()
    fireEvent.click(within(group).getByText('Ограниченный'))
    expect((screen.getByLabelText('Прочие команды терминала') as HTMLSelectElement).value).toBe('deny')
    expect(screen.getByText('Изменений к сохранению · 3')).toBeTruthy()
    vi.mocked(invoke).mockResolvedValueOnce({
      ...data, revision: 4, permissions: { ...data.permissions, projects: { atlas: restricted } },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await screen.findByText('Права сохранены')
    expect(invoke).toHaveBeenCalledWith('save_permissions', { revision: 3, project: 'atlas', rules: restricted })
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть общие правила' }))
    vi.mocked(invoke).mockResolvedValueOnce({ ...data, revision: 5 })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await screen.findByText('Права сохранены')
    expect(invoke).toHaveBeenCalledWith('save_permissions', { revision: 4, project: 'atlas', rules: null })
  })

  it('allows one command without remembering the category', () => {
    const prompt = { id: 'random', right: 'build', detail: 'cargo test', host: true, once: [] } as const
    render(<PermissionCard operation="op" prompt={prompt} project="Atlas" profile="Work" />)
    fireEvent.click(screen.getByText('Разрешить один раз'))
    expect(invoke).toHaveBeenCalledWith('answer_permission', { operation: 'op', id: 'random', decision: 'once' })
  })

  it('shows which permission is saved and which is only for this run', () => {
    const prompt = { id: 'install', right: 'install', detail: 'npm ci', host: true, once: ['network'] } as const
    render(<PermissionCard operation="op" prompt={prompt} project="Atlas" profile="Work" />)
    expect(screen.getByText('Установка и обновление пакетов')).toBeDefined()
    expect(screen.getByText(/Дополнительно только на этот раз.*сеть/)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Всегда разрешать' }))
    expect(invoke).toHaveBeenCalledWith('answer_permission', { operation: 'op', id: 'install', decision: 'always' })
  })
})

it('keeps global errors out of the header and chat panes and clears them without resetting drafts', async () => {
  render(<App />)
  const field = await screen.findByLabelText('Сообщение')
  fireEvent.change(field, { target:{ value:'Stay here' } })
  const tabs = screen.getByRole('tablist')
  const panel = screen.getByRole('tabpanel')
  act(() => useWorkspace.setState({ error:'Workspace notification' }))
  const alert = screen.getByRole('alert')
  expect(alert.closest('.app-notifications')).not.toBeNull()
  expect(alert.closest('.panes, .topline')).toBeNull()
  fireEvent.click(within(alert).getByLabelText('Скрыть уведомление'))
  expect(screen.queryByText('Workspace notification')).toBeNull()
  expect(screen.getByRole('tablist')).toBe(tabs)
  expect(screen.getByRole('tabpanel')).toBe(panel)
  expect(screen.getByDisplayValue('Stay here')).toBe(field)
})

it('shares tabs across projects, uses each pane’s permissions and creates chats in the pane owner’s folder', async () => {
  let state = { ...seed(), draftScope: 'shared' }
  state.chats[0]!.title = 'Design'
  state.chats[1]!.title = 'Build'
  state.chats[1]!.group = 'tasks'
  state.projects[1]!.groups = [{id:'tasks', name:'Tasks'}]
  vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string) => {
    if (cmd === 'workspace') return state
    if (cmd === 'apply_change') {
      const row = { ...state.chats[1]!, id:'new', title:'New task' }
      state = { ...state, revision:4, chats:[...state.chats, row] }
      return state
    }
    return []
  }) as typeof invoke)
  const app = render(<App />)
  await screen.findByRole('tab', {name:'Design'})
  expect(screen.getAllByRole('tab')).toHaveLength(1)
  fireEvent.click(screen.getByTitle('Forma'))
  const tab = (name:string) => screen.getByRole('tab', {name})
  expect(tab('Build').getAttribute('aria-description')).toBe('Forma')
  fireEvent.click(tab('Design'))
  expect(useWorkspace.getState()).toMatchObject({projectId:'atlas',chatId:'atlas'})
  fireEvent.keyDown(window, {code:'Tab',ctrlKey:true})
  expect(useWorkspace.getState()).toMatchObject({projectId:'forma',chatId:'forma'})
  fireEvent.click(screen.getByRole('button',{name:'Два чата рядом'}))
  const options = (name:string) => Array.from(screen.getByRole('tabpanel', {name})
    .querySelectorAll<HTMLOptionElement>('.route select option'), o => o.value)
  expect(options('Build')).toEqual(['auto','local','a','connect-web'])
  expect(options('Design')).toEqual(['auto','local','a','b','connect-web'])
  fireEvent.pointerDown(screen.getByRole('tabpanel',{name:'Design'}))
  expect(useWorkspace.getState().projectId).toBe('atlas')
  expect(options('Build')).toEqual(['auto','local','a','connect-web'])
  fireEvent.click(screen.getAllByLabelText('Новая вкладка чата')[0]!)
  await screen.findByRole('tab', {name:'New task',selected:true})
  expect(invoke).toHaveBeenCalledWith('apply_change', {revision:3, change:{type:'createChat',project:'forma',group:'tasks'}})
  expect(useWorkspace.getState().projectId).toBe('forma')
  app.unmount()
  useWorkspace.setState({ data:null, projectId:'', chatId:'' })
  render(<App />)
  await screen.findByRole('tab', {name:'New task',selected:true})
  expect(screen.getAllByRole('tablist')).toHaveLength(2)
  expect(screen.getAllByRole('tab')).toHaveLength(3)
  fireEvent.click(screen.getByRole('button',{name:'Два чата рядом'}))
  fireEvent(tab('Design'),new MouseEvent('auxclick',{button:1,bubbles:true}))
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  expect(useWorkspace.getState().chatId).toBe('new')
  fireEvent.keyDown(window, {code:'KeyT',ctrlKey:true,shiftKey:true})
  expect(useWorkspace.getState().chatId).toBe('atlas')
  fireEvent.keyDown(window, {code:'KeyW',ctrlKey:true})
  expect(useWorkspace.getState().projectId).toBe('forma')
})

it('resizes only adjacent chat panes, keeps tabs aligned and restores widths', async () => {
  const state = {...seed(),draftScope:'widths'}
  state.chats.push({...state.chats[0]!,id:'logs',title:'Logs'})
  const key = 'pult.tabs:["widths"]'
  const panes = ['atlas','forma','logs'].map(active=>({tabs:[active],active}))
  localStorage.setItem(key,JSON.stringify({panes,focus:'atlas',closed:[]}))
  vi.mocked(invoke).mockReset().mockImplementation(async cmd => cmd === 'workspace' ? state : [])
  const app = render(<App />)
  const handle = await screen.findByRole('separator',{name:'Изменить ширину панелей 1 и 2'})
  const initialChat = useWorkspace.getState().chatId
  const weights = (selector='.chat-pane') => Array.from(document.querySelectorAll<HTMLElement>(selector),node=>Number(node.style.flexGrow))
  const ratios = () => {
    const sizes = weights()
    return sizes.map(w=>Math.round(w / sizes.reduce((a,b)=>a+b,0) * 1200))
  }
  document.querySelectorAll<HTMLElement>('.chat-pane').forEach((node,i)=>{
    node.getBoundingClientRect = () => ({width:ratios()[i]} as DOMRect)
  })
  handle.setPointerCapture = vi.fn()
  const down = {pointerId:5,isPrimary:true,button:0,clientX:400}
  fireEvent.pointerDown(handle,down)
  fireEvent.pointerMove(handle,{...down,clientX:470})
  expect(ratios()).toEqual([470,330,400])
  expect(weights('.pane-bars > .pane-bar')).toEqual(weights())
  expect(JSON.parse(localStorage.getItem(key)!).panes[0].weight).toBeUndefined()
  fireEvent.pointerCancel(handle,down)
  expect(ratios()).toEqual([400,400,400])
  fireEvent.pointerDown(handle,down)
  fireEvent.pointerUp(handle,{...down,clientX:1000})
  expect(ratios()).toEqual([520,280,400])
  fireEvent.doubleClick(handle)
  expect(ratios()).toEqual([400,400,400])
  fireEvent.keyDown(handle,{key:'ArrowLeft',shiftKey:true})
  expect(ratios()).toEqual([360,440,400])
  // A narrow window temporarily clamps all panes to their CSS minimum.
  document.querySelectorAll<HTMLElement>('.chat-pane').forEach(node => {
    node.getBoundingClientRect = () => ({width:280} as DOMRect)
  })
  fireEvent.pointerDown(handle,down)
  fireEvent.pointerMove(handle,{...down,clientX:480})
  fireEvent.pointerUp(handle,{...down,clientX:480})
  expect(ratios()).toEqual([360,440,400])
  fireEvent.keyDown(handle,{key:'ArrowRight'})
  expect(ratios()).toEqual([360,440,400])
  expect(useWorkspace.getState().chatId).toBe(initialChat)
  app.unmount()
  useWorkspace.setState({ data:null, projectId:'', chatId:'' })
  render(<App />)
  await screen.findByRole('separator',{name:'Изменить ширину панелей 1 и 2'})
  expect(ratios()).toEqual([360,440,400])
  fireEvent.pointerDown(screen.getAllByRole('tabpanel')[1]!)
  expect(ratios()).toEqual([360,440,400])
  document.querySelectorAll<HTMLElement>('.chat-pane').forEach(node => {
    node.getBoundingClientRect = () => ({width:280} as DOMRect)
  })
  fireEvent.doubleClick(screen.getByRole('separator',{name:'Изменить ширину панелей 2 и 3'}))
  expect(ratios()).toEqual([360,420,420])
})

it('merges legacy project layouts once, keeps closed tabs closed and restores an empty workspace', async () => {
  const state = { ...seed(), draftScope: 'legacy' }
  state.chats[0]!.title = state.chats[1]!.title = 'Plan'
  state.chats.push({ ...state.chats[0]!, id:'closed', title:'Hidden' })
  for (const id of ['atlas','forma']) {
    localStorage.setItem('pult.tabs:' + JSON.stringify(['legacy',id]), JSON.stringify({
      focus:id, panes:[{tabs:[id,id,'deleted'],active:id}], closed:['closed'],
    }))
  }
  vi.mocked(invoke).mockReset().mockImplementation(async cmd => cmd === 'workspace' ? state : [])
  const app = render(<App />)
  await screen.findByRole('tab', {name:'Atlas / Plan'})
  fireEvent.click(screen.getByRole('tab', {name:'Forma / Plan'}))
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  fireEvent.keyDown(window, {code:'KeyW',ctrlKey:true})
  expect(useWorkspace.getState().projectId).toBe('atlas')
  fireEvent.keyDown(window, {code:'KeyW',ctrlKey:true})
  expect(screen.queryByRole('tab')).toBeNull()
  app.unmount()
  useWorkspace.setState({ data:null, projectId:'', chatId:'' })
  render(<App />)
  await screen.findByText('Нет открытых вкладок')
  fireEvent.click(screen.getByText('Открыть закрытую вкладку'))
  expect(screen.getAllByRole('tab')).toHaveLength(1)
  expect(useWorkspace.getState().chatId).toBe('atlas')
})

it('keeps global tabs accessible from a project without chats', async () => {
  const state = seed()
  state.chats.pop()
  vi.mocked(invoke).mockReset().mockResolvedValueOnce(state).mockResolvedValue([])
  render(<App />)
  fireEvent.click(await screen.findByTitle('Forma'))
  expect(screen.queryByRole('tabpanel')).toBeNull()
  fireEvent.click(screen.getByRole('tab'))
  expect(screen.getByRole('tabpanel')).toBeDefined()
  expect(useWorkspace.getState().projectId).toBe('atlas')
})

it('removes open and recently closed tabs of a deleted project while keeping the other draft', async () => {
  const state = seed()
  state.chats[0]!.title = 'Design'
  state.chats[1]!.title = 'Build'
  state.chats.push({ ...state.chats[1]!, id:'old', title:'Old' })
  vi.mocked(invoke).mockReset().mockResolvedValueOnce(state).mockResolvedValue([])
  render(<App />)
  await screen.findByRole('tab', {name:'Design'})
  fireEvent.change(screen.getByLabelText('Сообщение'), {target:{value:'Keep my draft'}})
  fireEvent.click(screen.getByTitle('Forma'))
  fireEvent.click(screen.getAllByTitle('Forma / Old')[0]!)
  fireEvent.keyDown(window, {code:'KeyW',ctrlKey:true})
  fireEvent.click(screen.getByRole('button',{name:'Два чата рядом'}))
  expect(screen.getAllByRole('tabpanel')).toHaveLength(2)
  expect(useWorkspace.getState().projectId).toBe('forma')
  act(() => publish({ ...state, revision:4, projects:state.projects.slice(0,1), chats:state.chats.slice(0,1) }))
  fireEvent.keyDown(window, {code:'KeyT',ctrlKey:true,shiftKey:true})
  expect(screen.getAllByRole('tab')).toHaveLength(1)
  expect(screen.getByDisplayValue('Keep my draft')).toBeDefined()
  expect(useWorkspace.getState()).toMatchObject({projectId:'atlas',chatId:'atlas'})
})

it('applies tab settings live and keeps them after relaunch', async () => {
  vi.mocked(invoke).mockReset().mockImplementation(async cmd => cmd === 'workspace' ? seed() : [])
  const app = render(<App />)
  fireEvent.contextMenu(await screen.findByRole('tab'))
  fireEvent.click(await screen.findByText('Настроить вкладки'))
  const strip = () => document.querySelector<HTMLElement>('.pane-bars')!
  fireEvent.change(screen.getByRole('slider'), {target:{value:'180'}})
  fireEvent.click(screen.getByText('Показывать значки проектов'))
  expect(strip().dataset.icons).toBe('false')
  expect(strip().style.getPropertyValue('--tab-width')).toBe('180px')
  app.unmount()
  render(<App />)
  await screen.findByRole('tab')
  expect(strip().dataset.icons).toBe('false')
  fireEvent.contextMenu(screen.getByRole('tab'))
  fireEvent.click(await screen.findByText('Настроить вкладки'))
  fireEvent.click(screen.getByText('Сбросить настройки вкладок'))
  expect(strip().dataset.icons).toBe('true')
  expect(strip().style.getPropertyValue('--tab-width')).toBe('220px')
})

it('creates a fresh tab in the chosen pane even when its current chat is still empty', async () => {
  let state = seed()
  vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'workspace') return state
    if (cmd === 'apply_change' && args.change.type === 'createChat') {
      const row = { ...state.chats[0]!, id:'new-' + state.revision, title:'Tab ' + state.revision }
      state = { ...state, revision:state.revision + 1, chats:[...state.chats, row] }
      return state
    }
    return []
  }) as typeof invoke)
  render(<App />)
  fireEvent.click(await screen.findByLabelText('Новая вкладка чата'))
  await screen.findByRole('tab', {name:'Tab 3'})
  fireEvent.click(screen.getByRole('button', {name:'Два чата рядом'}))
  const header = within(document.querySelector('header.topline')!)
  expect(header.getAllByRole('tablist')).toHaveLength(2)
  const other = within(header.getByRole('group', {name:'Панель чата 2'}))
  fireEvent.click(other.getByLabelText('Новая вкладка чата'))
  await screen.findByRole('tab', {name:'Tab 4', selected:true})
  const panels = screen.getAllByRole('tablist')
  expect(panels).toHaveLength(2)
  expect(within(panels[0]!).getByRole('tab', {name:'Tab 3', selected:true})).toBeDefined()
  expect(within(panels[1]!).getAllByRole('tab')).toHaveLength(2)
})

it('drags tabs into three panes, preserves drafts and toggles, and restores the layout', async () => {
  const state = { ...seed(), draftScope:'tabs' }
  const main = state.chats[0]!
  main.title = 'First'
  state.chats.push({ ...main, id:'other', title:'Second' }, { ...main, id:'third', title:'Third' })
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (name:string, args:any) => {
    if (name === 'workspace') return state
    if (name === 'inspect_profile') return { models:[{id:'m',label:'Model',default:true,efforts:[],preferred:null}],
      ready:true,version:'1',identity:args.profile,user:'user',plan:'Pro',windows:[] }
    return []
  }) as typeof invoke)
  const app = render(<App />)
  await screen.findByText('Model')
  const tab = (name:string) => screen.getByRole('tab', {name})
  const panel = (name:string) => within(screen.getByRole('tabpanel', {name}))
  const toggle = (name:string) => panel(name).getByRole('button', {name:'Субагенты Codex'})
  const edit = (name:string, value:string) => fireEvent.change(panel(name).getByLabelText('Сообщение'), {target:{value}})
  const drag = (name:string, target:HTMLElement, x:number) => {
    const dataTransfer = { setData:vi.fn(), types:['application/x-pult-chat'] }
    fireEvent.dragStart(tab(name), {dataTransfer})
    for (const type of ['dragover','drop']) {
      const event = new MouseEvent(type, {clientX:x,bubbles:true,cancelable:true})
      Object.defineProperty(event, 'dataTransfer', {value:dataTransfer})
      fireEvent(target, event)
    }
  }
  for (const title of ['Second','Third','First']) fireEvent.click(screen.getAllByTitle('Atlas / ' + title)[0]!)
  edit('First','Draft 1')
  fireEvent.click(toggle('First'))
  drag('Third',tab('First'),-1)
  expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Third','First','Second'])
  expect(toggle('Third').getAttribute('aria-pressed')).toBe('false')
  edit('Third','Draft 3')
  const firstPane = screen.getByRole('region',{name:'Панель чата 1'})
  firstPane.getBoundingClientRect = () => new DOMRect(0,0,500,700)
  drag('First',screen.getByRole('tabpanel',{name:'Third'}),490)
  expect(screen.getAllByRole('tabpanel')).toHaveLength(2)
  expect(panel('First').getByDisplayValue('Draft 1')).toBeDefined()
  expect(toggle('First').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button',{name:'Разделить эту панель'}))
  expect(screen.getAllByRole('tabpanel')).toHaveLength(3)
  edit('Second','Draft 2')
  expect(panel('Third').getByDisplayValue('Draft 3')).toBeDefined()
  expect(panel('Second').getByDisplayValue('Draft 2')).toBeDefined()
  app.unmount()
  render(<App />)
  await screen.findAllByText('Model')
  expect(screen.getAllByRole('tabpanel')).toHaveLength(3)
  expect(toggle('First').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button',{name:'Закрыть вкладку «Second»'}))
  expect(screen.getAllByRole('tabpanel')).toHaveLength(2)
  fireEvent.click(screen.getAllByTitle('Atlas / Second')[0]!)
  expect(tab('Second').getAttribute('aria-selected')).toBe('true')
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'apply_change')).toBe(false)
})

it('keeps histories and drafts isolated when working in two chats', async () => {
  const state = seed()
  const main = state.chats[0]!
  main.turns = 1
  state.chats.push({ ...main, id:'other', title:'Second chat' })
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockReset().mockImplementation((async (name:string, args:any) => {
    if (name==='workspace') return state
    if (name==='history') return [{ id:1,profile:'a',text:'Question '+args.chat, answer:'Saved',state:'done',context:'' }]
    if (name==='inspect_profile') return { models:[{id:'m',label:'Model',default:true,efforts:[],preferred:null}],
      ready:true,version:'1',identity:args.profile,user:'user',plan:'Pro',windows:[] }
  }) as typeof invoke)
  render(<App />)
  await screen.findByText('Question atlas')
  fireEvent.click(screen.getAllByTitle('Atlas / Second chat')[0]!)
  await screen.findByText('Question other')
  fireEvent.click(screen.getByRole('tab',{name:'Новый чат'}))
  await screen.findByText('Question atlas')
  fireEvent.click(screen.getByRole('button',{name:'Два чата рядом'}))
  await screen.findByText('Question other')
  const editors=screen.getAllByLabelText<HTMLTextAreaElement>('Сообщение')
  expect(editors).toHaveLength(2)
  fireEvent.change(editors[0]!, {target:{value:'Left draft'}})
  fireEvent.change(editors[1]!, {target:{value:'Right draft'}})
  expect(editors.map(e => e.value)).toEqual(['Left draft','Right draft'])
  fireEvent.click(screen.getByRole('button',{name:'Два чата рядом'}))
  expect(screen.queryByText('Question other')).toBeNull()
  expect(screen.getByText('Question atlas')).toBeDefined()
  expect(screen.getByDisplayValue('Left draft')).toBeDefined()
})

describe('Project message queue', () => {
  it('pins the night pool to one explicitly armed background task', async () => {
    const run = await runningChat(false, undefined, true, true)
    const submits = () => vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='start_agent' || cmd==='send_message')
    expect(submits()[0]?.[1]).toMatchObject({night:true,pool:[{profile:'b',identity:'second',version:'1'}]})
    await run.finish()
    await screen.findByText('Reply 1')
    run.type('Next')
    fireEvent.keyDown(run.field,{key:'Enter'})
    await waitFor(()=>expect(submits()).toHaveLength(2))
    expect(submits()[1]?.[1]).not.toHaveProperty('pool')
    await run.finish()
  })

  it('updates the visible recipient after a handoff and leaves the unsent draft with its owner', async () => {
    const run = await runningChat(false, undefined, true, true)
    await run.finish()
    await screen.findByText('Reply 1')
    run.type('draft for A')
    const recipient = screen.getByLabelText('Получатель') as HTMLSelectElement
    const state = useWorkspace.getState().data!
    function receive(id:string, identity:string, turns:number) {
      act(()=>publish({...state, revision:state.revision+turns, chats:state.chats.map(c=>c.id==='atlas'
        ? {...c,turns,recipient:{id,identity}} : c)}))
    }
    receive('b','second',2)
    await waitFor(()=>expect(recipient.value).toBe('b'))
    expect(run.field.value).toBe('')
    receive('a','first',3)
    await waitFor(()=>expect(recipient.value).toBe('a'))
    expect(run.field.value).toBe('draft for A')
  })

  async function runningChat(delegating = false, dependency?: boolean, overnight = false, pool = false) {
    let state: Snapshot = { ...seed(), draftScope: 'queue-tests' }
    if (dependency !== undefined) {
      state.chats[0]!.title = 'Primary'
      state.chats.push({ ...state.chats[0]!, id:'sibling', title:'Build' })
    }
    let report!: (id: string, status: 'running' | 'done' | 'failed') => void
    let identity = 'first'
    let checking: Promise<void> | undefined
    let beforeDispatch: (() => Promise<void>) | undefined
    const rows: any[] = []
    const requests: any[] = []
    let finish!: (result?: 'done' | 'stopped' | 'rejected') => void
    let rejectNext = false
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockReset().mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'workspace') return state
      if (cmd === 'agent_tasks') return []
      if (cmd === 'night_status') return { enabled:overnight, online:overnight, entries:[] }
      if (cmd === 'tasks_succeeded') return dependency
      if (cmd === 'inspect_profile' && args.profile === 'a' && checking) await checking
      if (cmd === 'inspect_profile') return { models: [{ id:'m', label:'Test model', default:true, efforts:[], preferred:null }],
        ready:true, version:'1', identity:args.profile === 'a' ? identity : 'second', user:'user', plan:'Pro', windows:pool ? [{label:'5h',left:83,reset:null}] : [] }
      if (cmd === 'history') {
        if (beforeDispatch && args.chat === 'atlas' && rows.length && !useStreams.getState().jobs.atlas) await beforeDispatch()
        return args.chat === 'atlas' ? rows.slice() : []
      }
      if (cmd === 'send_message' || cmd === 'start_agent') {
        requests.push(args.request)
        if (rejectNext) { rejectNext = false; throw 'Rejected before startup' }
        report = (id, status) => args.stream.onmessage({ kind: 'action', value: {
          id: 'subagent:' + id, kind: 'subagent', status, detail: 'Agent ' + id + ' · m',
          durationMs: status === 'running' ? null : 65000,
        } })
        args.stream.onmessage({kind:'accepted'})
        return new Promise<void>((resolve, reject) => {
          finish = (result = 'done') => {
            if (result === 'rejected') { reject('Rejected'); return }
            rows.push({ id:rows.length+1, cursor:identity, profile:'a', text:args.request.text,
              answer:'Reply ' + (rows.length+1), state:result, context:'', error:'', created:123 })
            state = { ...state, revision:state.revision+1,
              chats:state.chats.map(c => c.id === 'atlas' ? {...c, turns:rows.length} : c) }
            if (result === 'done') resolve()
            else reject('Stopped')
          }
        })
      }
    }) as typeof invoke)
    render(<App />)
    await screen.findByText('Test model')
    const field = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
    const type = (value:string) => fireEvent.change(field, {target:{value}})
    type('First')
    if (overnight) fireEvent.click(await screen.findByRole('button', { name: 'Ночной режим для следующего запроса' }))
    if (pool) {
      fireEvent.click(await screen.findByRole('checkbox',{name:'Пул аккаунтов'}))
      fireEvent.keyDown(field, {key:'Enter'})
      expect(requests).toHaveLength(0)
      fireEvent.click(await screen.findByRole('button',{name:'Личный',pressed:false}))
      expect(screen.getByText('Студия → Личный')).toBeDefined()
    }
    if (delegating) fireEvent.click(screen.getByRole('button', { name: 'Субагенты Codex' }))
    fireEvent.keyDown(field, {key:'Enter'})
    await screen.findByLabelText('Остановить')
    return {
      report: (id: string, status: 'running' | 'done' | 'failed') => act(() => report(id, status)),
      field, type, requests, queue(value:string) {
        type(value)
        fireEvent.click(screen.getByText('В очередь'))
        expect(field.value).toBe('')
      },
      finish: (result?: 'done' | 'stopped') => act(async () => { finish(result) }),
      rejectNext: () => { rejectNext = true },
      holdQueueHistory: () => {
        let release!: () => void
        const wait = new Promise<void>(resolve => { release = resolve })
        const read = vi.fn(() => wait)
        beforeDispatch = read
        return { read, release }
      },
      delayCheck: () => {
        let resume!: () => void
        checking = new Promise<void>(resolve => { resume = resolve })
        return () => act(async () => { resume() })
      },
      changeLogin: () => { identity = 'different' },
    }
  }

  it.each([true, false])('waits for the selected operation and checks its outcome (%s)', async ok => {
    const run = await runningChat(false, ok)
    act(() => useStreams.setState(s => ({ jobs:{ ...s.jobs, sibling:{
      ...s.jobs.atlas!, operation:'peer-operation', text:'Private peer task',
    } } })))
    run.type('After build')
    fireEvent.click(screen.getByRole('button', {name:'Запустить после задач'}))
    const dialog = within(screen.getByRole('dialog', { name:'Запустить после задач' }))
    fireEvent.click(dialog.getByRole('checkbox', {name:/Build/}))
    fireEvent.click(dialog.getByText('В очередь'))
    await run.finish()
    await screen.findByText('Reply 1')
    expect(run.requests).toHaveLength(1)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'tasks_succeeded')).toBe(false)
    act(() => useStreams.setState(s => ({jobs:{ ...s.jobs, sibling:undefined }})))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('tasks_succeeded',
      { project:'atlas', tasks:[['sibling','peer-operation']] }))
    if (ok) {
      await waitFor(() => expect(run.requests).toHaveLength(2))
      expect(run.requests[1]).toMatchObject({text:'After build',context:'',profile:'a',chat:'atlas'})
      await run.finish()
      await screen.findByText('Reply 2')
    } else {
      await screen.findByText('Продолжить очередь')
      expect(run.requests).toHaveLength(1)
      expect(screen.getByText('After build')).toBeDefined()
    }
  })

  it('only arms one request for background continuation, even with a queued message', async () => {
    const run = await runningChat(false, undefined, true)
    expect(invoke).toHaveBeenCalledWith('start_agent', expect.objectContaining({night:true}))
    run.queue('Normal')
    await run.finish()
    await waitFor(() => expect(run.requests).toHaveLength(2))
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'start_agent')).toHaveLength(1)
    expect(run.requests[1].text).toBe('Normal')
    await run.finish()
    await screen.findByText('Reply 2')
    expect(screen.getByRole('button', { name: 'Ночной режим для следующего запроса' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('restores a valid child limit and ignores invalid settings', () => {
    for (const bad of ['', 'NaN', '0', '2.5', '9']) {
      localStorage.setItem('pult.subagents.max', bad)
      expect(subagentLimit()).toBe(4)
    }
    saveSubagentLimit(1)
    saveSubagentLimit(9)
    expect(subagentLimit()).toBe(1)
  })

  it('shows only reported children, updates each circle in place and keeps delegation on until explicitly turned off', async () => {
    saveSubagentLimit(8)
    const run = await runningChat(true)
    expect(run.requests[0].maxSubagents).toBe(8)
    const group = { name: 'Субагенты Codex' }
    expect(run.requests[0].subagents).toBe(true)
    expect(screen.getByRole('button', group).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('group', group)).toBeNull()
    run.report('1','running')
    run.report('2','running')
    const orbit = within(screen.getByRole('group', group))
    const first = orbit.getByRole('button', { name: /Agent 1/ })
    expect(first.querySelectorAll('.agent-wave i')).toHaveLength(5)
    fireEvent.click(first)
    expect(orbit.getByRole('status').textContent).toContain('Студия')
    run.report('1','done')
    run.report('2','failed')
    expect(first.getAttribute('data-state')).toBe('done')
    expect(orbit.getByRole('status').textContent).toContain('Активное время · 01:05')
    expect(first.querySelector('.agent-badge')?.textContent).toBe('01:05')
    expect(first.querySelector('.agent-wave')).toBeNull()
    expect(orbit.getByRole('button', { name: /Agent 2/ }).getAttribute('data-state')).toBe('failed')
    fireEvent.keyDown(document, { key:'Escape' })
    expect(orbit.queryByRole('status')).toBeNull()
    expect(orbit.getAllByRole('button')).toHaveLength(2)
    run.report('1','running')
    run.report('3','running')
    expect(first.getAttribute('data-state')).toBe('running')
    expect(first.querySelector('.agent-wave')).not.toBeNull()
    expect(orbit.getAllByRole('button')).toHaveLength(3)
    const toggle = screen.getByRole('button', group)
    fireEvent.contextMenu(toggle)
    fireEvent.scroll(document.querySelector('.archive')!)
    const menu = within(screen.getByRole('menu', { name: 'Максимум одновременных субагентов' }))
    expect(menu.getAllByRole('menuitemradio')).toHaveLength(8)
    expect(menu.getByRole('menuitemradio', { name: '8', checked: true })).toBe(document.activeElement)
    fireEvent.keyDown(document.activeElement!, {key:'ArrowUp'})
    expect(document.activeElement).toBe(menu.getByRole('menuitemradio', { name: '4' }))
    fireEvent.keyDown(document.activeElement!, {key:'Escape'})
    expect(screen.queryByRole('menu')).toBeNull()
    expect(subagentLimit()).toBe(8)
    const note = screen.getByText('Субагенты').closest('[role=note]')!
    fireEvent.contextMenu(note)
    fireEvent.keyDown(document.activeElement!, { key:'Escape' })
    expect(document.activeElement).toBe(note)
    fireEvent.contextMenu(toggle)
    fireEvent.click(screen.getByRole('menuitemradio', { name:'2' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(toggle.title).toContain('Лимит 2')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(run.requests[0].maxSubagents).toBe(8)
    run.queue('Also delegated')
    fireEvent.click(screen.getByRole('button', group))
    expect(screen.getByRole('button', group).getAttribute('aria-pressed')).toBe('false')
    await run.finish()
    await waitFor(() => expect(run.requests).toHaveLength(2))
    expect(run.requests[1].subagents).toBe(true)
    expect(run.requests[1].maxSubagents).toBe(2)
    expect(screen.queryByRole('group', group)).toBeNull()
    run.queue('Ordinary')
    await run.finish()
    await waitFor(() => expect(run.requests).toHaveLength(3))
    expect(run.requests[2].subagents).toBeUndefined()
    expect(run.requests[2].maxSubagents).toBeUndefined()
    await run.finish()
    await screen.findByText('Reply 3')
  })

  it('edits, deletes, reorders and dispatches once per success even in another project', async () => {
    const run = await runningChat()
    run.queue('Second')
    run.queue('Third')
    expect(screen.getAllByTitle('Очередь (2)').length).toBeGreaterThan(0)
    run.type('Discard')
    fireEvent.keyDown(run.field, {key:'Enter', ctrlKey:true})
    fireEvent.click(screen.getByLabelText('Удалить сообщение 3'))
    fireEvent.click(screen.getByLabelText('Переместить сообщение 2 выше'))
    fireEvent.click(screen.getByLabelText('Изменить сообщение 1'))
    fireEvent.change(screen.getByLabelText('Сообщение в очереди 1'), {target:{value:'Edited'}})
    fireEvent.click(screen.getByLabelText('Сохранить'))
    expect(run.requests.map(r => r.text)).toEqual(['First'])
    fireEvent.click(screen.getByText('Продолжить очередь'))
    run.type('Unsent next draft')
    fireEvent.click(screen.getByText('Forma'))
    await run.finish()
    await waitFor(() => expect(run.requests.map(r => r.text)).toEqual(['First','Edited']))
    expect(run.requests[1]).toMatchObject({ chat:'atlas', project:'atlas', profile:'a', identity:'first',
      context:'', fresh:false, approval:null, revision:4 })
    await run.finish()
    await waitFor(() => expect(run.requests.map(r => r.text)).toEqual(['First','Edited','Second']))
    await run.finish()
    await waitFor(() => expect(useStreams.getState().jobs.atlas).toBeUndefined())
    expect(new Set(run.requests.map(r => r.operation)).size).toBe(3)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'steer_turn')).toBe(false)
    expect(JSON.stringify(localStorage)).toContain('Unsent next draft')
  })

  it('pauses on interruption and requires a separate explicit retry for a rejected head', async () => {
    const run = await runningChat()
    run.queue('Waiting')
    await run.finish('stopped')
    await screen.findByText('Продолжить очередь')
    expect(run.requests).toHaveLength(1)
    run.rejectNext()
    fireEvent.click(screen.getByText('Продолжить очередь'))
    await screen.findByText('Rejected before startup')
    expect(run.requests).toHaveLength(2)
    expect(screen.getByText('Waiting')).toBeDefined()
    fireEvent.click(screen.getByText('Продолжить очередь'))
    await waitFor(() => expect(run.requests).toHaveLength(3))
    await run.finish()
    await screen.findByText('Reply 2')
    expect(screen.queryByLabelText('Очередь сообщений')).toBeNull()
  })

  it.each([true, false])('rechecks the login when a history read returns before the first wake event (changed=%s)', async changed => {
    const run = await runningChat()
    run.queue('After sleep')
    const held = run.holdQueueHistory()
    await run.finish()
    await waitFor(() => expect(held.read).toHaveBeenCalled())
    const completeCheck = run.delayCheck()
    vi.useFakeTimers({ toFake:['Date'] })
    try {
      vi.setSystemTime(Date.now() + 120_000)
      if (changed) run.changeLogin()
      await act(async () => held.release())
      expect(run.requests).toHaveLength(1)
      await act(async () => {
        document.dispatchEvent(new Event('resume'))
        window.dispatchEvent(new Event('focus'))
      })
      expect(run.requests).toHaveLength(1)
      await completeCheck()
      if (changed) {
        await screen.findByText('Чтобы увидеть очередь, вернитесь к исходному аккаунту.')
        expect(run.requests).toHaveLength(1)
      } else {
        await waitFor(() => expect(run.requests).toHaveLength(2))
        expect(run.requests[1]).toMatchObject({text:'After sleep',profile:'a',identity:'first'})
        await run.finish()
        await screen.findByText('Reply 2')
        expect(run.requests).toHaveLength(2)
      }
    } finally { vi.useRealTimers() }
  })

  it('waits for the post-turn profile check even if the previous quota was valid', async () => {
    const run = await runningChat()
    run.queue('Wait for verification')
    const completeCheck = run.delayCheck()
    await run.finish()
    await screen.findByText('Reply 1')
    expect(run.requests).toHaveLength(1)
    run.changeLogin()
    await completeCheck()
    await screen.findByText('Чтобы увидеть очередь, вернитесь к исходному аккаунту.')
    expect(run.requests).toHaveLength(1)
  })

  it('keeps waiting messages private when the authenticated login changes', async () => {
    const run = await runningChat()
    run.queue('Do not cross accounts')
    run.changeLogin()
    fireEvent.click(screen.getByLabelText('Обновить список'))
    await screen.findByText('Чтобы увидеть очередь, вернитесь к исходному аккаунту.')
    expect(screen.queryByText('Do not cross accounts')).toBeNull()
    expect(screen.queryByTitle(/Очередь \(1\)/)).toBeNull()
    await run.finish()
    await waitFor(() => expect(useStreams.getState().jobs.atlas).toBeUndefined())
    expect(run.requests).toHaveLength(1)
  })
})
