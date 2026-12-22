import { vi, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { LinkAttachment, publicLinks } from './LinkAttachment'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}))
const url='https://github.com/mote4ka/Pult'
it('offers HTTPS URLs once without accepting credentials',()=>{
  expect(publicLinks('('+url+'). '+url+' http://site.com https://user:password@site.com')).toEqual([url])
})
it('only fetches on click and quotes the result in the draft',async()=>{
  const append=vi.fn()
  vi.mocked(invoke).mockResolvedValueOnce('README\nproject')
  render(<LinkAttachment text={url} disabled={false} append={append}/>)
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button'))
  await waitFor(()=>expect(append).toHaveBeenCalledOnce())
  expect(invoke).toHaveBeenCalledWith('read_public_page',{url})
  const draft=append.mock.calls[0]![0]
  expect(draft).toContain('> README\n> project')
  expect(publicLinks(draft)).toEqual([])
  cleanup()
})
it('never overwrites an edited prompt with a late page',async()=>{
  const append=vi.fn()
  let done!:(value:string)=>void
  vi.mocked(invoke).mockReturnValueOnce(new Promise<string>(resolve=>{done=resolve}))
  const view=render(<LinkAttachment text={url} disabled={false} append={append}/>)
  fireEvent.click(screen.getByRole('button'))
  view.rerender(<LinkAttachment text="new" disabled={false} append={append}/>)
  await act(async()=>done('old'))
  expect(append).not.toHaveBeenCalled()
  cleanup()
})
