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

it('searches one root, checks a draft and saves or undoes only a reviewed file',async()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  const scope={project:'p',slot:1,policy:7,folder:'root'}
  const edit={path:'src/a.py',before:'x=1\r\n',after:'x=2\r\n'}
  vi.mocked(invoke).mockImplementation((async(name:string,args:any)=>{
    if(name==='browse_project')return args.listing?'[]':edit.before
    if(name==='search_project')return {scanned:2,hits:[{path:edit.path,line:1,sample:'x=1'}]}
    if(name==='check_project_file')return {passed:true,detail:'ok'}
    if(name==='edit_project_file')return args.save?'ok':args.edit.before===edit.before?'-x=1\n+x=2':'-x=2\n+x=1'
  }) as typeof invoke)
  render(<Workbench project={{id:'p',name:'Pult',roots:['root'],policy:7} as Project} close={vi.fn()}/>)
  fireEvent.change(screen.getByLabelText('Поиск по папке'),{target:{value:'x=1'}})
  fireEvent.click(screen.getByText('Найти'))
  fireEvent.click(await screen.findByText(/src\/a.py · 1/))
  expect(invoke).toHaveBeenCalledWith('search_project',{scope,query:'x=1'})
  fireEvent.click(await screen.findByText('Изменить файл'))
  fireEvent.change(screen.getByLabelText('Текст файла'),{target:{value:'x=2\n'}})
  fireEvent.click(screen.getByText('Проверить синтаксис'))
  await screen.findByText(/Проверка пройдена/)
  expect(invoke).toHaveBeenCalledWith('check_project_file',{scope,edit,tests:''})
  fireEvent.click(screen.getByText('Сравнить'))
  await screen.findByText('+x=2')
  expect(invoke).toHaveBeenLastCalledWith('edit_project_file',{scope,edit,save:false})
  fireEvent.click(screen.getByText('Сохранить файл'))
  await screen.findByText('Файл сохранён.')
  expect(invoke).toHaveBeenCalledWith('edit_project_file',{scope,edit,save:true})
  fireEvent.click(screen.getByText('Откатить файл'))
  fireEvent.click(screen.getByText('Сравнить'))
  fireEvent.click(await screen.findByText('Подтвердить откат'))
  await screen.findByText('Файл восстановлен.')
  expect(invoke).toHaveBeenCalledWith('edit_project_file',{scope,edit:{...edit,before:edit.after,after:edit.before},save:true})
})
