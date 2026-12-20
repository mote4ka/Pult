import { tr } from '../i18n'
import { useRef } from 'react'
import { FileUp, RotateCcw, X } from 'lucide-react'
import { choices, defaults, ranges, tones } from '../state/appearance'
import type { Appearance, Tone } from '../state/appearance'
import { variables } from '../state/themes'
import type { SavedTheme } from '../state/themes'
import { mediaAccept } from '../state/themeMedia'

export const tabs = ["Colors", "Text and size", "Background", "Panels", "Replies"] as const
export type Tab = typeof tabs[number]

export function ThemeControls({ value, tab, change, pick, replay, motion, eco }: {
  value: SavedTheme, tab: Tab, change: (next: SavedTheme) => void, pick: (file: File) => void,
  replay: () => void, motion: boolean, eco: boolean,
}) {
  const file = useRef<HTMLInputElement>(null)
  const a = { ...defaults, ...value.look }
  const hasMedia = !!(value.file || value.media)
  const update = (patch: Partial<Appearance>) => change({ ...value, look: { ...value.look, ...patch } })
  function range(...keys: (keyof typeof ranges)[]) {
    return keys.map(k => {
      const [id, min, max, , suffix] = ranges[k]
      const label = tr(id)
      const unit = suffix === 'ms' ? tr('ms') : suffix
      return <label className="range-control" key={k}>{label}
        <input type="range" min={min} max={max} step={k === 'weight' ? 50 : 1}
          aria-label={label} aria-valuetext={a[k] + ' ' + unit} value={a[k]}
          onChange={e => update({ [k]: e.target.valueAsNumber })} /><span>{a[k]} {unit}</span>
      </label>
    })
  }
  function select(k: keyof typeof choices, label: string) {
    return <label className="font-control">{label}
      <select value={k === 'wallpaper' && hasMedia ? 'local' : a[k]} onChange={e => {
        if (k === 'wallpaper') change({ ...value, file: undefined, media: undefined,
          look: { ...value.look, wallpaper: e.target.value as Appearance['wallpaper'] } })
        else if (k === 'shader' && e.target.value === 'glass') {
          update({ shader: 'glass', fieldOpacity: value.look?.fieldOpacity ?? 54, sidebarOpacity: value.look?.sidebarOpacity ?? 75 })
        } else update({ [k]: e.target.value })
      }}>
        {k === 'wallpaper' && hasMedia && <option value="local">{tr("Custom file")}</option>}
        {Object.entries(choices[k]).map(([id, name]) => <option value={id} key={id}>{tr(name)}</option>)}
      </select>
    </label>
  }
  if (tab === "Colors") {
    const css = variables(value)
    const props = { reply: 'reply-ink', prompt: 'bubble-ink', links: 'link', code: 'code-ink',
      codeBg: 'code-bg', heading: 'heading-ink', rule: 'rule', highlight: 'highlight' }
    return <div className="tone-grid">{(Object.keys(tones) as Tone[]).map(k =>
      <div key={k} className="tone-row">
        <label>{tr(tones[k])}<input aria-label={tr(tones[k])} type="color" value={css[props[k]]}
          onChange={e => update({ [k]: e.target.value })} /></label>
        <button type="button" className="icon" title={tr("Auto • ") + tr(tones[k])} aria-label={tr("Auto • ") + tr(tones[k])}
          disabled={!value.look?.[k]} onClick={() => update({ [k]: undefined })}><RotateCcw /></button>
      </div>)}</div>
  }
  return <div className="theme-dimensions">
    {tab === "Text and size" && <>
      {select('uiFont', tr("Interface font"))}
      {range('codeSize', 'spacing')}
    </>}
    {tab === "Background" && <>
      {select('wallpaper', tr("App background"))}
      {!hasMedia && a.wallpaper !== 'none' && <div className="tone-row wallpaper-color">
        <label>{tr("Background color")}<input type="color" disabled={a.matchAccent}
          value={a.matchAccent ? value.accent : a.tint ?? value.accent} onChange={e => update({ tint: e.target.value })} /></label>
        <label className="check"><input type="checkbox" role="switch" checked={!!a.matchAccent}
          onChange={e => update({ matchAccent: e.target.checked, tint: a.tint ?? value.accent })} />{tr("Match accent")}</label>
      </div>}
      <div className="media-actions">
        <input type="file" hidden ref={file} aria-label={tr("Background file")} accept={mediaAccept} onChange={e => {
          const picked = e.target.files?.[0]
          if (picked) pick(picked)
          e.target.value = ''
        }} />
        <button type="button" onClick={() => file.current?.click()}><FileUp />{hasMedia ? tr("Replace file") : tr("Choose file")}</button>
        {hasMedia && <button type="button" className="plain" onClick={() => change({ ...value, file: undefined, media: undefined })}><X />{tr("Remove file")}</button>}
      </div>
      <p>{tr("JPG, PNG, WebP, GIF, MP4 or WebM up to 64 MiB. Custom backgrounds stay on this device and aren't included in JSON.")}</p>
      {(hasMedia || a.wallpaper !== 'none') && <>
        {range('veil')}{select('fit', tr("Scaling"))}
        {a.fit !== 'fill' && range('positionX', 'positionY')}
      </>}
      {!motion && <p>{tr("Motion is off. The background will show a single frame.")}</p>}
    </>}
    {tab === "Panels" && <>
      {select('shader', tr("Shader"))}
      {a.shader === 'glass' && <>{range('blur', 'bend')}
        {eco && <p>{tr("Turn off power saver to see the glass effect.")}</p>}</>}
      {select('frame', tr("Panel style"))}
      {a.frame !== 'plain' && range('edge', 'gap')}
      {range('sidebarOpacity', 'fieldOpacity', 'bubbleOpacity')}
    </>}
    {tab === "Replies" && <>
      {select('effect', tr("Text animation"))}
      {a.effect !== 'none' && <>
        {range('duration')}
        {motion ? <button className="plain replay" type="button" onClick={replay}><RotateCcw />{tr("Replay effect")}</button> :
          <p>{tr("Animations are disabled by your device or power saver.")}</p>}
      </>}
      {range('weight', 'leading', 'tracking')}
    </>}
  </div>
}
