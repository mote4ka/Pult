import { locale, tr, type MessageKey } from '../i18n'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { defaults, hex, parseAppearance } from './appearance'
import type { Appearance } from './appearance'
import { discardMedia } from './themeMedia'

export const colors = {
  accent: "Accent", surface: "Chat background", side: "Sidebar", editor: "Message field", bubble: "My messages",
} as const
export const fonts = {
  system: { name: "System", family: 'inherit' },
  serif: { name: "Serif", family: 'Georgia, "Times New Roman", serif' },
  mono: { name: "Monospace", family: 'Consolas, Menlo, monospace' },
} as const
type Family = 'omarchy' | 'lucid' | 'text'
export type Base = 'standard' | 'codex' | 'claude' | Family | 'graphite' | 'sand' | 'harbor' |
  'lucid-lagoon' | 'lucid-dusk' | 'lucid-frost' | 'text-mint' | 'text-violet' | 'text-ivory'
export type Color = keyof typeof colors
export type Theme = Record<Color, string> & {
  look?: Partial<Appearance>, name: string, base: Base, font: keyof typeof fonts, size: number, width: number, radius: number, bubbleRadius: number,
}
export type SavedTheme = Theme & { id: string, media?: string, file?: Blob }
type Preset = SavedTheme & { id: Base }
export type Library = {
  active: string, custom: SavedTheme[], accents?: Partial<Record<Base, string>>,
  backgrounds?: Partial<Record<Base, { color: string, linked: boolean }>>,
  variants?: Partial<Record<Family, Base>>,
}

export const mainPresets: Preset[] = [
  { id: 'standard', get name() { return tr("Standard") }, base: 'standard', surface: '#18191b', side: '#111214', editor: '#25272a',
    bubble: '#2c3033', accent: '#70dfaf', font: 'system', size: 15, width: 780, radius: 26, bubbleRadius: 21 },
  { id: 'codex', name: 'Codex', base: 'codex', surface: '#181819', side: '#161617', editor: '#343435',
    bubble: '#303031', accent: '#ffffff', font: 'system', size: 14, width: 810, radius: 22, bubbleRadius: 15 },
  { id: 'claude', name: 'Claude Code', base: 'claude', surface: '#262624', side: '#222220', editor: '#30302e',
    bubble: '#191918', accent: '#d97757', font: 'serif', size: 17, width: 758, radius: 18, bubbleRadius: 13 },
  { id: 'omarchy', name: 'Omarchy', base: 'omarchy', surface: '#0e0e14', side: '#121219', editor: '#1e2030',
    bubble: '#252839', accent: '#a3cf71', font: 'mono', size: 16, width: 820, radius: 2, bubbleRadius: 2,
    look: { wallpaper: 'pixels', uiFont: 'mono', veil: 10, reply: '#c4cce9', heading: '#a3cf71',
      frame: 'terminal', fieldOpacity: 70, sidebarOpacity: 86, edge: 2, effect: 'type', rule: '#404932', codeBg: '#161820' } },
  { id: 'lucid', name: 'Lucid', base: 'lucid', surface: '#101611', side: '#141916', editor: '#212924',
    bubble: '#394635', accent: '#bcf9b9', font: 'system', size: 20, width: 760, radius: 26, bubbleRadius: 18,
    look: { wallpaper: 'grove', veil: 48, shader: 'glass', effect: 'focus', weight: 650, tracking: -2,
      leading: 144, frame: 'tiled', edge: 19, gap: 12, sidebarOpacity: 70, fieldOpacity: 38, bend: 78, blur: 16 } },
  { id: 'text', name: 'Text', base: 'text', surface: '#161820', side: '#101217', editor: '#161820',
    bubble: '#262638', accent: '#ffcb77', font: 'mono', size: 15, width: 860, radius: 0, bubbleRadius: 0,
    look: { uiFont: 'mono', frame: 'terminal', edge: 0, effect: 'glow', rule: '#726c64', links: '#83d2e0',
      prompt: '#ffcb77', reply: '#d8d6cb', heading: '#99cba3', code: '#cba9ff' } },
]

