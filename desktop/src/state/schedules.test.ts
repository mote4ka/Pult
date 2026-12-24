import { beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { nextDue, dueTask, type Plan, type ScheduleContext } from './schedules'
import { useWorkspace } from './workspace'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))

beforeEach(() => {
  vi.mocked(invoke).mockReset()
  useWorkspace.setState({ busy: false })
})

it('skips missed days and weeks without replaying a backlog', () => {
  const due = +new Date(2026,0,1,13,30)
  const now = +new Date(2026,1,5,14)
  expect(nextDue(due,'once',now)).toBeNull()
  expect(nextDue(due,'daily',now)).toBe(+new Date(2026,1,6,13,30))
  expect(nextDue(due,'weekly',now)).toBe(+new Date(2026,1,12,13,30))
  expect(nextDue(due,'daily',due)).toBe(+new Date(2026,0,2,13,30))
})

it('waits for checks, then pauses on a changed identity without reading chat history', async () => {
  useWorkspace.setState({ busy:false })
  const plan = { state:'active', version:'v', input:{project:'p',chat:'c',profile:'a',identity:'first',policy:1,due:3} } as Plan
  const context = { checking:new Set(['a']), accounts:{a:{identity:'other', models:[]}},
    data:{projects:[{id:'p',policy:1}],chats:[{id:'c',project:'p'}]},
    routing:{resolve:()=>({profile:{id:'a'},current:{id:'a',identity:'first'}}),book:{queues:{chats:new Map()}}}
  } as unknown as ScheduleContext
  await dueTask(plan,context,5)
  expect(invoke).not.toHaveBeenCalled()
  context.checking.clear()
  await dueTask(plan,context,5)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('schedules',{action:{type:'pause',version:'v'}})
})

it('waits for the initial account check, then dispatches only the reserved occurrence', async () => {
  const input: Plan['input'] = { project:'p', chat:'c', profile:'a', identity:'owner', policy:1,
    model:'m', effort:null, text:'Review', due:10, repeat:'once' }
  const plan: Plan = { id:'one', version:'v1', state:'active', input, last:null, operation:null }
  const claimed = { ...plan, version:'v2', state:'running', operation:'reserved', last:20 }
  const ctx = { checking:new Set(), accounts:{}, refresh:vi.fn(),
    data:{ revision:1, profiles:[{id:'a',enabled:true}], projects:[{id:'p',policy:1}],
      chats:[{id:'c',project:'p',turns:0}] },
    routing:{resolve:()=>({ profile:{id:'a'}, current:{id:'a',identity:'owner'} }),
      book:{queues:{chats:new Map()}}}
  } as unknown as ScheduleContext
  useWorkspace.setState({ data:ctx.data })
  await dueTask(plan,ctx,20)
  expect(invoke).not.toHaveBeenCalled()
  ctx.accounts.a = { ready:true, identity:'owner', version:'cli', models:[{id:'m',efforts:[]}] } as any
  vi.mocked(invoke).mockImplementation((async (cmd: string, args: any) => {
    if (cmd === 'history') return []
    if (cmd === 'workspace') return ctx.data
    if (cmd === 'schedules' && args.action.type === 'claim') return [claimed]
  }) as typeof invoke)
  await dueTask(plan,ctx,20)
  expect(invoke).toHaveBeenCalledWith('schedules', {action:{type:'claim',version:'v1',next:null}})
  expect(invoke).toHaveBeenCalledWith('send_message', expect.objectContaining({request:expect.objectContaining({
    operation:'reserved', chat:'c', identity:'owner', profile:'a', text:'Review', context:'', approval:null,
  })}))
  expect(invoke).toHaveBeenLastCalledWith('schedules', {action:{type:'finish',version:'v2'}})
  vi.mocked(invoke).mockClear()
  await dueTask(claimed as Plan,ctx,70_000)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('schedules', {action:{type:'finish',version:'v2'}})
})
