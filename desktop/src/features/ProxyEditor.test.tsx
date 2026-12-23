import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { invoke } from '@tauri-apps/api/core'
import type { ProxyInfo } from '../ipc/workspace'
import { ProxyEditor, proxyDraft, proxySettings } from './ProxyEditor'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(window.navigator,'platform','get').mockReturnValue('Win32')
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

function Form({ saved, onSubmit }: { saved?: ProxyInfo, onSubmit: (data:unknown) => void }) {
  const [draft,setDraft] = useState(() => ({...proxyDraft(saved),enabled:true}))
  return <form onSubmit={e=>{ e.preventDefault(); onSubmit(proxySettings(draft,saved)) }}>
    <ProxyEditor profile="demo" saved={saved} draft={draft} change={setDraft} />
    <button>OK</button>
  </form>
}

function paste(field: string, value: string) {
  fireEvent.paste(screen.getByLabelText(field),{clipboardData:{getData:()=>value}})
}

it('imports into visible credentials, tests only on request, and submits just the selected fields',async()=>{
  const send = vi.fn()
  vi.mocked(invoke).mockResolvedValueOnce({pingMs:18,ip:'192.0.2.8',city:'Demo',country:'GB'})
  render(<Form onSubmit={send} />)
  paste('Быстрый импорт','socks5://alice:example@proxy.example:1080')
  expect(screen.getByDisplayValue('alice')).toBeDefined()
  expect((screen.getByDisplayValue('example') as HTMLInputElement).type).toBe('text')
  expect((screen.getByLabelText('Быстрый импорт') as HTMLInputElement).value).toBe('')
  expect(invoke).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Проверить прокси'))
  await screen.findByText('Пинг · 18 мс')
  expect(screen.getByText('192.0.2.8')).toBeDefined()
  paste('Адрес и порт','[::1]:10808:demo:other')
  expect(screen.queryByText('Пинг · 18 мс')).toBeNull()
  fireEvent.click(screen.getByText('OK'))
  expect(send).toHaveBeenCalledWith({endpoint:'socks5://[::1]:10808',enabled:true,auth:{kind:'replace',username:'demo',password:'other'}})
})

it('requires a choice for ambiguous input and blocks applying stale data after a parse error',()=>{
  const send = vi.fn()
  render(<Form onSubmit={send} />)
  paste('Быстрый импорт','192.0.2.7:1080:demo:1234')
  expect(screen.getByText('Выберите порядок полей')).toBeDefined()
  fireEvent.click(screen.getByText('host:port:user:pass'))
  expect(screen.getByDisplayValue('1234')).toBeDefined()
  fireEvent.click(screen.getByLabelText('Поменять логин и пароль местами'))
  expect((screen.getByLabelText('Пароль прокси') as HTMLInputElement).value).toBe('demo')
  paste('Быстрый импорт','invalid')
  expect(screen.getByRole('alert')).toBeDefined()
  fireEvent.click(screen.getByText('OK'))
  expect(send).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it('loads the selected profile login, preserves focus when editing and clears both fields on host change',async()=>{
  const user = userEvent.setup()
  const send = vi.fn()
  const saved = {enabled:true,endpoint:'https://demo.example:443',hasLogin:true}
  vi.mocked(invoke).mockResolvedValueOnce({username:'fixture',password:'fixture-pass'})
  render(<Form saved={saved} onSubmit={send} />)
  const field = await screen.findByDisplayValue('fixture-pass') as HTMLInputElement
  expect(field.type).toBe('text')
  expect(invoke).toHaveBeenCalledWith('proxy_login',{profile:'demo',endpoint:saved.endpoint})
  await user.type(field, 'xyz')
  expect(field.value).toBe('fixture-passxyz')
  expect(document.activeElement).toBe(field)
  fireEvent.change(screen.getByLabelText('Адрес и порт'),{target:{value:'another.example:443'}})
  expect(field.value).toBe('')
  expect(screen.queryByDisplayValue('fixture')).toBeNull()
  expect((screen.getByText('Проверить прокси') as HTMLButtonElement).disabled).toBe(true)
})

it('ignores a late login response after importing new values and shows partial connectivity',async()=>{
  let finish!: (value:unknown)=>void
  const delayed = new Promise(resolve=>{finish=resolve})
  vi.mocked(invoke).mockReturnValueOnce(delayed).mockResolvedValueOnce({pingMs:0})
  render(<Form saved={{enabled:true,endpoint:'https://old.example:443',hasLogin:true}} onSubmit={vi.fn()} />)
  paste('Быстрый импорт','new.example:80:alice:new-pass')
  finish({username:'previous',password:'earlier'})
  fireEvent.click(screen.getByText('Проверить прокси'))
  await waitFor(()=>expect(screen.getByText('Пинг · <1 мс')).toBeDefined())
  expect(screen.getByText(/Порт прокси доступен/)).toBeDefined()
  expect(screen.getByDisplayValue('new-pass')).toBeDefined()
  expect(screen.queryByDisplayValue('earlier')).toBeNull()
})
