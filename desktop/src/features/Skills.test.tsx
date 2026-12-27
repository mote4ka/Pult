import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { invoke } from '@tauri-apps/api/core'
import { setLanguage } from '../i18n'
import { SkillSettings } from './Skills'
import { LocalSkills, refreshPacks, resetSkillSearch } from './SkillLibrary'
import { groups, isPackage, readLabels, type Skill } from './skillGroups'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn(() => false), Channel: class {} }))

beforeEach(() => {
  refreshPacks()
  resetSkillSearch()
  vi.resetAllMocks()
  localStorage.clear()
  setLanguage('en')
})
afterEach(() => { cleanup(); setLanguage('system') })
const profile = { id: 'one', name: 'Codex 1', provider: 'codex' as const, enabled: true, eventKind: null, eventDate: null }
function settings(profiles = [profile]) {
  return render(<SkillSettings profiles={profiles} pending={false} working={vi.fn()} initial="one" />)
}
function skill(name: string, dir = name): Skill {
  return { name, description: 'About ' + name, path: '/profile/skills/' + dir + '/SKILL.md', scope: 'user', enabled: true }
}

describe('shared skill library', () => {
  it('distinguishes origins, groups legacy folders and searches by repository', () => {
    const skills = [skill('one', 'noslop/skills/one'), skill('noslop-review'), skill('humanizer-text'),
      skill('flat'), { ...skill('a'), path: 'C:\\work\\.agents\\skills\\pult\\org+pack\\a\\SKILL.md' },
      { ...skill('b'), path: '/work/.agents/skills/pult/other+pack/b/SKILL.md' }]
    const filter = (query: string) => groups(skills, new Map(), query, true, s => s)
    expect(filter('org/pack').map(g => g.repo)).toEqual(['org/pack'])
    expect(filter('noslop')[0]?.rows.map(s => s.name)).toEqual(['noslop-review', 'one'])
    expect(filter('profile')).toEqual([])
    const manual = new Map([[skills[3]!.path, 'NoSlop']])
    expect(groups(skills, manual, 'noslop', false, s => s)[0]?.rows).toHaveLength(3)
    expect(filter('').map(g => g.label)).toEqual(['humanizer', 'noslop', 'pack', 'pack', ''])
  })

  it('keeps a package in the chat picker when only one member is enabled', () => {
    const rows = [skill('one','demo/one'), {...skill('two','demo/two'),enabled:false}]
    const group = groups(rows, new Map(), '', true, s => s)[0]!
    expect(isPackage(group)).toBe(true)
    expect(group.rows.map(row => row.name)).toEqual(['one'])
  })

  it('opens the shared library without contacting a profile and checks it on demand', async () => {
    const user = userEvent.setup()
    const packs = [{ repo:'a/b',revision:'rev',skills:[skill('one'),skill('two')] },
      {repo:'c/d',revision:'rev',skills:[skill('three')]}]
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'shared_skills') return packs
      if (cmd === 'sync_shared_skills') return 1
      throw new Error(cmd)
    }) as typeof invoke)
    settings()
    await screen.findByText('$three')
    expect(screen.getAllByRole('heading').map(h => h.textContent)).toEqual(['Packages 1','Standalone skills 1'])
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByLabelText('Profile')).toBeNull()
    expect(vi.mocked(invoke).mock.calls.map(c=>c[0])).toEqual(['shared_skills'])
    await user.click(screen.getByRole('button',{name:'Check and repair'}))
    expect(invoke).toHaveBeenCalledWith('sync_shared_skills',{profile:null})
    await screen.findByText('Restored skills (1)')
  })

  it('reuses a profile catalog and closed package rows, refreshes explicitly and invalidates on library changes', async () => {
    const user = userEvent.setup()
    const rows = Array.from({length:100}, (_,i) => skill('task'+i, 'tools/task'+i))
    vi.mocked(invoke).mockImplementation((async (cmd:string) =>
      cmd === 'codex_skills' ? {skills:rows,errors:[]} : []) as typeof invoke)
    settings()
    const profileTab = () => user.click(screen.getByRole('tab',{name:'By account'}))
    const sharedTab = () => user.click(screen.getByRole('tab',{name:'Shared skills'}))
    const reads = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'codex_skills').length
    await profileTab()
    await screen.findByText('tools')
    expect(screen.queryByText('$task99')).toBeNull()
    await sharedTab()
    await profileTab()
    await screen.findByText('tools')
    expect(reads()).toBe(1)
    await user.click(screen.getByRole('button',{name:'Refresh list'}))
    expect(reads()).toBe(2)
    await sharedTab()
    await user.click(screen.getByRole('button',{name:'Refresh list'}))
    await profileTab()
    await screen.findByText('tools')
    expect(reads()).toBe(3)
  })

  it('shows metadata while downloads are pending and puts the exact repository first', async () => {
    const user = userEvent.setup()
    const hits = ['owner/large', 'owner/unslop'].map(repo => ({repo, stars:1, topics:[],description:'test'}))
    vi.mocked(invoke).mockImplementation((async (cmd:string, args:any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:args.query.includes('unslop') ? hits : [], more:false}
      if (cmd === 'preview_skills') return new Promise(() => {})
    }) as typeof invoke)
    settings()
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    await user.type(screen.getByLabelText('Search GitHub'), 'unslop{Enter}')
    expect((await screen.findAllByText(/^owner\//)).map(el=>el.textContent)).toEqual(['owner/unslop','owner/large'])
    expect(screen.queryByRole('button',{name:/Install unslop/})).toBeNull()
  })

  it('searches GitHub for unslop, installs the exact matching ticket and keeps tag preferences', async () => {
    const user = userEvent.setup()
    const hit = (repo:string) => ({repo,stars:5,topics:['agent-skill'],description:'example'})
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return { hits:args.query.includes('unslop') ? [hit('a/unslop'),hit('b/writing')] : [], more:args.page === 1 }
      if (cmd === 'preview_skills') {
        const name = args.slot === 1 ? 'unslop' : 'unslop-review'
        return {repo:args.repo,ticket:'source-'+args.slot,revision:'abc',skipped:0,
          candidates:[{name,description:name,path:'SKILL.md',text:name,files:[]}]}
      }
    }) as typeof invoke)
    const page = settings()
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    await user.type(screen.getByLabelText('Search GitHub'), 'unslop{Enter}')
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop #agent-skill',page:1})
    await screen.findByRole('button',{name:'Install unslop-review'})
    await user.click(screen.getByRole('button',{name:'Install unslop'}))
    expect(invoke).toHaveBeenCalledWith('install_skills',{ticket:'source-1',paths:['SKILL.md']})
    expect(invoke).toHaveBeenCalledWith('preview_skills',{repo:'a/unslop',slot:1,batch:expect.any(String)})
    expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd==='codex_skills')).toBe(false)
    await user.click(screen.getByText('Next page'))
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop #agent-skill',page:2})
    const topics = screen.getByLabelText('GitHub topics')
    await user.clear(topics)
    await user.click(screen.getByText('Search'))
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop',page:1})
    await user.type(topics,'writing #agent-skills{Enter}')
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop #writing #agent-skills',page:1})
    page.unmount()
    settings()
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    expect((screen.getByLabelText('GitHub topics') as HTMLInputElement).value).toBe('writing #agent-skills')
  })

  it('preserves a manual grouping across remounts within its profile only', async () => {
    const user = userEvent.setup()
    const rows = [skill('plain'), skill('simple')]
    vi.mocked(invoke).mockImplementation((async (cmd: string) => cmd === 'codex_skills' ? {skills: rows, errors: []} : []) as typeof invoke)
    const page = settings()
    await user.click(screen.getByRole('tab', {name:'By account'}))
    await user.click(await screen.findByText('Group skills'))
    await user.type(screen.getByLabelText('Group name'), 'Humanizer')
    await user.click(screen.getByText('Select all'))
    await user.click(screen.getByText('Group (2)'))
    expect(readLabels('two').size).toBe(0)
    page.unmount()
    settings()
    await user.click(screen.getByRole('tab', {name:'By account'}))
    const group = (await screen.findByText('Humanizer')).closest('details')!
    expect(group.open).toBe(false)
    await user.click(screen.getByText('Humanizer'))
    expect(screen.getAllByRole('switch')).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Search skills'), {target:{value:'simple'}})
    expect(screen.queryByText('$plain')).toBeNull()
    expect(screen.getByRole('switch',{name:'simple'})).toBeDefined()
  })

  it('keeps built-ins standalone when selecting all personal skills for a package', async () => {
    const user = userEvent.setup()
    const system = {...skill('docs'),scope:'system'}
    const hidden = skill('helper', '.system/helper')
    const rows = [system, hidden, skill('plain'), skill('simple')]
    localStorage.setItem('pult.skillGroups.one', JSON.stringify([[system.path, 'Legacy'], [hidden.path, 'Legacy']]))
    vi.mocked(invoke).mockImplementation((async (cmd: string) => cmd === 'codex_skills' ? {skills: rows, errors: []} : []) as typeof invoke)
    settings()
    await user.click(screen.getByRole('tab', {name:'By account'}))
    await user.click(await screen.findByText('Group skills'))
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    await user.type(screen.getByLabelText('Group name'), 'Writing')
    await user.click(screen.getByText('Select all'))
    await user.click(screen.getByText('Group (2)'))
    expect(screen.getByText('Writing').closest('.skill-group')).toBeTruthy()
    for (const item of [system, hidden]) {
      expect(screen.getByText('$' + item.name).closest('.skill-singles')).toBeTruthy()
      expect(screen.getByRole('switch', {name:item.name})).toBeDefined()
    }
  })

  it('shows installed packages once above standalone and built-in skills, including during search', async () => {
    const user = userEvent.setup()
    const repo = 'author/demo'
    const common = { ...skill('one'), path: 'C:\\app\\.agents\\skills\\pult\\author+demo\\one\\SKILL.md', enabled: false }
    const system = { ...skill('docs', '.system/docs'), scope: 'system' }
    const rows = [system, common, skill('plain')]
    const packs = [
      { repo, revision:'abc', skills:[skill('one'),skill('two')] },
      { repo:'other/source', revision:'abc', skills:[skill('standalone')] },
    ]
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'shared_skills') return packs
      if (cmd === 'codex_skills') return {skills:rows,errors:[]}
      throw new Error('No networking on the installed tab')
    }) as typeof invoke)
    settings()
    await user.click(screen.getByRole('tab', {name:'By account'}))
    await screen.findByText('$docs')
    expect(screen.getAllByRole('heading').map(h => h.textContent)).toEqual(['Packages 1','Standalone skills 3'])
    expect(screen.getByText('$standalone').closest('.skill-singles')).toBeTruthy()
    expect(screen.getByText('$docs').closest('.skill-singles')).toBeTruthy()
    await user.click(screen.getByText('demo'))
    expect(screen.getAllByText('$one')).toHaveLength(1)
    expect((screen.getByRole('switch', {name:'one'}) as HTMLInputElement).checked).toBe(false)
    expect(screen.queryByRole('switch', {name:'two'})).toBeNull()
    await user.type(screen.getByLabelText('Search skills'), 'two')
    expect(screen.getByText('$two').closest('.skill-group')).toBeTruthy()
    expect(screen.getByText('1 / 2')).toBeDefined()
    expect(screen.queryByText('$docs')).toBeNull()
    expect(vi.mocked(invoke).mock.calls.every(([cmd]) => ['shared_skills','codex_skills'].includes(cmd))).toBe(true)
  })

  it('keeps a separate profile copy with a matching name and shows shared skills if the CLI fails', async () => {
    const user = userEvent.setup()
    const pack = { repo:'author/demo', revision:'abc', skills:[skill('one')] }
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return [pack]
      if (args.profile === 'one') return {skills:[skill('one')],errors:[]}
      throw 'CLI not available'
    }) as typeof invoke)
    settings([profile, {...profile,id:'two',name:'Codex 2'}])
    await user.click(screen.getByRole('tab', {name:'By account'}))
    await screen.findByRole('switch', {name:'one'})
    expect(screen.getAllByText('$one')).toHaveLength(2)
    await user.selectOptions(screen.getByLabelText('Profile'),'two')
    await screen.findByText('CLI not available')
    expect(screen.getAllByText('$one')).toHaveLength(1)
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByText('author/demo')).toBeDefined()
  })

  it('installs several individual skills from one GitHub preview for all accounts without a profile', async () => {
    const user = userEvent.setup()
    const candidates = ['one','two'].map(name => ({ name, description:name, path:name + '/SKILL.md', text:'Test ' + name, files:[] }))
    let saved: string[] = []
    const repo = 'openai/skills'
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'search_skill_repos') return {hits:[{repo,topics:[],stars:10}],more:false}
      if (cmd === 'shared_skills') return saved.length ? [{repo, revision:'abc', skills:candidates.filter(s => saved.includes(s.path))}] : []
      if (cmd === 'preview_skills') return {repo, ticket:'t1', revision:'abc', candidates, skipped:0}
      if (cmd === 'install_skills') saved = [...saved, ...args.paths]
      if (cmd === 'remove_skills') saved = []
    }) as typeof invoke)
    settings([])
    expect(vi.mocked(invoke).mock.calls.map(c => c[0])).toEqual(['shared_skills'])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.click(await screen.findByRole('button',{name:'Install one'}))
    expect(saved).toEqual(['one/SKILL.md'])
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:'t1', paths:['one/SKILL.md']})
    expect((await screen.findByRole('button',{name:'one is installed'}) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('tab',{name:'Shared skills'}))
    expect((await screen.findByText('$one')).closest('.skill-singles')).toBeTruthy()
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.click(await screen.findByRole('button',{name:'Install two'}))
    await screen.findByRole('button',{name:'two is installed'})
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'preview_skills')).toHaveLength(1)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'codex_skills')).toBe(false)
    await user.click(screen.getByRole('tab',{name:'Shared skills'}))
    await user.click(await screen.findByText('skills'))
    expect(screen.getByText('$one').closest('.skill-group')).toBeTruthy()
    await user.click(screen.getByLabelText('Remove openai/skills'))
    expect(saved).toHaveLength(2)
    await user.click(screen.getByText('Remove pack'))
    await waitFor(() => expect(saved).toHaveLength(0))
    expect(invoke).toHaveBeenCalledWith('remove_skills', {repo, revision:'abc'})
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    expect((await screen.findByRole('button',{name:'Install one'}) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/Installed for all accounts/)).toBeNull()
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'preview_skills')).toHaveLength(1)
  })

  it('distinguishes a name conflict from an installed skill and can refresh a stale preview', async () => {
    const user = userEvent.setup()
    const candidates = ['one','two'].map(name => ({ name, description:name, path:name + '/SKILL.md', text:name, files:[] }))
    let ticket = 0
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'search_skill_repos') return {hits:[{repo:'openai/skills',topics:[],stars:10}],more:false}
      if (cmd === 'shared_skills') return [{repo:'elsewhere/repo', revision:'abc', skills:[skill('one')]}]
      if (cmd === 'preview_skills') return {repo:args.repo,ticket:String(++ticket),revision:'abc',candidates,skipped:0}
      if (cmd === 'install_skills' && args.ticket === '1') throw 'Preview expired'
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    expect((await screen.findByRole('button',{name:'This name is used by elsewhere/repo.'}) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText('Already installed')).toBeNull()
    await user.click(screen.getByRole('button', {name:'Install two'}))
    expect((await screen.findByRole('alert')).textContent).toContain('Preview expired')
    await user.click(screen.getByText('Refresh list'))
    await user.click(await screen.findByRole('button', {name:'Install two'}))
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:'2',paths:['two/SKILL.md']})
  })

  it('can open a matching pack and install only its remaining members', async () => {
    const user = userEvent.setup()
    const repo = 'author/demo'
    const candidates = ['one','two','three'].map(name => ({ name, description:name, path:name + '/SKILL.md', text:'Test ' + name, files:[] }))
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return [{repo, revision:'abc', skills:[candidates[0]]}]
      if (cmd === 'search_skill_repos') return {hits:[{repo, stars:5, topics:['writing'], description:'Test pack'}],more:false}
      if (cmd === 'preview_skills') return {repo:args.repo, ticket:args.repo, revision:'abc', candidates, skipped:0}
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'#agent-skill',page:1})
    await user.click(await screen.findByRole('button',{name:'Inspect skills (3)'}))
    await user.click(await screen.findByText('Install all (2)'))
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:repo, paths:['two/SKILL.md','three/SKILL.md']})
  })

  it('keeps the active repository if a previous preview finishes late', async () => {
    const user = userEvent.setup()
    let finish!: (value: unknown) => void
    const late = new Promise(resolve => {finish = resolve})
    function snapshot(repo: string, name: string) {
      return {repo, ticket:name, revision:'abc', candidates:[{ name, description:name,
        path:name + '/SKILL.md', text:'Test ' + name, files:[] }], skipped:0}
    }
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:[{repo:'openai/skills',topics:[],stars:1}],more:false}
      if (cmd === 'preview_skills') return args.repo === 'openai/skills' ? late : snapshot(args.repo,'current')
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.selectOptions(screen.getByRole('combobox',{name:'Browse repositories'}),'anthropics/skills')
    await screen.findByRole('button',{name:'Install current'})
    finish(snapshot('openai/skills','stale'))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('discard_skill_preview', { ticket:'stale' }))
    expect(screen.queryByText('$stale')).toBeNull()
    await user.click(screen.getByRole('button', {name:'Install current'}))
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:'current',paths:['current/SKILL.md']})
  })

  it('accepts a direct URL and reports GitHub errors without installing', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:[],more:false}
      if (args?.repo === 'openai/skills') return {repo:args.repo,ticket:'t',revision:'abc',candidates:[],skipped:0}
      throw 'Network unavailable'
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.type(screen.getByLabelText('Search GitHub'), 'https://github.com/acme/demo{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain('Network unavailable')
    expect(invoke).toHaveBeenCalledWith('preview_skills', {repo:'https://github.com/acme/demo',batch:expect.any(String)})
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'install_skills')).toBe(false)
  })

  it('inserts a prefix in the local draft and prevents duplicate selection', async () => {
    const insert = vi.fn()
    const packs = [{ repo:'a/b', revision:'abc', skills:[skill('one'),skill('two')] }]
    render(<LocalSkills packs={packs} insert={insert} text="$one task" />)
    expect((screen.getByRole('option',{name:'$one'}) as HTMLOptionElement).disabled).toBe(true)
    await userEvent.setup().selectOptions(screen.getByRole('combobox'), 'two')
    expect(insert).toHaveBeenCalledWith('$two $one task')
  })
})