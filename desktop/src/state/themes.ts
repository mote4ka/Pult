import { locale, tr, type MessageKey } from '../i18n'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { defaults, hex, parseAppearance } from './appearance'
import type { Appearance } from './appearance'
import { discardMedia } from './themeMedia'

export const colors = {
  accent: "Accent", surface: "Chat background", side: "Sidebar", editor: "Message field", bubble: "My messages",
} as const
export const fonts = {
  system: { name: "System", family: '"Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif' },
  serif: { name: "Serif", family: 'Georgia, "Times New Roman", serif' },
  mono: { name: "Monospace", family: 'Consolas, Menlo, monospace' },
} as const
type Family = 'standard' | 'codex' | 'claude' | 'omarchy' | 'lucid' | 'text' | 'graphite' | 'sand' | 'harbor'
export type Base = Family | `${Family}-${string}`
export type Color = keyof typeof colors
export type Theme = Record<Color, string> & {
  look?: Partial<Appearance>, name: string, base: Base, font: keyof typeof fonts, size: number, width: number, radius: number, bubbleRadius: number,
}
export type SavedTheme = Theme & { id: string, media?: string, file?: Blob }
type Preset = SavedTheme & { id: Base }
export type Library = {
  followSystem?: boolean,
  active: string, custom: SavedTheme[], accents?: Partial<Record<Base, string>>,
  backgrounds?: Partial<Record<Base, { color: string, linked: boolean }>>,
  variants?: Partial<Record<Family, Base>>,
}

