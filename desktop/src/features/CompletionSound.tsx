import { invoke } from '@tauri-apps/api/core'
import { Volume2, VolumeX } from 'lucide-react'
import { useEffect, useState } from 'react'
import { tr, type MessageKey } from '../i18n'

const choices = {
  ding: 'Ding', pop: 'Pop', chimes: 'Chimes', notify: 'Notification', off: 'No sound',
} as const satisfies Record<string, MessageKey>
type Sound = keyof typeof choices

export function CompletionSound() {
  const [sound, setSound] = useState<Sound>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<MessageKey>()
  useEffect(() => {
    let current = true
    invoke<Sound>('completion_sound', { sound: null }).then(value => {
      if (current) setSound(value)
    }).catch(() => {
      if (current) setError('Could not read the sound setting. Choose a sound to reset it.')
    }).finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [])

  async function change(value: Sound) {
    setBusy(true)
    setError(undefined)
    try {
      setSound(await invoke<Sound>('completion_sound', { sound: value }))
    } catch {
      setError('Could not save the sound setting.')
    } finally { setBusy(false) }
  }
  async function preview() {
    setBusy(true)
    setError(undefined)
    try {
      await invoke('preview_completion_sound', { sound })
    } catch {
      setError('Could not play this system sound. Try another sound or check your audio output.')
    } finally { setBusy(false) }
  }

  return <>
    <h4><label htmlFor="completion-sound">{tr('Task completion sound')}</label></h4>
    <div className="completion-sound">
      <select id="completion-sound" aria-describedby="completion-hint" value={sound ?? ''} disabled={busy}
        onChange={event => void change(event.currentTarget.value as Sound)}>
        {!sound && <option value="" disabled>—</option>}
        {Object.entries(choices).map(([id, label]) => <option value={id} key={id}>{tr(label)}</option>)}
      </select>
      <button disabled={busy || !sound || sound === 'off'} onClick={() => void preview()}>
        {sound === 'off' ? <VolumeX aria-hidden /> : <Volume2 aria-hidden />}{tr('Preview sound')}
      </button>
    </div>
    <small id="completion-hint">{tr('Plays after a successful reply. Background agents can play it even when Pult is closed.')}</small>
    {error && <p role="alert" className="warning">{tr(error)}</p>}
  </>
}
