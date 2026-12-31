import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { TextSelect, X } from 'lucide-react'
import { tr } from '../i18n'
import { possibleSecret } from '../local/transfer'
import { WebMemory } from './WebMemory'

type Props = Pick<ComponentProps<typeof WebMemory>, 'project' | 'name' | 'scope' | 'slots' |
  'disabled' | 'visit' | 'chatDestination'> & { active:number, ready:boolean }

export function WebSelection({ready, ...props}: Props) {
  const {active,disabled} = props
  const request = useRef(0)
  const [pending, wait] = useState(false)
  const [text, draft] = useState<string>()
  const [error, warn] = useState('')
  // Reject a late reply after a tab switch, sign-in, or another dialog.
  useLayoutEffect(() => {
    wait(false)
    return () => { request.current++ }
  }, [ready, disabled])
  async function capture() {
    if (pending || disabled || !ready) return
    const token = ++request.current
    wait(true)
    warn('')
    try {
      const selected = await invoke<string>('web_selection', {slot:active})
      if (token !== request.current || document.querySelector('dialog[open]')) return
      if (possibleSecret.test(selected)) {
        warn(tr('This selection may contain a secret. Select a different passage.'))
        return
      }
      draft(selected)
    } catch (reason) {
      if (token === request.current) warn(reason === 'empty' ? tr('Select part of a Web reply first.') :
        reason === 'long' ? tr('Select up to 32,000 characters.') :
        tr('Cannot read this selection. Select text in a reply outside forms and sign-in pages.'))
    } finally {
      if (token === request.current) wait(false)
    }
  }
  return <>
    <button className="web-assist web-selection" disabled={disabled || pending || !ready}
      aria-label={tr('From selection')} title={tr('Open the selected Web text in a shared memory draft')}
      onClick={() => void capture()}><TextSelect/><span>{tr('From selection')}</span></button>
    {error && <div className="web-selection-error" role="alert">
      <span>{error}</span>
      <button className="plain" disabled={disabled} onClick={() => { warn(''); draft('') }}>
        {tr('Enter manually')}
      </button>
      <button className="icon" aria-label={tr('Close')} onClick={() => warn('')}><X/></button>
    </div>}
    {text !== undefined && <WebMemory {...props} close={() => draft(undefined)}
      initial={{decision:text, author:'Web '+active, source:text ? tr('Codex Web selection') : tr('Work summary')}}/>}
  </>
}
