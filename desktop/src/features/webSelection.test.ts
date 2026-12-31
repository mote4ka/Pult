import { afterEach, expect, it } from 'vitest'
import expression from '../../src-tauri/src/codex_web/selection.js?raw'

// Only the fixed expression bundled with the Mac app runs on this local fixture.
const read = new Function('location', 'return (' + expression + ')')
const chat = { origin:'https://chatgpt.com', pathname:'/codex/cloud' }

function select(start: Node, end: Node = start) {
  const range = document.createRange()
  range.setStart(start, 0)
  range.setEnd(end, end.textContent!.length)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
}

afterEach(() => {
  window.getSelection()!.removeAllRanges()
  document.body.replaceChildren()
})

it('returns only selected text from allowed conversation routes, never HTML or links', () => {
  document.body.innerHTML = '<p>unselected <a href="https://example.org/private"><b>selected 🐈</b></a> other</p>'
  expect(read(chat)).toEqual({kind:'empty'})
  select(document.querySelector('b')!.firstChild!)
  for (const pathname of ['/codex/cloud','/codex/tasks/abc','/c/abc','/g/team/c/abc','/']) {
    expect(read({...chat, pathname})).toEqual({kind:'text',text:'selected 🐈'})
  }
  for (const pathname of ['/auth/login','/codex/device','/codex/%61uth','/settings','/codex/cloud/login']) {
    expect(read({...chat,pathname})).toEqual({kind:'blocked'})
  }
  expect(read({...chat,origin:'https://auth.openai.com'})).toEqual({kind:'blocked'})
})

it('rejects selections in composers, forms and across fields', () => {
  for (const field of ['<form>hidden</form>', '<p contenteditable="true">hidden</p>', '<div role="textbox">hidden</div>']) {
    document.body.innerHTML = '<p>first</p>'+field+'<p>last</p>'
    select(document.body.children[1]!.firstChild!)
    expect(read(chat)).toEqual({kind:'blocked'})
    select(document.body.firstChild!.firstChild!, document.body.lastChild!.firstChild!)
    expect(read(chat)).toEqual({kind:'blocked'})
  }
})

it('refuses oversized selections without truncating code or splitting Unicode', () => {
  document.body.textContent = '🤖'.repeat(16001)
  select(document.body.firstChild!)
  expect(read(chat)).toEqual({kind:'long'})
})