const omarchy = mainPresets[3]!, lucid = mainPresets[4]!, terminal = mainPresets[5]!
const panels: Preset[] = [
  { id: 'graphite', get name() { return tr("Graphite") }, base: 'graphite', surface: '#0d0e10', side: '#0b0c0f', editor: '#1b1d21',
    bubble: '#242933', accent: '#9ebee9', font: 'mono', size: 15, width: 840, radius: 13, bubbleRadius: 10,
    look: { wallpaper: 'weave', uiFont: 'mono', frame: 'tiled', edge: 18, veil: 50, rule: '#525762',
      shader: 'glass', sidebarOpacity: 82, fieldOpacity: 50, effect: 'focus', heading: '#9ebee9' } },
  { id: 'sand', get name() { return tr("Sand") }, base: 'sand', surface: '#f1ebdf', side: '#eee8de', editor: '#f6f1e7',
    bubble: '#dad7c7', accent: '#416487', font: 'mono', size: 16, width: 810, radius: 2, bubbleRadius: 2,
    look: { wallpaper: 'peaks', uiFont: 'mono', frame: 'tiled', edge: 1, veil: 86, sidebarOpacity: 91, fieldOpacity: 67, rule: '#8b94a1',
      heading: '#8a552d', reply: '#313745', code: '#276560', codeBg: '#e9e3d6', effect: 'type' } },
  { id: 'harbor', get name() { return tr("Harbor") }, base: 'harbor', surface: '#122130', side: '#101e2a', editor: '#162937',
    bubble: '#243d50', accent: '#a4bf85', font: 'mono', size: 15, width: 840, radius: 4, bubbleRadius: 4,
    look: { wallpaper: 'peaks', uiFont: 'mono', frame: 'tiled', edge: 3, veil: 79, sidebarOpacity: 90, fieldOpacity: 73, rule: '#607c97',
      reply: '#daebf2', heading: '#8bbefa', links: '#8bbefa', effect: 'glow' } },
]

function variant(parent: Preset, id: Base, name: MessageKey, palette: Record<Color, string>, look: Partial<Appearance>): Preset {
  return { ...parent, id, base: id, get name() { return tr(name) }, ...palette, look: { ...parent.look, ...look } }
}

export const families: { id: Family, original: MessageKey, options: Preset[] }[] = [
  { id: 'omarchy', original: 'Pixels', options: [omarchy, ...panels] },
  { id: 'lucid', original: 'Olive', options: [
    lucid,
    variant(lucid, 'lucid-lagoon', 'Lagoon', { surface: '#091925', side: '#0b202e', editor: '#183644', bubble: '#234454', accent: '#62e3ea' },
      { wallpaper: 'peaks', veil: 69, bend: 56 }),
    variant(lucid, 'lucid-dusk', 'Dusk', { surface: '#211421', side: '#271825', editor: '#382336', bubble: '#51304a', accent: '#ffa3be' },
      { veil: 54, blur: 22 }),
    variant(lucid, 'lucid-frost', 'Frost', { surface: '#eaf2fe', side: '#e2eafa', editor: '#f4f8ff', bubble: '#cdddf9', accent: '#416ac1' },
      { wallpaper: 'peaks', veil: 75, fieldOpacity: 68, sidebarOpacity: 82 }),
  ] },
  { id: 'text', original: 'Amber', options: [
    terminal,
    variant(terminal, 'text-mint', 'Mint', { surface: '#0a1712', side: '#08120f', editor: '#0d1d18', bubble: '#153629', accent: '#67f5ad' },
      { rule: '#395f4e', prompt: '#67f5ad', reply: '#c3e6cf', heading: '#aeffba', links: '#85dfde', code: '#f4da93' }),
    variant(terminal, 'text-violet', 'Violet', { surface: '#181425', side: '#120f1b', editor: '#211c32', bubble: '#32294c', accent: '#c19bff' },
      { rule: '#5d5077', prompt: '#c19bff', reply: '#e7dcfa', heading: '#ffacdf', links: '#a5dcff', code: '#ffbf93' }),
    variant(terminal, 'text-ivory', 'Ivory', { surface: '#faf5e8', side: '#eee8d8', editor: '#fffaf0', bubble: '#e9dfcb', accent: '#9b4126' },
      { rule: '#b5a68d', prompt: '#9b4126', reply: '#35291c', heading: '#652e16', links: '#295c71', code: '#416244' }),
  ] },
]
export const accentPresets = families.flatMap(f => f.options)
export const presets = [...mainPresets.slice(0, 3), ...accentPresets]
export const familyOf = (id: string) => families.find(f => f.options.some(t => t.id === id))

