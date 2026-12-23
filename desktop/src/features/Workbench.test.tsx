import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import type { Project } from '../ipc/workspace'
import { Workbench } from './Workbench'

vi.mock('@tauri-apps/api/core', () => ({ invoke:vi.fn(), Channel:class {} }))
afterEach(cleanup)

it('opens project files, marks diff lines and submits only the selected paths', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.mocked(invoke).mockImplementation((async (name:string,args:any) => {
    if (name==='browse_project') return !args.listing ? 'hello world' : args.path==='.' ? '["src/"]' : '["main.ts"]'
    if (name==='git_overview') return {files:['a','b'],head:'abc',stamp:'snapshot',history:'a'.repeat(40)+' recorded', branch:'main',origin:true}
    if (name==='git_patch') return '-old\n+new'
    if (name==='git_apply') return true
  }) as typeof invoke)
  render(<Workbench project={{id:'p',name:'Pult',roots:['alpha','beta']} as Project} close={vi.fn()} />)
  await screen.findByText('src')
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'2'}})
  fireEvent.click(await screen.findByText('src'))
  fireEvent.click(await screen.findByText('main.ts'))
  await screen.findByText('hello world')
  expect(invoke).toHaveBeenCalledWith('browse_project',{project:'p',slot:2,path:'src/main.ts',listing:false})
  fireEvent.click(screen.getByText('Изменения'))
  expect((await screen.findByText('+new')).className).toBe('ins')
  expect(screen.getByText('-old').className).toBe('del')
  fireEvent.click(screen.getByLabelText('Включить b'))
  fireEvent.change(screen.getByLabelText('Описание коммита'),{target:{value:'test'}})
  fireEvent.click(screen.getByRole('button',{name:/Создать коммит/}))
  await screen.findByText('Коммит создан')
  expect(invoke).toHaveBeenCalledWith('git_apply',{project:'p',slot:2,stamp:'snapshot',message:'test',push:false,files:['b']})
  fireEvent.click(await screen.findByText('Отправить в origin'))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('git_apply',{project:'p',slot:2,stamp:'snapshot',message:'',push:true,files:[]}))
  fireEvent.click(screen.getByText('История коммитов'))
  await screen.findByText('recorded')
})
