import { useLayoutEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { tr } from '../i18n'
import { defaultTheme, foreground, mainPresets, type Themes } from '../state/themes'
import './theme-welcome.css'

export function ThemeWelcome({ themes, done }: { themes: Themes, done: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [error, fail] = useState('')
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus()
    return () => dialog.close()
  }, [])

  function apply(active = themes.theme.id) {
    try {
      themes.commit({ ...themes.library, active })
      done()
    } catch (e) { fail(String(e)) }
  }
  return <dialog className="theme-welcome" aria-labelledby="theme-welcome-title" ref={ref}
    onCancel={event => { event.preventDefault(); apply(defaultTheme) }}>
    <h2 id="theme-welcome-title">{tr('Choose your theme')}</h2>
    <p>{tr('Change your theme or its colors anytime in Settings → Customization.')}</p>
    <div className="welcome-swatches">
      {mainPresets.map(t => {
        const picked = themes.theme.id === t.id
        return <button type="button" key={t.id} aria-pressed={picked} onClick={() => themes.setPreview(t)}>
          <span className="welcome-sample" aria-hidden="true" style={{ background: t.surface, color: foreground(t.surface) }}>
            <span style={{ background: t.side }}><i style={{ background: t.accent }} /></span>
            <b style={{ background: t.bubble }} />
            <i />
            <span style={{ background: t.editor, borderRadius: t.radius / 2 }}>
              <i style={{ background: t.accent }} />
            </span>
          </span>
          <span>{t.name}{picked && <Check aria-hidden="true" />}</span>
        </button>
      })}
    </div>
    {error && <p role="alert" className="warning">{error}</p>}
    <div className="welcome-confirm">
      {error && <button className="plain" onClick={done}>{tr('Continue without saving')}</button>}
      <button className="primary" onClick={() => apply()}>{tr('Continue')}</button>
    </div>
  </dialog>
}
