import { statusText, tr } from '../i18n'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, Download, Pencil, Plus, RotateCcw, Trash2, Upload } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { accentPresets, colors, exportTheme, families, familyOf, fonts, foreground, hex, importTheme, mainPresets, parseTheme, resolveTheme, uniqueName } from '../state/themes'
import { Glass } from './Glass'
import { Letters } from './Lettering'
import { Wallpaper } from './Wallpaper'
import { tabs, ThemeControls } from './ThemeControls'
import type { Tab } from './ThemeControls'
import { discardMedia, inspectMedia, storeMedia } from '../state/themeMedia'
import { defaults } from '../state/appearance'
import { wallpaperUrl } from '../state/wallpaper'
import type { Base, Color, Library, SavedTheme, Theme, Themes } from '../state/themes'

function hexValue(input: string) {
  const next = input.startsWith('#') ? input : '#' + input
  return hex.test(next) ? next.toLowerCase() : undefined
}

function ColorControl({ name, label, value, raw, update, blur }: {
  name: Color, label: string, value: string, raw?: string, update: (input: string) => void, blur?: () => void,
}) {
  return <div className="color-control">
    <label htmlFor={'hex-' + name}>{label}</label>
    <div><input type="color" aria-label={tr("Choose color • ") + label} value={value}
      onChange={e => update(e.target.value)} />
    <input id={'hex-' + name} type="text" spellCheck={false} autoComplete="off" maxLength={7}
      value={raw ?? value} aria-invalid={raw !== undefined && !hexValue(raw)}
      onBlur={blur} onChange={e => update(e.target.value)} /></div>
  </div>
}

function PresetColor({ name, value, original, change, children, disabled }: {
  name: 'accent' | 'surface', value: string, original: string, change: (color: string) => void,
  children?: React.ReactNode, disabled?: boolean,
}) {
  const [raw, setRaw] = useState<string>()
  const reset = name === 'accent' ? tr("Reset accent") : tr("Reset background color")
  return <div className="preset-color">
    <fieldset disabled={disabled}>
      <ColorControl name={name} label={name === 'accent' ? tr("Accent color") : tr("Background color")}
        value={value} raw={raw} blur={() => setRaw(undefined)}
        update={input => {
          const next = hexValue(input)
          setRaw(next ? undefined : input)
          if (next && next !== value) change(next)
        }} />
      <button className="icon" title={reset} aria-label={reset}
        disabled={value === original} onClick={() => { setRaw(undefined); change(original) }}><RotateCcw /></button>
    </fieldset>
    {children}
  </div>
}

function Thumbnail({ theme: t }: { theme: Theme }) {
  const a = { ...defaults, ...t.look }
  const image = wallpaperUrl(t)
  const tint = t.surface + Math.round(a.veil * 2.55).toString(16).padStart(2, '0')
  return <span aria-hidden="true" className="theme-thumb" style={{
    background: image ? `linear-gradient(${tint}, ${tint}), url("${image}") center / cover` : t.surface,
    color: foreground(t.surface), borderRadius: Math.min(a.edge, 12),
  }}>
    <span style={{ background: t.side, color: foreground(t.side) }}><i /><i /><i /><i /></span>
    <span><b style={{ background: t.bubble, borderRadius: t.bubbleRadius / 3 }} /><i /><i />
      <span style={{ background: t.editor, borderRadius: t.radius / 3 }}><b style={{ background: t.accent }} /></span>
    </span>
  </span>
}

function ThemeSample({ theme: t, themes, run }: { theme: SavedTheme, themes: Themes, run: number }) {
  return <div className="theme-sample" aria-hidden="true" style={{ background: t.surface, color: foreground(t.surface) }}>
    <Wallpaper theme={t} motion={themes.motion} />
    <div className="sample-side" style={{ color: foreground(t.side) }}>
      <span style={{ background: t.accent }} /><i /><i /><i />
    </div>
    <div style={{ fontSize: t.size, fontFamily: fonts[t.font].family, width: (54 + (t.width - 600) / 15) + '%' }}>
      <span className="sample-question" style={{ borderRadius: t.bubbleRadius }}>{tr("What's next?")}</span>
      <span className="sample-reply" key={themes.effect + run}>
        {themes.effect !== 'none' && themes.effect !== 'classic' ? <Letters text={tr("Let's keep going.")} preview /> : tr("Let's keep going.")}
      </span>
      <div className="sample-field" style={{ borderRadius: t.radius, color: foreground(t.editor) }}>
        {themes.glass && <Glass theme={t} placement="sample" />}
        <Plus /><span style={{ background: t.accent, color: foreground(t.accent) }}><ArrowUp /></span>
      </div>
    </div>
  </div>
}

