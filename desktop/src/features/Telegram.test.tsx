import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { Telegram } from './Telegram'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../state/workspace', () => ({
  useWorkspace: (pick: (state: unknown) => unknown) => pick({ data: { projects: [{ id: 'one', name: 'Atlas' }] } }),
}))

const empty = {
  language:'ru', protect:false,
  bot: '', active: false, persistent: true, owner: null, candidate: null, code: '', scope: 'device',
  access: { projects: [], limits: false, control: false, history: false, answers: false }, notices: ['done'],
}
const paired = { ...empty, bot: 'example_test_bot', active: true, owner: '123', running: true, health: 'online' }
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('clears the token immediately and never renders raw API errors', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(empty).mockRejectedValueOnce('unsafe sample')
  render(<Telegram />)
  const input = await screen.findByLabelText<HTMLInputElement>('Токен бота')
  expect(input.type).toBe('password')
  fireEvent.change(input, { target: { value: 'sample' } })
  fireEvent.click(screen.getByText('Подключить бота'))
  await screen.findByRole('alert')
  expect(input.value).toBe('')
  expect(document.body.textContent).not.toContain('sample')
})

it('requires confirmation of the candidate id before showing permissions', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ ...paired, candidate: '123', owner: null }).mockResolvedValueOnce(paired)
  render(<Telegram />)
  const button = await screen.findByText('Подтвердить привязку')
  expect(screen.queryByText('Atlas')).toBeNull()
  fireEvent.click(button)
  await screen.findByText('Atlas')
  expect(invoke).toHaveBeenLastCalledWith('telegram', { action: { type: 'confirm', candidate: '123' } })
})

it('saves selected projects, asks again for control, and keeps Telegram alerts separate', async () => {
  const local = localStorage.getItem('daily-settings')
  const access = { ...empty.access, projects: ['one'] }
  const enabled = { ...access, control: true }
  vi.mocked(invoke).mockResolvedValueOnce(paired)
    .mockResolvedValueOnce({ ...paired, access })
    .mockResolvedValueOnce({ ...paired, access: enabled })
    .mockResolvedValueOnce({ ...paired, access: enabled, notices: [] })
  render(<Telegram />)
  const atlas = await screen.findByLabelText<HTMLInputElement>('Atlas')
  fireEvent.click(atlas)
  await waitFor(() => expect(atlas.checked).toBe(true))
  const remote = screen.getByLabelText<HTMLInputElement>(/Отправка запросов/)
  fireEvent.click(remote)
  expect(remote.checked).toBe(false)
  expect(invoke).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('Разрешить удалённые задачи'))
  await waitFor(() => expect(remote.checked).toBe(true))
  const done = screen.getByLabelText<HTMLInputElement>('Задача завершена')
  fireEvent.click(done)
  await waitFor(() => expect(done.checked).toBe(false))
  expect(invoke).toHaveBeenLastCalledWith('telegram', { action: { type: 'configure', scope: 'device', access: enabled, notices: [] } })
  expect(localStorage.getItem('daily-settings')).toBe(local)
})

it('drops deleted project IDs without granting access to a replacement until it is selected', async () => {
  const access = { ...paired.access, projects: ['one'] }
  vi.mocked(invoke).mockResolvedValueOnce({ ...paired, access: { ...paired.access, projects: ['removed'] } })
    .mockResolvedValueOnce({ ...paired, access })
  render(<Telegram />)
  const project = await screen.findByLabelText<HTMLInputElement>('Atlas')
  expect(project.checked).toBe(false)
  expect(screen.getByText('0 / 1')).toBeDefined()
  fireEvent.click(project)
  await waitFor(() => expect(project.checked).toBe(true))
  expect(invoke).toHaveBeenLastCalledWith('telegram', { action: { type: 'configure', scope: 'device', access, notices: ['done'] } })
})

it('keeps reset and recovery separately selectable and explains coalesced alerts', async()=>{
  const access={...paired.access,limits:true}
  vi.mocked(invoke).mockResolvedValueOnce({...paired,access,notices:['reset','recovery']})
    .mockResolvedValueOnce({...paired,access,notices:['reset']})
  render(<Telegram />)
  const group=await screen.findByRole('group',{name:'Лимиты аккаунтов'})
  expect(group.textContent).toContain('одно уведомление')
  expect(group.querySelectorAll('input')).toHaveLength(6)
  const recovery=screen.getByLabelText<HTMLInputElement>('Лимит снова доступен')
  const reset=screen.getByLabelText<HTMLInputElement>('Сброс лимита')
  expect(recovery.checked && reset.checked).toBe(true)
  fireEvent.click(recovery)
  await waitFor(()=>expect(recovery.checked).toBe(false))
  expect(reset.checked).toBe(true)
  expect(invoke).toHaveBeenLastCalledWith('telegram',{action:{type:'configure',scope:'device',access,notices:['reset']}})
})

it('changes bot language and message protection without rewriting grants or notices', async () => {
  const en = { ...paired, language:'en' }
  vi.mocked(invoke).mockResolvedValueOnce(paired).mockResolvedValueOnce(en).mockResolvedValueOnce({ ...en, protect:true })
  render(<Telegram />)
  const lang = await screen.findByLabelText<HTMLSelectElement>('Язык бота')
  expect(lang.value).toBe('ru')
  fireEvent.change(lang, { target:{ value:'en' } })
  await waitFor(() => expect(lang.value).toBe('en'))
  expect(invoke).toHaveBeenLastCalledWith('telegram', { action:{ type:'preferences', scope:'device', language:'en' } })
  const field = screen.getByLabelText<HTMLInputElement>('Запретить копирование и пересылку')
  expect(field.checked).toBe(false)
  fireEvent.click(field)
  await waitFor(() => expect(field.checked).toBe(true))
  expect(invoke).toHaveBeenLastCalledWith('telegram', { action:{ type:'preferences', scope:'device', protect:true } })
})
