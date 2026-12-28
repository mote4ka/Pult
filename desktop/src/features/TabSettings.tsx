import { useState, type CSSProperties } from 'react'
import { Folder, X } from 'lucide-react'
import { tr } from '../i18n'

const key = 'pult.tabStyle'
const defaults = { height: 34, width: 220, equal: false, project: true, icons: true, close: true, accent: true }
type Style = typeof defaults

function readStyle(): Style {
  const style = { ...defaults }
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!saved) return style
    for (const name of ['equal', 'project', 'icons', 'close', 'accent'] as const) {
      if (typeof saved[name] === 'boolean') style[name] = saved[name]
    }
    if (Number.isInteger(saved.width) && saved.width >= 120 && saved.width <= 320) style.width = saved.width
    if ([28, 34, 40].includes(saved.height)) style.height = saved.height
  } catch { /* Fall back to the built-in appearance. */ }
  return style
}

export function useTabStyle() {
  const [style, set] = useState(readStyle)
  function change(patch: Partial<Style>) {
    const next = { ...style, ...patch }
    set(next)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Session only. */ }
  }
  const attributes = {
    'data-equal': style.equal, 'data-project': style.project, 'data-icons': style.icons,
    'data-close': style.close, 'data-accent': style.accent,
    style: { '--tab-height': style.height + 'px', '--tab-width': style.width + 'px' } as CSSProperties,
  }
  return { style, attributes, change }
}

// Keep the same color when projects change order or are renamed.
export function TabLabel({ title, project, id, status }: {
  title: string, project: string, id: string, status?: string,
}) {
  let hash = 0
  for (const ch of id) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) | 0
  // Spread adjacent project IDs around the color wheel.
  const hue = (Math.abs(hash) * 137 + 200) % 360
  return <>
    {status ? <span className={'thread-dot ' + status} aria-hidden="true" />
      : <Folder className="tab-icon" aria-hidden="true" style={{ color: `color-mix(in srgb, hsl(${hue} 85% 58%) 70%, var(--ink))` }} />}
    <span className="truncate tab-title">{title}</span>
    {project && <span className="truncate tab-project" aria-hidden="true">{project}</span>}
  </>
}

export function TabSettings({ value, pending }: { value: ReturnType<typeof useTabStyle>, pending: boolean }) {
  const { style, attributes, change } = value
  const toggle = (name: Exclude<keyof Style, 'height' | 'width'>, label: string) =>
    <label className="check"><input type="checkbox" checked={style[name]}
      onChange={e => change({ [name]: e.target.checked })} />{label}</label>
  return <fieldset className="tab-settings" disabled={pending}>
    <div className="tab-sample" aria-hidden="true" {...attributes}>
      <div className="pane-bar" data-focused="true">
        <div className="chat-tabs">
          {['Atlas', 'Forma'].map((project, index) =>
            <div className="chat-tab" key={project} data-active={index === 0}>
              <span className="tab-label"><TabLabel title={index ? tr('New chat') : tr('Plan')} project={project} id={project} /></span>
              <span className="close-tab"><X /></span>
            </div>)}
        </div>
      </div>
    </div>
    <label className="prefs-language">{tr('Tab height')}
      <select value={style.height} onChange={e => change({ height: Number(e.target.value) })}>
        {[28, 34, 40].map(n => <option key={n} value={n}>{n} px</option>)}
      </select>
    </label>
    <label className="tab-size">{style.equal ? tr('Tab width') : tr('Maximum tab width')}
      <input type="range" min="120" max="320" step="10" value={style.width}
        onChange={e => change({ width: Number(e.target.value) })} /><span>{style.width} px</span>
    </label>
    {toggle('equal', tr('Use equal tab widths'))}
    {toggle('project', tr('Show project names when multiple projects are open'))}
    {toggle('icons', tr('Show project icons'))}
    {toggle('close', tr('Always show close buttons'))}
    {toggle('accent', tr('Highlight the active tab with the accent color'))}
    <button className="plain" onClick={() => change(defaults)}>{tr('Reset tab settings')}</button>
    <p>{tr('Drag a tab to the edge of a chat to split the view. Middle-click to close a tab.')}</p>
  </fieldset>
}