type Props = {
  themes: Themes, editing: boolean, edit: (editing: boolean) => void,
  pending: boolean, setPending: (busy: boolean) => void,
}

export function Customization({ themes, editing, edit, pending, setPending }: Props) {
  const { active, library, commit, setPreview } = themes
  const [draft, setDraft] = useState<SavedTheme>(active)
  const [remove, setRemove] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const create = useRef<HTMLButtonElement>(null)
  const returning = useRef(false)
  const savedTheme = library.custom.find(t => t.id === draft.id)
  const isNew = !savedTheme
  const preset = accentPresets.find(t => t.id === active.id)
  const family = familyOf(active.id)
  const [folded, setFolded] = useState(false)
  const background = preset && library.backgrounds?.[preset.id]
  const linked = background?.linked ?? true
  const all = [...mainPresets, ...library.custom]
  const duplicate = draft.name.trim() !== savedTheme?.name &&
    all.some(t => t.id !== draft.id && t.name.toLowerCase() === draft.name.trim().toLowerCase())

  useLayoutEffect(() => {
    if (!editing && returning.current) {
      create.current?.focus({ preventScroll: true })
      returning.current = false
      setDraft(active)
    }
  }, [editing, active])

  function clear() { setError(''); setNotice(''); setRemove('') }
  function change(t: SavedTheme) { setDraft(t); setPreview(t); clear() }

  function begin(t: Theme, originalId?: string) {
    returning.current = true
    const name = originalId ? t.name : uniqueName(library, t.name)
    change({ ...t, id: originalId ?? 'custom-' + crypto.randomUUID(), name })
    edit(true)
  }

  function apply(patch: Partial<Library>) {
    clear()
    try {
      commit({ ...library, ...patch })
      edit(false)
    } catch (e) { setError((e as Error).message) }
  }

  function choose(id: Base) {
    const group = familyOf(id)
    setFolded(false)
    apply({ active: id, ...(group && { variants: { ...library.variants, [group.id]: id } }) })
  }

  function setBackground(color: string, linked: boolean) {
    if (preset) apply({ backgrounds: { ...library.backgrounds, [preset.id]: { color, linked } } })
  }

  async function share(t: SavedTheme) {
    clear()
    setPending(true)
    try {
      const saved = await invoke<boolean>('export_theme', { json: exportTheme(t) })
      if (saved) setNotice(t.media ? tr("Theme saved without the local background.") : tr("Theme saved to file."))
    } catch (e) { setError(typeof e === 'string' ? statusText(e) : tr("Could not save the theme file.")) }
    finally { setPending(false) }
  }

  async function load(file: File) {
    clear()
    setPending(true)
    try {
      if (file.size > 16384) throw Error()
      begin(importTheme(await file.text()))
    } catch { setError(tr("Could not open this theme. Choose a Pult JSON file up to 16 KiB.")) }
    finally { setPending(false) }
  }

  async function save() {
    setPending(true)
    let added: string | undefined
    try {
      const theme = parseTheme(draft)
      if (draft.file) added = await storeMedia(draft.file)
      const saved = { ...theme, id: draft.id, media: added ?? draft.media }
      commit({ ...library, active: saved.id, custom: isNew ? [...library.custom, saved] : library.custom.map(t => t.id === saved.id ? saved : t) })
      clear()
      edit(false)
    } catch (e) {
      if (added) discardMedia(added)
      setError((e as Error).message)
    } finally { setPending(false) }
  }
  async function pick(file: File) {
    clear()
    setPending(true)
    try {
      await inspectMedia(file)
      change({ ...draft, file, media: undefined })
    } catch (e) { setError((e as Error).message) }
    finally { setPending(false) }
  }

  if (editing) return <ThemeEditor value={draft} change={change} isNew={isNew} duplicate={duplicate} error={error}
    themes={themes} pending={pending} pick={pick} save={save}
    cancel={() => { clear(); setPreview(null); edit(false) }} />

  return <>
    <div className="theme-bar"><h4>{tr("Appearance")}</h4>
      <label className="check" title={tr("Move the pointer to scatter the snow.")}>
        <input type="checkbox" checked={themes.winter} onChange={e => themes.setWinter(e.target.checked)} />{tr("Winter mode")}
      </label>
      <label className="check" title={tr("Pause animated backgrounds and turn off shaders and text effects")}>
        <input type="checkbox" checked={themes.eco} onChange={e => themes.economy(e.target.checked)} />{tr("Power saver")}
      </label>
    </div>
    {themes.eco ? <p>{tr("Power saver pauses the background and snow, and turns off glass and text effects.")}</p> :
      themes.winter && !themes.motion && <p>{tr("Snow is paused because your device limits motion.")}</p>}
    <div className="theme-presets" role="group" aria-label={tr("Built-in themes")}>
      {families.map((group, index) => {
        const selected = group === family
        const id = library.variants?.[group.id] ?? group.id
        const rowEnd = index % 3 === 2
        return <Fragment key={group.id}>
          <button disabled={pending} aria-pressed={selected} aria-expanded={selected && !folded}
            aria-controls={selected && !folded ? 'theme-variants' : undefined}
            onClick={() => selected ? setFolded(!folded) : choose(id)}>
            <Thumbnail theme={resolveTheme(library, id)} />
            <span>{group.parent.name}<ChevronDown /></span>
          </button>
          {rowEnd && family && !folded && families.slice(index - 2, index + 1).includes(family) &&
            <div className="theme-presets theme-variants" id="theme-variants" role="group"
              aria-label={tr("{0} variants", family.parent.name)}>
              {family.options.map(t => <button key={t.id} disabled={pending} aria-pressed={t.id === active.id}
                onClick={() => choose(t.id)}>
                <Thumbnail theme={resolveTheme(library, t.id)} />
                <span>{t.id === family.id ? tr(family.original) : t.name}{t.id === active.id && <Check />}</span>
              </button>)}
            </div>}
        </Fragment>
      })}
    </div>
    {preset && <fieldset className="preset-colors" key={preset.id} disabled={pending}>
      <PresetColor name="accent" value={active.accent} original={preset.accent}
        change={accent => apply({ accents: { ...library.accents, [preset.id]: accent === preset.accent ? undefined : accent } })} />
      <PresetColor name="surface" value={background?.linked === false ? background.color : active.accent} original={preset.accent}
        disabled={linked} change={color => setBackground(color, false)}>
        <label className="check"><input type="checkbox" role="switch" checked={linked}
          onChange={e => setBackground(background?.color ?? active.accent, e.target.checked)} />{tr("Match accent")}</label>
      </PresetColor>
    </fieldset>}
    <div className="theme-tools">
      <h4>{tr("My themes")}</h4>
      <input hidden ref={picker} type="file" accept=".json,application/json" aria-label={tr("Theme file")} onChange={e => {
        const file = e.target.files?.[0]
        if (file) void load(file)
        e.target.value = ''
      }} />
      <button className="plain" disabled={pending} onClick={() => picker.current?.click()}><Upload />{tr("Import")}</button>
      <button ref={create} disabled={pending} onClick={() => begin({ ...active, name: tr("My theme") })}><Plus />{tr("Create theme")}</button>
    </div>
    {!library.custom.length && <p className="theme-intro">{tr("Create a copy of “{0}” to change fonts, panels and effects.", active.name)}</p>}
    {library.custom.map(t => <div key={t.id} className="theme-row">
      {remove === t.id ? <>
        <span className="min-w-0">{tr('Delete “{0}”?', t.name)}</span>
        <button className="plain ml-auto" autoFocus onClick={clear}>{tr("Cancel")}</button>
        <button onClick={() => apply({ active: active.id === t.id ? t.base : active.id, custom: library.custom.filter(item => item.id !== t.id) })}>{tr("Delete")}</button>
      </> : <>
        <button className="plain theme-name" aria-pressed={active.id === t.id} disabled={pending} onClick={() => apply({ active: t.id })}>
          <span className="theme-chips" aria-hidden="true">{[t.side, t.surface, t.bubble, t.accent].map((c, i) =>
            <i key={i} style={{ background: c }} />)}</span>
          <span className="truncate">{t.name}</span>{active.id === t.id && <Check />}</button>
        <button className="icon" disabled={pending} aria-label={tr("Edit ") + t.name} title={tr("Edit")} onClick={() => begin(t, t.id)}><Pencil /></button>
        <button className="icon" disabled={pending} aria-label={tr("Export ") + t.name} title={tr("Export JSON")} onClick={() => void share(t)}><Download /></button>
        <button className="icon" disabled={pending} aria-label={tr("Delete ") + t.name} title={tr("Delete")} onClick={() => { clear(); setRemove(t.id) }}><Trash2 /></button>
      </>}
    </div>)}
    {error && <p className="warning" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </>
}

function ThemeEditor({ value, change, isNew, duplicate, error, cancel, save, themes, pending, pick }: {
  themes: Themes, pending: boolean, pick: (file: File) => void,
  value: SavedTheme, change: (t: SavedTheme) => void, isNew: boolean, duplicate: boolean,
  error: string, cancel: () => void, save: () => void,
}) {
  const [raw, setRaw] = useState<Partial<Record<Color, string>>>({})
  const [tab, select] = useState<Tab>("Colors")
  const [run, replay] = useState(0)
  const name = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    name.current?.focus({ preventScroll: true })
    name.current?.select()
    name.current?.closest('.editor-body')?.scrollTo?.(0, 0)
  }, [])
  function reset(id: string) {
    setRaw({})
    change({ ...resolveTheme({ active: id, custom: [] }), id: value.id, name: value.name })
  }
  function updateColor(key: Color, input: string) {
    const next = hexValue(input)
    setRaw(previous => ({ ...previous, [key]: input }))
    if (next) change({ ...value, [key]: next })
  }
  const invalid = Object.values(raw).some(s => !hexValue(s))
  const message = error || (duplicate ? tr("This name is taken.") : invalid ? tr("Enter a hex color such as #70dfaf.") : '')
  return <form className="theme-editor" onSubmit={e => {
    e.preventDefault()
    if (!pending && !invalid && !duplicate && value.name.trim()) save()
  }}>
    <fieldset disabled={pending} className="editor-body">
      <div className="theme-identity">
        <label>{tr("Theme name")}
          <input ref={name} required maxLength={40} value={value.name} onChange={e => change({ ...value, name: e.target.value })} />
        </label>
        <label>{tr("Base theme")}
          <select value={value.base} onChange={e => reset(e.target.value)}>
            {families.map(group => <optgroup label={group.parent.name} key={group.id}>
              {group.options.map(t => <option value={t.id} key={t.id}>
                {group.parent.name} · {group.id === t.id ? tr(group.original) : t.name}
              </option>)}
            </optgroup>)}
          </select>
        </label>
      </div>
      <ThemeSample theme={value} themes={themes} run={run} />
      <div className="palette-title">
        <div role="group" aria-label={tr("Theme settings")}>
          {tabs.map(t => <button key={t} type="button" aria-pressed={tab === t} disabled={invalid && tab !== t}
            onClick={() => select(t)}>{tr(t)}</button>)}
        </div>
        <button type="button" className="plain" title={tr("Restore base theme settings")} aria-label={tr("Reset")} onClick={() => reset(value.base)}>
          <RotateCcw /></button></div>
      {tab === "Colors" && <div className="theme-colors">
        {(Object.keys(colors) as Color[]).map(k => <ColorControl key={k} name={k} label={tr(colors[k])}
          value={value[k]} raw={raw[k]} update={input => updateColor(k, input)} />)}
      </div>}
      {tab === "Text and size" && <div className="theme-dimensions">
        <label className="font-control">{tr("Chat font")}
          <select value={value.font} onChange={e => change({ ...value, font: e.target.value as Theme['font'] })}>
            {Object.entries(fonts).map(([id,f]) => <option key={id} value={id}>{tr(f.name)}</option>)}
          </select>
        </label>
        {([['size', tr("Text size"), 12, 24], ['width', tr("Chat width"), 600, 1200],
          ['bubbleRadius', tr("Message corners"), 0, 36], ['radius', tr("Input corners"), 0, 36]] as const)
          .map(([k, label, min, max]) => <label className="range-control" key={k}>{label}
            <input type="range" min={min} max={max} value={value[k]} aria-label={label} aria-valuetext={value[k] + tr(" pixels")}
              onChange={e => change({ ...value, [k]: e.target.valueAsNumber })} /><span>{value[k]} px</span>
          </label>)}
      </div>}
      <ThemeControls value={value} change={change} tab={tab} pick={pick} motion={themes.motion}
        eco={themes.eco} replay={() => replay(n => n + 1)} />
    </fieldset>
    <div className="prefs-footer">
      {message && <small className="warning" role="alert">{message}</small>}
      <button type="button" className="plain" disabled={pending} onClick={cancel}>{tr("Cancel")}</button>
      <button className="primary" type="submit" disabled={pending || !value.name.trim() || duplicate || invalid}>{isNew ? tr("Save theme") : tr("Save")}</button>
    </div>
  </form>
}