export const mainPresets: (Preset & { id: Family })[] = [
  { id: 'standard', get name() { return tr("Standard") }, base: 'standard', surface: '#18191b', side: '#111214', editor: '#25272a',
    bubble: '#2c3033', accent: '#70dfaf', font: 'system', size: 15, width: 780, radius: 26, bubbleRadius: 21 },
  { id: 'codex', name: 'Codex', base: 'codex', surface: '#181819', side: '#161617', editor: '#343435',
    bubble: '#303031', accent: '#ffffff', font: 'system', size: 14, width: 810, radius: 22, bubbleRadius: 15 },
  { id: 'claude', name: 'Claude Code', base: 'claude', surface: '#262624', side: '#222220', editor: '#30302e',
    bubble: '#191918', accent: '#d97757', font: 'serif', size: 17, width: 758, radius: 18, bubbleRadius: 13 },
  { id: 'omarchy', name: 'Omarchy', base: 'omarchy', surface: '#070707', side: '#101010', editor: '#171717',
    bubble: '#252525', accent: '#ffffff', font: 'mono', size: 16, width: 820, radius: 2, bubbleRadius: 2,
    look: { wallpaper: 'dither', uiFont: 'mono', veil: 0, reply: '#e8e8e8', heading: '#ffffff',
      frame: 'terminal', fieldOpacity: 82, sidebarOpacity: 86, edge: 2, effect: 'type', rule: '#393939', codeBg: '#141414' } },
  { id: 'lucid', name: 'Lucid', base: 'lucid', surface: '#101611', side: '#141916', editor: '#212924',
    bubble: '#394635', accent: '#bcf9b9', font: 'system', size: 20, width: 760, radius: 26, bubbleRadius: 18,
    look: { wallpaper: 'grove', veil: 48, shader: 'glass', effect: 'focus', weight: 650, tracking: -2,
      leading: 144, frame: 'tiled', edge: 19, gap: 12, sidebarOpacity: 70, fieldOpacity: 38, bend: 78, blur: 16 } },
  { id: 'text', name: 'Text', base: 'text', surface: '#161820', side: '#101217', editor: '#161820',
    bubble: '#262638', accent: '#ffcb77', font: 'mono', size: 15, width: 860, radius: 0, bubbleRadius: 0,
    look: { uiFont: 'mono', frame: 'terminal', edge: 0, effect: 'glow', rule: '#726c64', links: '#83d2e0',
      prompt: '#ffcb77', reply: '#d8d6cb', heading: '#99cba3', code: '#cba9ff' } },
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

// Palette IDs are part of saved preferences and exported theme files.
type Palette = [key: string, name: MessageKey, accent: string, surface: string, side: string,
  editor: string, bubble: string, look?: Partial<Appearance>]
const material = { frame: 'tiled', edge: 15, gap: 8, spacing: 24 } as const
const palettes: Record<Family, { original: MessageKey, variants: Palette[], fixed?: boolean }> = {
  standard: { original: 'Jade', fixed: true, variants: [
    ['material', 'Material', '#97ceff', '#101820', '#19232f', '#223445', '#233e58', material],
    ['berry', 'Berry', '#ff92bf', '#24151f', '#190f18', '#372231', '#48273b'],
    ['linen', 'Linen', '#167362', '#faf8f3', '#efede6', '#ffffff', '#dcebe6'],
  ] },
  codex: { original: 'Dark', fixed: true, variants: [
    ['black', 'Black', '#f2f2f7', '#000000', '#070707', '#1c1c1e', '#232326', { rule: '#363639', codeBg: '#121214' }],
    ['light', 'Light', '#171717', '#ffffff', '#f7f7f7', '#f2f2f2', '#ebebeb'],
    ['ink', 'Ink', '#8baeff', '#121725', '#0d121d', '#262f47', '#2d3752', { rule: '#354265', codeBg: '#080f1c' }],
    ['pine', 'Pine', '#8adebc', '#101c1b', '#0d1615', '#213532', '#29423e'],
  ] },
  claude: { original: 'Clay', fixed: true, variants: [
    ['cream', 'Cream', '#ae4829', '#fbf8ef', '#f0ebdf', '#fffdf8', '#eee2d0'],
    ['plum', 'Plum', '#efa7cc', '#291e2b', '#211624', '#39283c', '#472c43', { heading: '#ffc8e6', codeBg: '#1b111b' }],
    ['moss', 'Moss', '#c4d58c', '#22251b', '#191d14', '#303628', '#39402a'],
  ] },
  omarchy: { original: 'Mono', variants: [
    ['classic', 'Classic', '#a3cf71', '#0e0e14', '#121219', '#1e2030', '#252839',
      { wallpaper: 'pixels', veil: 10, fieldOpacity: 70, reply: '#c4cce9', rule: '#404932', codeBg: '#161820' }],
    ['light', 'Light', '#245291', '#f4f6fb', '#e9eef8', '#ffffff', '#d2e1f4',
      { reply: '#1c273f', rule: '#a0b2ce', codeBg: '#e5ebf5' }],
    ['material', 'Material', '#ffb277', '#1c1511', '#291e18', '#392a21', '#463224',
      { ...material, edge: 9, reply: '#ffe1cc', rule: '#503c2f', codeBg: '#150e0b', veil: 24 }],
  ] },
  lucid: { original: 'Olive', variants: [
    ['lagoon', 'Lagoon', '#62e3ea', '#091925', '#0b202e', '#183644', '#234454',
      { wallpaper: 'peaks', veil: 69, bend: 56 }],
    ['dusk', 'Dusk', '#ffa3be', '#211421', '#271825', '#382336', '#51304a', { veil: 54, blur: 22 }],
    ['frost', 'Frost', '#416ac1', '#eaf2fe', '#e2eafa', '#f4f8ff', '#cdddf9',
      { wallpaper: 'peaks', veil: 75, fieldOpacity: 68, sidebarOpacity: 82 }],
  ] },
  text: { original: 'Amber', variants: [
    ['mint', 'Mint', '#67f5ad', '#0a1712', '#08120f', '#0d1d18', '#153629',
      { rule: '#395f4e', reply: '#c3e6cf', heading: '#aeffba', links: '#85dfde', code: '#f4da93' }],
    ['violet', 'Violet', '#c19bff', '#181425', '#120f1b', '#211c32', '#32294c',
      { rule: '#5d5077', reply: '#e7dcfa', heading: '#ffacdf', links: '#a5dcff', code: '#ffbf93' }],
    ['ivory', 'Ivory', '#9b4126', '#faf5e8', '#eee8d8', '#fffaf0', '#e9dfcb',
      { rule: '#b5a68d', reply: '#35291c', heading: '#652e16', links: '#295c71', code: '#416244' }],
  ] },
  graphite: { original: 'Steel', variants: [
    ['copper', 'Copper', '#eba36f', '#19120f', '#120e0c', '#30211b', '#39291f', { rule: '#674d40' }],
    ['ruby', 'Ruby', '#ff7188', '#1a0e14', '#120b0f', '#2b171f', '#42212c', { rule: '#653142' }],
    ['quartz', 'Quartz', '#684f96', '#efedf5', '#e6e2ed', '#faf8ff', '#dcd5e9', { rule: '#aaa0bd', veil: 85 }],
  ] },
  sand: { original: 'Dune', variants: [
    ['peach', 'Peach', '#ab4826', '#ffeadb', '#f6dfcf', '#fff5ec', '#f5d1b9',
      { rule: '#b88e76', heading: '#913a18', reply: '#462c1f', codeBg: '#f7ded1' }],
    ['sage', 'Sage', '#386544', '#e8edde', '#dde5d1', '#f4f7ed', '#ccdbc6',
      { rule: '#95a38b', heading: '#365139', reply: '#293924', codeBg: '#dfe8d8' }],
    ['night', 'Night', '#f4c38a', '#201914', '#17130f', '#33261d', '#493526',
      { rule: '#735844', heading: '#ffd9a8', reply: '#f3e5d1', code: '#c3e5cf', codeBg: '#19130f', veil: 76 }],
  ] },
  harbor: { original: 'Bay', variants: [
    ['tide', 'Tide', '#69e1ca', '#0a2427', '#081d20', '#103337', '#154449',
      { rule: '#3e706d', heading: '#9aeade', links: '#83d7ce' }],
    ['coral', 'Coral', '#ff998b', '#291821', '#20131b', '#3b222b', '#502c38',
      { rule: '#794759', heading: '#ffb8a8', links: '#ffb8a8', reply: '#fae5e6' }],
    ['mist', 'Mist', '#345e78', '#e5eff2', '#d8e6eb', '#f5fafc', '#c9dde4',
      { rule: '#8ea8b5', heading: '#19465f', links: '#165678', reply: '#203b48' }],
  ] },
}

export const families = mainPresets.map(parent => {
  const { original, variants, fixed } = palettes[parent.id]
  const options: Preset[] = [parent]
  for (const [key, name, accent, surface, side, editor, bubble, overrides] of variants) {
    const id: Base = `${parent.id}-${key}`
    const look = { ...parent.look, ...overrides }
    if (look.heading === parent.accent) look.heading = accent
    if (look.prompt === parent.accent) look.prompt = accent
    options.push({ ...parent, id, base: id, get name() { return tr(name) }, accent, surface, side, editor, bubble, look })
  }
  return { id: parent.id, parent, original, options, fixed }
})
export const accentPresets = families.flatMap(f => f.fixed ? [] : f.options)
export const presets = [...mainPresets, ...families.flatMap(f => f.options.slice(1))]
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

export const defaultTheme = 'codex'

export function needsThemeChoice() {
  try {
    return !localStorage.getItem(key) && !localStorage.getItem('theme')
  } catch { return false }
}

export function loadThemes(): Library {
  const library: Library = { active: defaultTheme, custom: [] }
  try {
    const legacy = localStorage.getItem('theme')
    if (presets.some(t => t.id === legacy)) library.active = legacy!
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!legacy && !data) library.followSystem = true
    if (Array.isArray(data?.custom)) {
      if (data.followSystem === true) library.followSystem = true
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
  if (current && (current.id !== library.active || library.variants?.[current.id])) {
    library.variants = { ...library.variants, [current.id]: library.active as Base }
  }
  return library
}

export function uniqueName(library: Library, name: string) {
  const names = new Set([...mainPresets, ...library.custom].map(t => t.name.toLowerCase()))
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
    weight: String(a.weight), 'code-size': a.codeSize + 'px', 'message-spacing': a.spacing + 'px',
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

export function themeEffects(theme: Theme, motion: boolean, eco: boolean) {
  return {
    glass: !eco && theme.look?.shader === 'glass',
    effect: motion ? theme.look?.effect ?? 'classic' : 'none' as const,
  }
}

export function useThemes() {
  const [library, setLibrary] = useState(loadThemes)
  const [preview, setPreview] = useState<SavedTheme | null>(null)
  const scheme = useMemo(() => window.matchMedia?.('(prefers-color-scheme: dark)'), [])
  const [dark, setDark] = useState(() => scheme?.matches ?? true)
  useEffect(() => {
    if (!scheme) return
    const update = () => setDark(scheme.matches)
    update()
    scheme.addEventListener?.('change', update)
    window.addEventListener('focus', update)
    return () => {
      scheme.removeEventListener?.('change', update)
      window.removeEventListener('focus', update)
    }
  }, [scheme])
  // Keep the last manual choice, including custom themes, while following the OS.
  const active = useMemo(() => resolveTheme(library, library.followSystem
    ? dark ? 'codex-black' : 'codex-light' : library.active), [library, dark, locale])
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
  const { glass, effect } = themeEffects(theme, motion, eco)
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
    root.dataset.theme = familyOf(theme.base)?.id ?? theme.base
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
