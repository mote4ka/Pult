import { beforeEach, expect, it, vi } from 'vitest'
import { emptyChat } from './routing'
import { DraftBook } from './drafts'
import { MessageQueues } from './messageQueue'

const route = { chat:'chat', project:'project', profile:'profile', identity:'login' }
beforeEach(() => localStorage.clear())

it('claims each head once, locks it until acknowledgement and restores failed submissions', () => {
  const queues = new MessageQueues('scope', true, vi.fn())
  queues.add(route, 'running', 'one', [])
  queues.add(route, 'running', 'two', [])
  const stale = queues.chats.get(route.chat)!
  const [a,b] = stale.items
  queues.move(route.chat, b!.id, a!.id)
  expect(queues.claim(stale, 'stale')).toBe(false)
  const q = queues.chats.get(route.chat)!
  expect(queues.claim(q, 'next')).toBe(true)
  expect(queues.claim(q, 'again')).toBe(false)
  queues.edit(route.chat, b!.id, 'edited')
  queues.remove(route.chat, b!.id)
  queues.settle(route.chat, 'wrong', true)
  expect(queues.count).toBe(2)
  queues.settle(route.chat, 'next', false)
  const paused = queues.chats.get(route.chat)!
  expect(paused.items[0]?.text).toBe('two')
  expect(paused.paused).toBe('interrupted')
  expect(queues.claim(paused, 'auto')).toBe(false)
  queues.resume(paused)
  expect(queues.claim(queues.chats.get(route.chat)!, 'approved')).toBe(true)
  queues.settle(route.chat, 'approved', true)
  queues.settle(route.chat, 'approved', false)
  expect(queues.chats.get(route.chat)?.items.map(i => i.text)).toEqual(['one'])
})

it('drops helper handles on disk and lets a queued task proceed without a revoked helper', () => {
  const queues = new MessageQueues('scope', true, vi.fn())
  const helper = {provider:'cloud', api:'deepseek', model:'model-x', connection:'old-handle'} as const
  queues.add(route, 'running', 'check project', [], [], false, helper)
  const head = queues.chats.get(route.chat)!.items[0]!
  expect(head.helper).toEqual(helper)
  expect(JSON.stringify(localStorage)).not.toContain('old-handle')
  expect(JSON.stringify(localStorage)).not.toContain('deepseek')
  const restored = new MessageQueues('scope', true, vi.fn()).chats.get(route.chat)!
  expect(restored.paused).toBe('restored')
  expect(restored.items[0]?.helper).toBeUndefined()
  expect(restored.items[0]?.restoredWithoutHelper).toBe(true)
  queues.removeHelper(route.chat, head.id)
  const q = queues.chats.get(route.chat)!
  expect(q.paused).toBe('manual')
  expect(q.items[0]?.text).toBe('check project')
  expect(q.items[0]?.helper).toBeUndefined()
})

it('restores text paused and scoped to the original recipient, never partial file messages', () => {
  const book = new DraftBook('scope', vi.fn())
  book.queues.add(route, 'turn', 'ordinary', [])
  expect(book.canRestart()).toBe(true)
  book.queues.add(route, 'turn', 'with files', [{kind:'document', name:'sample', text:'contents'}])
  expect(book.canRestart()).toBe(false)
  expect(JSON.stringify(localStorage)).not.toContain('with files')
  expect(JSON.stringify(localStorage)).not.toContain('contents')
  const after = new DraftBook('scope', vi.fn())
  expect(after.queues.chats.get('chat')).toMatchObject({ ...route, paused:'restored', waitingFor:null,
    items:[{text:'ordinary',files:[]}] })
  for (const key of ['project','profile','identity']) {
    expect(after.queues.add({...route,[key]:'other'},'other','wrong',[])).toBe(false)
  }
  expect(new DraftBook('different',vi.fn()).queues.count).toBe(0)
  after.retain(new Set())
  expect(new DraftBook('scope',vi.fn()).queues.count).toBe(0)
})

it('honors draft privacy, clearing and the update guard', () => {
  const book = new DraftBook('scope', vi.fn())
  book.queues.add(route,'op','private',[])
  book.configure(false)
  expect(book.queues.count).toBe(1)
  expect(book.canRestart()).toBe(false)
  expect(JSON.stringify(localStorage)).not.toContain('private')
  book.configure(true)
  expect(book.canRestart()).toBe(true)
  localStorage.clear()
  expect(book.canRestart()).toBe(false)
  book.retry()
  expect(book.canRestart()).toBe(true)
  book.clear()
  expect(book.queues.count).toBe(0)
  expect(new DraftBook('scope', vi.fn()).queues.count).toBe(0)
})

it.each(['pult.saveDrafts:scope', 'pult.queue.v1:scope'])('retries reading %s without overwriting the old queue', key => {
  const saved = new DraftBook('scope', vi.fn())
  saved.queues.add(route, 'running', 'do not lose', [])
  const original = Storage.prototype.getItem
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k) {
    if (k === key) throw Error('unavailable')
    return original.call(this, k)
  })
  const book = new DraftBook('scope', vi.fn())
  try {
    expect(book.canRestart()).toBe(false)
    expect(book.queues.add(route, 'running', 'replacement', [])).toBe(false)
    book.retry()
    expect(book.loadingFailed).toBe(true)
  } finally { get.mockRestore() }
  book.retry()
  expect(book.queues.chats.get('chat')).toMatchObject({ paused: 'restored', items: [{ text: 'do not lose' }] })
  expect(book.canRestart()).toBe(true)
})

it('keeps a restored queue reachable when the first request left no history', () => {
  const chat = { id: route.chat, project: route.project, title: '', task: { goal: '', decisions: '', next: '' },
    archived: false, pinned: false, turns: 0, model: null, effort: null }
  const book = new DraftBook('scope', vi.fn())
  expect(emptyChat(chat, book)).toBe(true)
  book.queues.add(route, 'running', 'waiting', [])
  const restored = new DraftBook('scope', vi.fn())
  expect(emptyChat(chat, restored)).toBe(false)
  restored.clear()
  expect(emptyChat(chat, restored)).toBe(true)
})

it('binds a queued request to specific turns in other chats, including on restore', () => {
  const q = new MessageQueues('scope', true, vi.fn())
  expect(q.add(route, null, 'build', [])).toBe(false)
  expect(q.add(route, null, 'build', [], [[route.chat,'op']])).toBe(false)
  expect(q.add(route, null, 'build', [], [['a','first'], ['b','second']])).toBe(true)
  const restored = new MessageQueues('scope', true, vi.fn())
  const pending = restored.chats.get('chat')!
  expect(pending.paused).toBe('restored')
  expect(pending.items[0]?.after).toEqual([['a','first'], ['b','second']])
  restored.unlink('chat', pending.items[0]!.id)
  expect(restored.chats.get('chat')).toMatchObject({paused:'manual', items:[{text:'build',after:[]}]})
})
