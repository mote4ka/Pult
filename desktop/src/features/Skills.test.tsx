import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  it.each([true,false])('previews disk skills without network and installs by ticket, folder=%s', async folder => {
    const user = userEvent.setup()
    const saved: string[] = []
    const repo='_local/drawing-1234567890'
    vi.mocked(invoke).mockImplementation((async (cmd:string,args:any) => {
      if (cmd === 'shared_skills') return saved.length ? [{repo,revision:'r',skills:[skill('draw')]}] : []
      if (cmd === 'preview_disk_skills') return {repo, ticket:'disk', skipped:0,
        candidates:[{...skill('draw'),path:'SKILL.md',files:['scripts/color.py'],text:'Show the palette'}]}
      if (cmd === 'install_skills') saved.push(...args.paths)
      if (cmd.includes('github')) throw Error('unexpected network')
    }) as typeof invoke)
    settings([])
    const button = screen.getByRole('button',{name:folder?'From folder':'From archive'})
    await waitFor(()=>expect(button.hasAttribute('disabled')).toBe(false))
    await user.click(button)
    expect(invoke).toHaveBeenCalledWith('preview_disk_skills',{folder})
    expect(saved).toEqual([])
    await user.click(await screen.findByText(/SKILL.md \+ 1/))
    expect(await screen.findByText('scripts/color.py')).toBeDefined()
    await user.click(screen.getByRole('button',{name:'Install draw'}))
    expect(invoke).toHaveBeenCalledWith('install_skills',{ticket:'disk',paths:['SKILL.md']})
    await user.click(screen.getByRole('button',{name:'Close preview'}))
    expect(invoke).toHaveBeenCalledWith('discard_skill_preview',{ticket:'disk'})
    expect(saved).toEqual(['SKILL.md'])
  })

  it('discovers 133 local skills without a profile, keeps package counts and refreshes offline', async () => {
    const user = userEvent.setup()
    const rows = Array.from({length:133}, (_,n) => ({
      name:'tool-' + n, description:'About ' + n, path:'C:/Home/.codex/skills/flat' + n + '/SKILL.md',
      hash:'h' + n, origin:'studio/pack-' + (n % 10),
    }))
    vi.mocked(invoke).mockImplementation((async (cmd:string) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'local_skills') return {skills:rows.slice(),errors:[{path:'bad/SKILL.md'}],limited:false}
      throw new Error('Unexpected profile or network request')
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab',{name:'Local skills'}))
    await screen.findByText('Local skills found (133)')
    expect(screen.getAllByText(/^studio\/pack-/)).toHaveLength(10)
    expect(screen.queryByText('$tool-132')).toBeNull()
    await user.type(screen.getByLabelText('Search skills'),'tool-132')
    await screen.findByText('$tool-132')
    expect(screen.getByText('1 / 14')).toBeDefined()
    expect(screen.getByText('Skipped files and folders (1)')).toBeDefined()
    expect(screen.queryByRole('switch')).toBeNull()
    rows.pop()
    await user.click(screen.getByRole('button',{name:'Refresh list'}))
    await screen.findByText('Local skills found (132)')
    expect(screen.queryByText('$tool-132')).toBeNull()
    expect(vi.mocked(invoke).mock.calls.map(([cmd])=>cmd)).toEqual(['shared_skills','local_skills','local_skills'])
  })

  it('keeps local copies separate from shared installations, using the name and hash together', async () => {
    const user = userEvent.setup()
    const base = {name:'review',description:'Details',hash:'same'}
    const skills = [{...base,path:'/u/.agents/skills/review/SKILL.md'},
      {...base,hash:'changed',path:'/u/.codex/skills/review/SKILL.md'}]
    vi.mocked(invoke).mockImplementation((async (cmd:string) => cmd === 'shared_skills'
      ? [{repo:'author/tools',revision:'rev',skills:[base]}] : {skills,errors:[]}) as typeof invoke)
    settings()
    await user.click(screen.getByRole('tab',{name:'Local skills'}))
    await user.click(await screen.findByText('author/tools'))
    expect(screen.getAllByText('$review')).toHaveLength(2)
    expect(screen.getAllByText('Same SKILL.md in shared skills')).toHaveLength(1)
    expect(screen.getByText('.codex').closest('.skill-singles')).toBeTruthy()
    expect(screen.getByText('.agents').closest('.skill-group')).toBeTruthy()
    expect(screen.queryByLabelText('Remove author/tools')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('preselects only identical files from the chosen repository and keeps local labels separate', async () => {
    const user = userEvent.setup()
    const skills = ['first','edited','other','existing'].map(name => ({
      name, description:'Local ' + name, path:'/home/.codex/skills/' + name + '/SKILL.md',
      hash:name, origin:name === 'other' ? 'other/source' : null,
    }))
    const existing = JSON.stringify([[skills[0]!.path,'Separate profile label']])
    localStorage.setItem('pult.skillGroups.codex',existing)
    localStorage.setItem('pult.localSkillGroups',JSON.stringify([[skills[3]!.path,'My group']]))
    vi.mocked(invoke).mockImplementation((async (cmd:string) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'local_skills') return {skills,errors:[]}
      if (cmd === 'skill_repo_index') return {repo:'team/pack',entries:skills.map(s => [s.name, s.name==='edited'?'different':s.hash])}
      throw new Error(cmd)
    }) as typeof invoke)
    settings([])
    const show = () => user.click(screen.getByRole('tab',{name:'Local skills'}))
    await show()
    await user.click(await screen.findByText('Match with a GitHub repository'))
    await user.type(screen.getByLabelText('Repository address'),'team/pack{Enter}')
    expect(invoke).toHaveBeenCalledWith('skill_repo_index',{repo:'team/pack'})
    await screen.findByRole('button',{name:'Group (1)'})
    expect(screen.getByText(/Name only/)).toBeDefined()
    const selected = screen.getAllByRole('checkbox').filter(e => (e as HTMLInputElement).checked)
    expect(selected).toHaveLength(1)
    expect(selected[0]?.parentElement?.textContent).toContain('$first')
    expect(readLabels('').size).toBe(1)
    await user.click(screen.getByRole('button',{name:'Group (1)'}))
    expect(readLabels('').get(skills[0]!.path)).toBe('team/pack')
    expect(readLabels('').get(skills[3]!.path)).toBe('My group')
    await user.click(screen.getByRole('tab',{name:'Shared skills'}))
    await show()
    await user.click(await screen.findByText('team/pack'))
    await user.click(screen.getByText('Group skills'))
    await user.click(screen.getByLabelText('first'))
    await user.click(screen.getByRole('button',{name:'Reset grouping'}))
    expect(readLabels('').has(skills[0]!.path)).toBe(false)
    expect(localStorage.getItem('pult.skillGroups.codex')).toBe(existing)
    expect(vi.mocked(invoke).mock.calls.every(([cmd])=>['local_skills','shared_skills','skill_repo_index'].includes(cmd))).toBe(true)
  })

  it('does not silently add prefix matches to a manual local group with the same label', () => {
    const skills = ['foo-one','foo-two','foo-three','foo-four'].map(name => ({...skill(name),scope:'local'}))
    const result = groups(skills,new Map([[skills[0]!.path,'foo']]),'',false,s=>s)
    expect(result.find(g => g.manual)?.rows.map(row=>row.name)).toEqual(['foo-one'])
    expect(result.find(g => g.basis === 'prefix')?.rows).toHaveLength(3)
  })

  it('applies local labels only to listed user skills at the same path and preserves profile overrides', async () => {
    const row = {...skill('first'),path:'\\\\?\\C:\\Home\\.codex\\skills\\first\\SKILL.md'}
    const second = {...skill('second'),path:'C:/Home/.codex/skills/second/SKILL.md'}
    localStorage.setItem('pult.localSkillGroups',JSON.stringify([
      ['C:\\Home\\.codex\\skills\\first\\SKILL.md','Local tools'],
      [second.path,'Local tools'],
      ['/other/skills/third/SKILL.md','Missing skill'],
    ]))
    localStorage.setItem('pult.skillGroups.one',JSON.stringify([[second.path,'Personal']]))
    vi.mocked(invoke).mockImplementation((async (cmd: string) =>
      cmd === 'codex_skills' ? {skills:[row,second],errors:[]} : []) as typeof invoke)
    settings()
    const user = userEvent.setup()
    await user.click(screen.getByRole('tab',{name:'By account'}))
    await user.click(await screen.findByText('Local tools'))
    expect(screen.getByRole('switch',{name:'first'})).toBeDefined()
    expect(screen.queryByText('$second')).toBeNull()
    expect(screen.getByText('Personal')).toBeDefined()
    expect(screen.queryByText('Missing skill')).toBeNull()
    expect(readLabels('one').size).toBe(1)
  })

  it('recognizes a Cyrillic package from disk in a Codex account', () => {
    const row = {...skill('draw'), path:'/work/.agents/skills/pult/_local+Набор-1234567890/draw/SKILL.md'}
    expect(groups([row],new Map(),'',true,s=>s)[0]?.repo).toBe('_local/Набор-1234567890')
  })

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
    const single = await screen.findByRole('article',{name:'c/d'})
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(within(single).getByText('About three')).toBeDefined()
    expect(screen.queryByText('$three')).toBeNull()
    await user.click(within(single).getByRole('button',{name:'Installed skills (1)'}))
    expect(within(single).getByText('$three')).toBeDefined()
    expect(within(single).getByLabelText('Remove c/d')).toBeDefined()
    await user.type(screen.getByLabelText('Search skills'), 'two')
    expect(screen.queryByRole('article',{name:'c/d'})).toBeNull()
    expect(screen.getByText('Matches (1)')).toBeDefined()
    expect(screen.getByText('$two')).toBeDefined()
    expect(screen.queryByText('$one')).toBeNull()
    await user.click(screen.getByRole('button',{name:'Installed skills (2)'}))
    expect(screen.queryByText('$two')).toBeNull()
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
      if (cmd === 'search_skill_repos') return {hits:args.query.includes('unslop') ? hits : [], pages:1,total:1}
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
      if (cmd === 'search_skill_repos') return { hits:args.query.includes('unslop') ? [hit('a/unslop'),hit('b/writing')] : [], pages:2,total:9 }
      if (cmd === 'preview_skills') {
        const name = args.slot === 1 ? 'unslop' : 'unslop-review'
        return {repo:args.repo,ticket:'source-'+args.slot,revision:'abc',skipped:0,
          candidates:[{name,description:name,path:'SKILL.md',text:name,files:[]}]}
      }
    }) as typeof invoke)
    const page = settings()
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    await user.type(screen.getByLabelText('Search GitHub'), 'unslop{Enter}')
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop #agent-skill',page:1,minStars:0,perPage:6})
    const first = await screen.findByRole('article',{name:'a/unslop'})
    const second = screen.getByRole('article',{name:'b/writing'})
    await user.click(await within(first).findByRole('button',{name:'Skills in this repository (1)'}))
    expect(screen.queryByRole('button',{name:'Install unslop-review'})).toBeNull()
    await user.click(within(second).getByRole('button',{name:'Skills in this repository (1)'}))
    await screen.findByRole('button',{name:'Install unslop-review'})
    await user.click(screen.getByRole('button',{name:'Install unslop'}))
    expect(invoke).toHaveBeenCalledWith('install_skills',{ticket:'source-1',paths:['SKILL.md']})
    expect(invoke).toHaveBeenCalledWith('preview_skills',{repo:'a/unslop',slot:1,batch:expect.any(String)})
    expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd==='codex_skills')).toBe(false)
    await user.click(screen.getByText('Next page'))
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop #agent-skill',page:2,minStars:0,perPage:6})
    const topics = screen.getByLabelText('GitHub topics')
    await user.clear(topics)
    await user.click(screen.getByText('Search'))
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop',page:1,minStars:0,perPage:6})
    await user.type(topics,'writing #agent-skills{Enter}')
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'unslop #writing #agent-skills',page:1,minStars:0,perPage:6})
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
      if (cmd === 'search_skill_repos') return {hits:[{repo,topics:[],stars:10}],pages:1,total:1}
      if (cmd === 'shared_skills') return saved.length ? [{repo, revision:'abc', skills:candidates.filter(s => saved.includes(s.path))}] : []
      if (cmd === 'preview_skills') return {repo, ticket:'t1', revision:'abc', candidates, skipped:0}
      if (cmd === 'install_skills') saved = [...saved, ...args.paths]
      if (cmd === 'remove_skills') saved = []
    }) as typeof invoke)
    settings([])
    expect(vi.mocked(invoke).mock.calls.map(c => c[0])).toEqual(['shared_skills'])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.click(await screen.findByRole('button',{name:'Skills in this repository (2)'}))
    await user.click(await screen.findByRole('button',{name:'Install one'}))
    expect(saved).toEqual(['one/SKILL.md'])
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:'t1', paths:['one/SKILL.md']})
    expect((await screen.findByRole('button',{name:'one is installed'}) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('tab',{name:'Shared skills'}))
    await user.click(await screen.findByRole('button',{name:'Installed skills (1)'}))
    expect(screen.getByText('$one').closest('.skill-repo')?.getAttribute('aria-label')).toBe(repo)
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.click(await screen.findByRole('button',{name:'Install two'}))
    await screen.findByRole('button',{name:'two is installed'})
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'preview_skills')).toHaveLength(1)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'codex_skills')).toBe(false)
    await user.click(screen.getByRole('tab',{name:'Shared skills'}))
    await user.click(await screen.findByRole('button',{name:'Installed skills (2)'}))
    expect(screen.getByText('$one').closest('.skill-repo')).toBeTruthy()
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
      if (cmd === 'search_skill_repos') return {hits:[{repo:'openai/skills',topics:[],stars:10}],pages:1,total:1}
      if (cmd === 'shared_skills') return [{repo:'elsewhere/repo', revision:'abc', skills:[skill('one')]}]
      if (cmd === 'preview_skills') return {repo:args.repo,ticket:String(++ticket),revision:'abc',candidates,skipped:0}
      if (cmd === 'install_skills' && args.ticket === '1') throw 'Preview expired'
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.click(await screen.findByRole('button',{name:'Skills in this repository (2)'}))
    expect((await screen.findByRole('button',{name:'This name is used by elsewhere/repo.'}) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText('Already installed')).toBeNull()
    await user.click(screen.getByRole('button', {name:'Install two'}))
    expect((await screen.findByRole('alert')).textContent).toContain('Preview expired')
    await user.click(screen.getByText('Refresh list'))
    await user.click(await screen.findByRole('button', {name:'Install two'}))
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:'2',paths:['two/SKILL.md']})
  })

  it('counts all supported files, including README-only hits, and distinguishes empty results from errors', async () => {
    const user = userEvent.setup()
    const hits = ['team/tools','team/empty','team/offline'].map(repo => ({
      repo, stars:125, topics:['writing'], description:'About ' + repo,
    }))
    const candidates = ['alpha','beta','gamma','delta','epsilon'].map(name => ({
      name, description:'Skill ' + name, path:name + '/SKILL.md', text:'Test ' + name, files:['help.txt'],
    }))
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:args.query.includes('readme') ? hits : [],pages:1,total:3}
      if (cmd === 'preview_skills') {
        if (args.repo === 'team/empty') return null
        if (args.repo === 'team/offline') throw 'Unavailable'
        return {repo:args.repo,ticket:'tools',revision:'abc',skipped:1,candidates}
      }
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    await user.type(screen.getByLabelText('Search GitHub'), 'readme{Enter}')
    const toggle = await screen.findByRole('button',{name:'Skills in this repository (5)'})
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('About team/tools')).toBeDefined()
    expect(screen.queryByText('$epsilon')).toBeNull()
    expect(screen.getByText('Skills in this repository (0)').closest('button')).toBeNull()
    expect(screen.getByText('Unavailable')).toBeDefined()
    expect(screen.queryByText('No results')).toBeNull()
    await user.click(toggle)
    expect(screen.getAllByText(/\/SKILL.md/)).toHaveLength(5)
    expect(screen.getByText('Unsupported SKILL.md files skipped (1)')).toBeDefined()
    await user.type(screen.getByLabelText('Filter skills in this repository'),'epsilon')
    expect(screen.queryByText('$alpha')).toBeNull()
    expect(toggle.textContent).toContain('(5)')
    await user.click(screen.getByText(/epsilon\/SKILL.md/))
    await screen.findByText('help.txt')
    await screen.findByText('Test epsilon')
    await user.click(toggle)
    expect(screen.queryByText('$epsilon')).toBeNull()
    expect(screen.getByText('About team/tools')).toBeDefined()
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'preview_skills')).toHaveLength(3)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'skill_repo_info')).toBe(false)
  })

  it('shows direct link metadata independently from the preview and ignores late descriptions', async () => {
    const user = userEvent.setup()
    let finish!: (value: unknown) => void
    const late = new Promise(resolve => {finish = resolve})
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:[],pages:0,total:0}
      if (cmd === 'skill_repo_info') return args.repo === 'openai/skills' ? late :
        {repo:args.repo,stars:400,topics:[],description:'Current description'}
      if (cmd === 'preview_skills') return {repo:args.repo,ticket:args.repo,revision:'abc',skipped:0,
        candidates:[{name:'tool',description:'demo',path:'SKILL.md',text:'demo',files:[]}]}
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    const quick = screen.getByLabelText('Quick access')
    await user.selectOptions(quick,'openai/skills')
    await screen.findByRole('button',{name:'Install tool'})
    await user.selectOptions(quick,'anthropics/skills')
    await screen.findByText('Current description')
    finish({repo:'openai/skills',description:'Old description',stars:1,topics:[]})
    await user.click(await screen.findByRole('button',{name:'Install tool'}))
    expect(screen.queryByText('Old description')).toBeNull()
    expect(screen.getByText('Current description')).toBeDefined()
    expect(invoke).toHaveBeenCalledWith('install_skills',{ticket:'anthropics/skills',paths:['SKILL.md']})
  })

  it('updates and searches a shared repository when its direct-link description arrives late', async () => {
    const user = userEvent.setup()
    const repo = 'openai/skills'
    const skills = [skill('one'),skill('two')]
    let finish!: (value: unknown) => void
    const late = new Promise(resolve => {finish = resolve})
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'shared_skills') return [{repo,revision:'abc',skills}]
      if (cmd === 'search_skill_repos') return {hits:[],pages:0,total:0}
      if (cmd === 'skill_repo_info') return late
      if (cmd === 'preview_skills') return {repo,ticket:'source',revision:'abc',skipped:0,
        candidates:skills.map(s => ({...s,text:s.name,files:[]}))}
    }) as typeof invoke)
    settings([])
    await screen.findByText('About one')
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    await user.selectOptions(screen.getByLabelText('Quick access'),repo)
    await screen.findByText('All installed')
    await user.click(screen.getByRole('tab',{name:'Shared skills'}))
    await screen.findByText('About one')
    finish({repo,description:'Quality typography',stars:1,topics:[]})
    await screen.findByText('Quality typography')
    await user.type(screen.getByLabelText('Search skills'),'TYPOGRAPHY')
    expect(screen.getByText('$one')).toBeDefined()
    expect(screen.getByText('$two')).toBeDefined()
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'skill_repo_info')).toHaveLength(1)
  })

  it('can open a matching pack and install only its remaining members', async () => {
    const user = userEvent.setup()
    const repo = 'author/demo'
    const candidates = ['one','two','three'].map(name => ({ name, description:name, path:name + '/SKILL.md', text:'Test ' + name, files:[] }))
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return [{repo, revision:'abc', skills:[candidates[0]]}]
      if (cmd === 'search_skill_repos') return {hits:[{repo, stars:5, topics:['writing'], description:'Test pack'}],pages:1,total:1}
      if (cmd === 'preview_skills') return {repo:args.repo, ticket:args.repo, revision:'abc', candidates, skipped:0}
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'#agent-skill',page:1,minStars:0,perPage:6})
    const toggle = await screen.findByRole('button',{name:'Skills in this repository (3)'})
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await user.click(await screen.findByText('Install all (2)'))
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:repo, paths:['two/SKILL.md','three/SKILL.md']})
  })

  it('installs a single remaining skill from the correct card, reuses its description offline and prevents double clicks', async () => {
    const user = userEvent.setup()
    const repo = 'heydamir/unslop'
    const hits = [repo,'another/unslop','other/pending'].map(repo => ({repo,description:repo + ' from GitHub',stars:1,topics:[]}))
    const candidates = ['unslop','taken'].map(name => ({name,description:'About ' + name,path:name+'/SKILL.md',text:'demo',files:[]}))
    let finish!: () => void
    const installing = new Promise<void>(resolve => {finish = resolve})
    const packs = [{repo:'elsewhere/repo', revision:'abc', skills:[skill('Taken')]}]
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return [...packs]
      if (cmd === 'search_skill_repos') return {hits,pages:1,total:3}
      if (cmd === 'preview_skills') return args.slot === 3 ? new Promise(() => {}) :
        {repo:args.repo,ticket:'source-'+args.slot,revision:'abc',candidates,skipped:0}
      if (cmd === 'install_skills') {
        await installing
        packs.push({repo,revision:'rev',skills:[skill('unslop')]})
      }
    }) as typeof invoke)
    const page = settings([])
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    const card = within(await screen.findByRole('article',{name:repo}))
    const button = await card.findByRole('button',{name:'Install all (1)'})
    expect(card.getByText('Names taken by other repositories (1)')).toBeDefined()
    await user.dblClick(button)
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'install_skills')).toEqual([
      ['install_skills',{ticket:'source-1',paths:['unslop/SKILL.md']}],
    ])
    expect(button.hasAttribute('disabled')).toBe(true)
    finish()
    await waitFor(() => expect(card.queryByRole('button',{name:/Install all/})).toBeNull())
    page.unmount()
    refreshPacks()
    resetSkillSearch()
    vi.mocked(invoke).mockClear()
    settings([])
    const installed = within(await screen.findByRole('article',{name:repo}))
    expect(installed.getByText(repo + ' from GitHub')).toBeDefined()
    await user.click(installed.getByRole('button',{name:'Installed skills (1)'}))
    expect(installed.getByText('$unslop')).toBeDefined()
    expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(['shared_skills'])
  })

  it('keeps install all scoped to the entire repository while filtering and flags case-insensitive duplicates', async () => {
    const user = userEvent.setup()
    const hits = ['team/tools','team/duplicate'].map(repo => ({repo,stars:5,topics:[],description:'Tools'}))
    const names = ['one','two']
    const candidates = (items: string[]) => items.map(name => ({name,description:name,path:name+'/SKILL.md',text:name,files:[]}))
    let installed = false
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return installed ? [{repo:'team/tools',revision:'abc',skills:candidates(names)}] : []
      if (cmd === 'search_skill_repos') return {hits,pages:1,total:2}
      if (cmd === 'preview_skills') return {repo:args.repo,ticket:args.repo,revision:'abc',skipped:0,
        candidates:candidates(args.slot === 1 ? names : ['copy','COPY'])}
      if (cmd === 'install_skills') installed = true
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    const duplicate = within(await screen.findByRole('article',{name:'team/duplicate'}))
    expect((await duplicate.findByRole('button',{name:'Install all (2)'})).hasAttribute('disabled')).toBe(true)
    expect(duplicate.getByText('Select just one copy of each name.')).toBeDefined()
    const card = within(screen.getByRole('article',{name:'team/tools'}))
    await user.click(card.getByRole('button',{name:'Skills in this repository (2)'}))
    await user.type(card.getByLabelText('Filter skills in this repository'), 'two')
    expect(card.queryByText('$one')).toBeNull()
    await user.click(card.getByRole('button',{name:'Install all (2)'}))
    expect(invoke).toHaveBeenCalledWith('install_skills',{ticket:'team/tools',paths:['one/SKILL.md','two/SKILL.md']})
    await card.findByText('All installed')
    expect(card.queryByRole('button',{name:/Install all/})).toBeNull()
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
      if (cmd === 'search_skill_repos') return {hits:[{repo:'openai/skills',topics:[],stars:1}],pages:1,total:1}
      if (cmd === 'preview_skills') return args.repo === 'openai/skills' ? late : snapshot(args.repo,'current')
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.selectOptions(screen.getByRole('combobox',{name:'Quick access'}),'anthropics/skills')
    await screen.findByRole('button',{name:'Install current'})
    finish(snapshot('openai/skills','stale'))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('discard_skill_preview', { ticket:'stale' }))
    expect(screen.queryByText('$stale')).toBeNull()
    await user.click(screen.getByRole('button', {name:'Install current'}))
    expect(invoke).toHaveBeenCalledWith('install_skills', {ticket:'current',paths:['current/SKILL.md']})
  })

  it('applies stars server-side, keys the cache by filters and resets pagination on size changes', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:[], total:args.minStars ? 15 : 1500, pages:args.minStars ? Math.ceil(15 / args.perPage) : 167}
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    await screen.findByText('Page 1 of 167')
    expect(screen.getByText(/first 1,000/)).toBeDefined()
    await user.type(screen.getByLabelText('Minimum stars'), '250{Enter}')
    await screen.findByText('Page 1 of 3')
    await user.click(screen.getByText('Next page'))
    await screen.findByText('Page 2 of 3')
    await user.selectOptions(screen.getByLabelText('Repositories per page'), '10')
    await screen.findByText('Page 1 of 2')
    expect(invoke).toHaveBeenCalledWith('search_skill_repos',{query:'#agent-skill',minStars:250,page:1,perPage:10})
    await user.click(screen.getByText('Next page'))
    await screen.findByText('Page 2 of 2')
    expect(screen.getByText('Next page').hasAttribute('disabled')).toBe(true)
  })

  it('keeps the filtered results page when an oversized repository is inspected separately', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:[{repo:'owner/large',stars:500,topics:[]},{repo:'owner/small',stars:100,topics:[]}],total:9,pages:2}
      if (cmd === 'preview_skills') {
        if (args.repo === 'owner/small') return {repo:args.repo,ticket:'small',revision:'abc',skipped:0,
          candidates:[{name:'small',description:'demo',path:'SKILL.md',text:'demo',files:[]}]}
        if (args.slot) throw 'GitHub response is too large.'
        return {repo:args.repo,ticket:'large',revision:'abc',skipped:0,
          candidates:[{name:'large',description:'demo',path:'SKILL.md',text:'demo',files:[]}]}
      }
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab',{name:'GitHub'}))
    await user.type(screen.getByLabelText('Minimum stars'), '50{Enter}')
    await user.click(await screen.findByText('Next page'))
    await screen.findByText('Page 2 of 2')
    await user.click(await screen.findByRole('button',{name:'Skills in this repository (1)'}))
    await screen.findByText('$small')
    await screen.findByText('Too large for automatic preview. Inspect the skills separately.')
    await user.click(await screen.findByRole('button',{name:'Inspect skills'}))
    await screen.findByText('$large')
    await user.click(screen.getByRole('button',{name:'Back'}))
    await screen.findByText('Page 2 of 2')
    await screen.findByText('$small')
    expect(screen.queryByText('$large')).toBeNull()
    expect((screen.getByLabelText('Minimum stars') as HTMLInputElement).value).toBe('50')
  })

  it('accepts a direct URL and reports GitHub errors without installing', async () => {
    const user = userEvent.setup()
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
      if (cmd === 'shared_skills') return []
      if (cmd === 'search_skill_repos') return {hits:[],pages:1,total:1}
      if (args?.repo === 'openai/skills') return {repo:args.repo,ticket:'t',revision:'abc',candidates:[],skipped:0}
      throw 'Network unavailable'
    }) as typeof invoke)
    settings([])
    await user.click(screen.getByRole('tab', {name:'GitHub'}))
    await user.type(screen.getByLabelText('Search GitHub'), 'https://github.com/acme/demo{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain('Network unavailable')
    expect((screen.getByLabelText('Quick access') as HTMLSelectElement).value).toBe('')
    expect(screen.getByLabelText('Minimum stars').hasAttribute('disabled')).toBe(true)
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