export { hex }
const key = 'pult-themes-v1'
const integer = (n: unknown, min: number, max: number) => Number.isInteger(n) && Number(n) >= min && Number(n) <= max

// Project imported data onto a fixed schema. No CSS, file paths or external resources.
export function parseTheme(value: unknown): Theme {
  if (typeof value !== 'object' || value === null) throw Error(tr("Invalid theme."))
  const t = value as Theme
  if (typeof t.name !== 'string' || !t.name.trim() || t.name.length > 40 || /[\u0000-\u001f]/.test(t.name) ||
      !presets.some(p => p.id === t.base) || typeof t.font !== 'string' || !Object.hasOwn(fonts, t.font) ||
      !integer(t.size, 12, 24) || !integer(t.width, 600, 1200) || !integer(t.radius, 0, 36) || !integer(t.bubbleRadius, 0, 36) ||
      (Object.keys(colors) as Color[]).some(k => typeof t[k] !== 'string' || !hex.test(t[k]))) {
    throw Error(tr("Check the theme name, colors and settings."))
  }
  const { base, font, size, width, radius, bubbleRadius, accent, surface, side, editor, bubble } = t
  const look = t.look === undefined ? {} : parseAppearance(t.look)
  return { ...(Object.keys(look).length && { look }), name: t.name.trim(), base, font, size, width, radius, bubbleRadius, accent, surface, side, editor, bubble }
}

export function importTheme(text: string): Theme {
  if (text.length > 16384) throw Error(tr("Theme file is too large."))
  const data = JSON.parse(text)
  if (data?.version !== 1 && data?.version !== 2) throw Error(tr("Unsupported theme version."))
  return parseTheme(data.theme)
}

export function exportTheme(theme: Theme) {
  const clean = parseTheme(theme)
  return JSON.stringify({ version: clean.look || !['standard', 'codex', 'claude'].includes(clean.base) ? 2 : 1, theme: clean }, null, 2)
}

export function resolveTheme(library: Library, id = library.active) {
  const preset = presets.find(t => t.id === id)
  if (!preset) return library.custom.find(t => t.id === id) ?? presets[0]!
  if (!accentPresets.includes(preset)) return preset
  const accent = library.accents?.[preset.id] ?? preset.accent
  const background = library.backgrounds?.[preset.id]
  const tint = background?.linked === false ? background.color : accent
  // Always start from the original palette so repeated edits never compound.
  const distance = Math.max(...[1, 3, 5].map(i =>
    Math.abs(parseInt(tint.slice(i, i + 2), 16) - parseInt(preset.accent.slice(i, i + 2), 16))))
  const tone = (color: string) => mix(color, tint, Math.min(.12, distance / 1000))
  const surface = tone(preset.surface), bubble = tone(preset.bubble)
  const look = { ...preset.look }
  if (look.wallpaper) {
    look.tint = background?.color ?? accent
    look.matchAccent = background?.linked ?? true
  }
  if (look.heading === preset.accent) look.heading = readable(accent, surface)
  if (look.prompt === preset.accent) look.prompt = readable(accent, bubble)
  if (look.rule) look.rule = tone(look.rule)
  if (look.codeBg) look.codeBg = tone(look.codeBg)
  return { ...preset, accent, surface, side: tone(preset.side), editor: tone(preset.editor), bubble, look }
}

