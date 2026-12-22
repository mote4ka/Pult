import { tr } from '../i18n'
import { useRef, type ReactNode } from 'react'
import { FileUp, RotateCcw, WandSparkles, X } from 'lucide-react'
import { choices, defaults, ranges, tones } from '../state/appearance'
import type { Appearance, Tone } from '../state/appearance'
import { fonts, variables } from '../state/themes'
import type { SavedTheme } from '../state/themes'
import { mediaAccept } from '../state/themeMedia'

export const tabs = ["Colors", "Text and size", "Background", "Panels", "Replies"] as const
export type Tab = typeof tabs[number]

type Reset = { label: string, changed: boolean, reset: () => void }

export function ResetField({ label, changed, reset }: Reset) {
  const title = tr("Reset • {0}", label)
  return <button type="button" className="icon reset-field" title={title} aria-label={title}
    disabled={!changed} onClick={reset}><RotateCcw /></button>
}

function Setting({ children, ...reset }: Reset & { children: ReactNode }) {
  return <div className="theme-setting">{children}<ResetField {...reset} /></div>
}

export function ThemeControls({ value, original, tab, change, pick, replay, motion, eco }: {
  original: SavedTheme,
  value: SavedTheme, tab: Tab, change: (next: SavedTheme) => void, pick: (file: File) => void,
  replay: () => void, motion: boolean, eco: boolean,
}) {
  const file = useRef<HTMLInputElement>(null)
  const a = { ...defaults, ...value.look }
  const hasMedia = !!(value.file || value.media)
  const initial = { ...defaults, ...original.look }
  const update = (patch: Partial<Appearance>) => change({ ...value, look: { ...value.look, ...patch } })
  function restore<K extends keyof Appearance>(k: K) {
    const wallpaper = k === 'wallpaper'
    const changed = a[k] !== initial[k] || wallpaper && (value.file !== original.file || value.media !== original.media)
    return { changed, reset() {
      const look = { ...value.look }
      if (original.look?.[k] === undefined) delete look[k]
      else look[k] = original.look[k]
      change({ ...value, look, ...(wallpaper && { media: original.media, file: original.file }) })
    } }
  }
  function range(...keys: (keyof typeof ranges)[]) {
    return keys.map(k => {
      const [id, min, max, , suffix] = ranges[k]
      const label = tr(id)
      const unit = suffix === 'ms' ? tr('ms') : suffix
      return <Setting key={k} label={label} {...restore(k)}>
        <label className="range-control">{label}
          <input type="range" min={min} max={max} step={k === 'weight' ? 50 : 1}
            aria-label={label} aria-valuetext={a[k] + ' ' + unit} value={a[k]}
            onChange={e => update({ [k]: e.target.valueAsNumber })} /><span>{a[k]} {unit}</span>
        </label>
      </Setting>
    })
  }
  function select(k: keyof typeof choices, label: string) {
    return <Setting label={label} {...restore(k)}>
      <label className="font-control">{label}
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
    </Setting>
  }
  if (tab === "Colors") {
    const css = variables(value)
    const props = { reply: 'reply-ink', prompt: 'bubble-ink', links: 'link', code: 'code-ink',
      codeBg: 'code-bg', heading: 'heading-ink', rule: 'rule', highlight: 'highlight' }
    return <div className="tone-grid">{(Object.keys(tones) as Tone[]).map(k =>
      <div key={k} className="tone-row">
        <label>{tr(tones[k])}<input aria-label={tr(tones[k])} type="color" value={css[props[k]]}
          onChange={e => update({ [k]: e.target.value })} /></label>
        {initial[k] && <button type="button" className="icon" title={tr("Auto • ") + tr(tones[k])} aria-label={tr("Auto • ") + tr(tones[k])}
          disabled={!a[k]} onClick={() => update({ [k]: undefined })}><WandSparkles /></button>}
        <ResetField label={tr(tones[k])} {...restore(k)} />
      </div>)}</div>
  }
  return <div className="theme-dimensions">
    {tab === "Text and size" && <>
      <Setting label={tr("Chat font")} changed={value.font !== original.font} reset={() => change({ ...value, font: original.font })}>
        <label className="font-control">{tr("Chat font")}
          <select value={value.font} onChange={e => change({ ...value, font: e.target.value as SavedTheme['font'] })}>
            {Object.entries(fonts).map(([id,f]) => <option key={id} value={id}>{tr(f.name)}</option>)}
          </select>
        </label>
      </Setting>
      {([['size', tr("Text size"), 12, 24], ['width', tr("Chat width"), 600, 1200],
        ['bubbleRadius', tr("Message corners"), 0, 36], ['radius', tr("Input corners"), 0, 36]] as const)
        .map(([k, label, min, max]) => <Setting key={k} label={label} changed={value[k] !== original[k]}
          reset={() => change({ ...value, [k]: original[k] })}>
          <label className="range-control">{label}
            <input type="range" min={min} max={max} value={value[k]} aria-label={label} aria-valuetext={value[k] + tr(" pixels")}
              onChange={e => change({ ...value, [k]: e.target.valueAsNumber })} /><span>{value[k]} px</span>
          </label>
        </Setting>)}
      {select('uiFont', tr("Interface font"))}
      {range('codeSize', 'spacing')}
    </>}
    {tab === "Background" && <>
      {select('wallpaper', tr("App background"))}
      {!hasMedia && a.wallpaper !== 'none' && <div className="tone-row wallpaper-color">
        <label>{tr("Background color")}<input type="color" disabled={a.matchAccent}
          value={a.matchAccent ? value.accent : a.tint ?? value.accent} onChange={e => update({ tint: e.target.value })} /></label>
        <ResetField label={tr("Background color")} {...restore('tint')} />
        <label className="check"><input type="checkbox" role="switch" checked={!!a.matchAccent}
          onChange={e => update({ matchAccent: e.target.checked })} />{tr("Match accent")}</label>
        <ResetField label={tr("Match accent")} {...restore('matchAccent')} />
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