export function loadThemes(): Library {
  const library: Library = { active: 'standard', custom: [] }
  try {
    const legacy = localStorage.getItem('theme')
    if (presets.some(t => t.id === legacy)) library.active = legacy!
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(data?.custom)) {
      for (const preset of accentPresets) {
        const bg = data.backgrounds?.[preset.id]
        if (typeof bg?.color === 'string' && hex.test(bg.color) && typeof bg.linked === 'boolean') {
          library.backgrounds ??= {}
          library.backgrounds[preset.id] = { color: bg.color, linked: bg.linked }
        }
        const accent = data.accents?.[preset.base]
        if (typeof accent === 'string' && hex.test(accent)) {
          library.accents ??= {}
          library.accents[preset.base] = accent
        }
      }
      for (const family of families) {
        const id = data.variants?.[family.id]
        if (family.options.some(t => t.id === id)) {
          library.variants ??= {}
          library.variants[family.id] = id
        }
      }
      for (const item of data.custom) {
        try {
          if (typeof item?.id !== 'string' || !/^custom-[a-f0-9-]{36}$/.test(item.id) ||
              library.custom.some(t => t.id === item.id)) continue
          const media = typeof item.media === 'string' && /^[a-f0-9-]{36}$/.test(item.media) ? item.media : undefined
          library.custom.push({ ...parseTheme(item), id: item.id, ...(media && { media }) })
        } catch { /* A damaged entry must not hide valid themes. */ }
      }
      library.active = resolveTheme(library, data.active).id
    }
  } catch { /* Use the last built-in theme when storage is unavailable. */ }
  const current = familyOf(library.active)
  if (current) library.variants = { ...library.variants, [current.id]: library.active as Base }
  return library
}

export function uniqueName(library: Library, name: string) {
  const names = new Set([...presets, ...library.custom].map(t => t.name.toLowerCase()))
  let candidate = name
  for (let n = 2; names.has(candidate.toLowerCase()); n++) {
    const suffix = ' ' + n
    candidate = name.slice(0, 40 - suffix.length) + suffix
  }
  return candidate
}

function luminance(color: string) {
  const channel = (offset: number) => {
    const c = parseInt(color.slice(offset, offset + 2), 16) / 255
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
  }
  return .2126 * channel(1) + .7152 * channel(3) + .0722 * channel(5)
}
export const foreground = (bg: string) => luminance(bg) > .179 ? '#000000' : '#ffffff'

export function mix(a: string, b: string, weight: number) {
  return '#' + [1, 3, 5].map(i => {
    const start = parseInt(a.slice(i, i + 2), 16)
    const end = parseInt(b.slice(i, i + 2), 16)
    return Math.round(start * (1 - weight) + end * weight).toString(16).padStart(2, '0')
  }).join('')
}

// Preserve the chosen accent for fills. Adjust text and focus indicators independently.
export function readable(color: string, background: string) {
  const bg = luminance(background)
  const ink = foreground(background)
  for (let i = 0; i <= 20; i++) {
    const candidate = mix(color, ink, i / 20)
    const value = luminance(candidate)
    if ((Math.max(value, bg) + .05) / (Math.min(value, bg) + .05) >= 4.5) return candidate
  }
  return ink
}

function palette(bg: string, accent: string, prefix = '') {
  const ink = foreground(bg)
  const tone = (n: number) => mix(bg, ink, n)
  return {
    [prefix + 'ink']: readable(tone(.94), bg),
    [prefix + 'dim']: readable(tone(.79), bg),
    [prefix + 'quiet']: readable(tone(.64), bg),
    [prefix + 'mint']: readable(accent, bg),
    [prefix + 'hover']: tone(.075),
    [prefix + 'chosen']: tone(.13),
    [prefix + 'edge']: tone(.16),
  }
}

export function variables(t: Theme): Record<string, string> {
  const ui = palette(t.surface, t.accent)
  const a = { ...defaults, ...t.look }
  const light = foreground(t.surface) === '#000000'
  return {
    ...ui, ...palette(t.side, t.accent, 'nav-'), ...palette(t.editor, t.accent, 'field-'),
    surface: t.surface, side: t.side, bubble: t.bubble, 'bubble-ink': t.look?.prompt ?? foreground(t.bubble),
    'field-bg': t.editor, 'field-scheme': foreground(t.editor) === '#000000' ? 'light' : 'dark',
    panel: mix(t.surface, foreground(t.surface), .04), editor: ui.hover!, muted: ui.quiet!,
    accent: t.accent, 'on-accent': foreground(t.accent), link: a.links ?? ui.mint!,
    'reply-ink': a.reply ?? ui.ink!, 'heading-ink': a.heading ?? a.reply ?? ui.ink!,
    'code-ink': a.code ?? foreground(a.codeBg ?? t.side), 'code-bg': a.codeBg ?? t.side,
    rule: a.rule ?? ui.edge!, highlight: a.highlight ?? t.accent, 'on-highlight': foreground(a.highlight ?? t.accent),
    'ui-font': fonts[a.uiFont].family, 'line-height': String(a.leading / 100), tracking: a.tracking / 100 + 'em',
    weight: String(a.weight), 'code-size': a.codeSize + 'px', spacing: a.spacing + 'px',
    'panel-radius': a.edge + 'px', 'tile-gap': a.gap + 'px', 'glass-blur': a.blur + 'px',
    'sidebar-opacity': a.sidebarOpacity + '%', 'field-opacity': a.fieldOpacity + '%', 'bubble-opacity': a.bubbleOpacity + '%',
    'effect-time': a.duration + 'ms',
    warning: readable(light ? '#974500' : '#ffca8d', t.surface),
    'answer-font': fonts[t.font].family, 'chat-size': t.size + 'px', measure: t.width + 'px',
    'editor-radius': t.radius + 'px', 'message-radius': t.bubbleRadius + 'px', scheme: light ? 'light' : 'dark',
  }
}

function useLocalFlag(key: string) {
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(key) === 'true' } catch { return false }
  })
  return [enabled, (value: boolean) => {
    setEnabled(value)
    try { localStorage.setItem(key, String(value)) } catch { /* Keep it for this session. */ }
  }] as const
}

export function useThemes() {
  const [library, setLibrary] = useState(loadThemes)
  const [preview, setPreview] = useState<SavedTheme | null>(null)
  const active = useMemo(() => resolveTheme(library), [library, locale])
  const [eco, economy] = useLocalFlag('pult-eco')
  const [winter, setWinter] = useLocalFlag('pult-winter')
  const [reduced, setReduced] = useState(() => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(!!query?.matches)
    query?.addEventListener?.('change', update)
    return () => query?.removeEventListener?.('change', update)
  }, [])
  const theme = preview ?? active
  const motion = !eco && !reduced
  const glass = !eco && theme.look?.shader === 'glass'
  const effect = motion ? theme.look?.effect ?? 'classic' : 'none'
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.effect = effect
    root.toggleAttribute('data-glass', glass)
    root.toggleAttribute('data-wallpaper', !!theme.media || !!theme.file || !!theme.look?.wallpaper && theme.look.wallpaper !== 'none')
    root.dataset.frame = theme.look?.frame ?? 'plain'
    return () => {
      for (const key of ['effect', 'glass', 'wallpaper', 'frame']) delete root.dataset[key]
    }
  }, [theme, effect, glass])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme.base
    if (!preview && active.id === active.base && !active.look) return
    const style = variables(theme)
    root.dataset.custom = 'true'
    for (const [name, value] of Object.entries(style)) root.style.setProperty('--' + name, value)
    return () => {
      delete root.dataset.custom
      for (const name of Object.keys(style)) root.style.removeProperty('--' + name)
    }
  }, [active, theme, preview])

  function commit(next: Library) {
    try { localStorage.setItem(key, JSON.stringify(next)) }
    catch { throw Error(tr("Could not save theme. Check available disk space.")) }
    try { localStorage.setItem('theme', resolveTheme(next).base) } catch { /* Older clients only. */ }
    for (const old of library.custom) {
      if (old.media && !next.custom.some(t => t.media === old.media)) discardMedia(old.media)
    }
    setLibrary(next)
    setPreview(null)
  }
  return { library, active, theme, commit, setPreview, eco, economy, winter, setWinter, motion, effect, glass }
}

export type Themes = ReturnType<typeof useThemes>
