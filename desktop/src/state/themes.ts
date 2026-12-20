import { useLayoutEffect, useState } from 'react'

export const colors = {
  accent: 'Акцент', surface: 'Фон чата', side: 'Боковая панель', editor: 'Поле ввода', bubble: 'Мои сообщения',
}
export const fonts = {
  system: { name: 'Системный', family: 'inherit' },
  serif: { name: 'С засечками', family: 'Georgia, "Times New Roman", serif' },
  mono: { name: 'Моноширинный', family: 'Consolas, Menlo, monospace' },
}
export type Base = 'standard' | 'codex' | 'claude'
export type Color = keyof typeof colors
export type Theme = Record<Color, string> & {
  name: string, base: Base, font: keyof typeof fonts, size: number, width: number, radius: number, bubbleRadius: number,
}
export type SavedTheme = Theme & { id: string }
export type Library = { active: string, custom: SavedTheme[] }

export const presets: SavedTheme[] = [
  { id: 'standard', name: 'Стандартная', base: 'standard', surface: '#18191b', side: '#111214', editor: '#25272a',
    bubble: '#2c3033', accent: '#70dfaf', font: 'system', size: 15, width: 780, radius: 26, bubbleRadius: 21 },
  { id: 'codex', name: 'Codex', base: 'codex', surface: '#181819', side: '#151617', editor: '#343435',
    bubble: '#303031', accent: '#ffffff', font: 'system', size: 14, width: 810, radius: 22, bubbleRadius: 15 },
  { id: 'claude', name: 'Claude Code', base: 'claude', surface: '#262624', side: '#222220', editor: '#30302e',
    bubble: '#191918', accent: '#d97757', font: 'serif', size: 17, width: 758, radius: 18, bubbleRadius: 13 },
]

export const hex = /^#[0-9a-f]{6}$/i
const key = 'pult-themes-v1'
const integer = (n: unknown, min: number, max: number) => Number.isInteger(n) && Number(n) >= min && Number(n) <= max

// Project imported data onto a fixed schema. No CSS, file paths or external resources.
export function parseTheme(value: unknown): Theme {
  if (typeof value !== 'object' || value === null) throw Error('Некорректная тема.')
  const t = value as Theme
  if (typeof t.name !== 'string' || !t.name.trim() || t.name.length > 40 || /[\u0000-\u001f]/.test(t.name) ||
      !presets.some(p => p.id === t.base) || typeof t.font !== 'string' || !Object.hasOwn(fonts, t.font) ||
      !integer(t.size, 12, 24) || !integer(t.width, 600, 1200) || !integer(t.radius, 0, 36) || !integer(t.bubbleRadius, 0, 36) ||
      (Object.keys(colors) as Color[]).some(k => typeof t[k] !== 'string' || !hex.test(t[k]))) {
    throw Error('Проверьте название, цвета и параметры темы.')
  }
  const { base, font, size, width, radius, bubbleRadius, accent, surface, side, editor, bubble } = t
  return { name: t.name.trim(), base, font, size, width, radius, bubbleRadius, accent, surface, side, editor, bubble }
}

export function importTheme(text: string): Theme {
  if (text.length > 16384) throw Error('Файл темы слишком большой.')
  const data = JSON.parse(text)
  if (data?.version !== 1) throw Error('Неподдерживаемая версия темы.')
  return parseTheme(data.theme)
}

export function exportTheme(theme: Theme) {
  return JSON.stringify({ version: 1, theme: parseTheme(theme) }, null, 2)
}

export function resolveTheme(library: Library) {
  return [...presets, ...library.custom].find(t => t.id === library.active) ?? presets[0]!
}

export function loadThemes(): Library {
  const library: Library = { active: 'standard', custom: [] }
  try {
    const legacy = localStorage.getItem('theme')
    if (presets.some(t => t.id === legacy)) library.active = legacy!
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(data?.custom)) {
      for (const item of data.custom) {
        try {
          if (typeof item?.id !== 'string' || !/^custom-[a-f0-9-]{36}$/.test(item.id) ||
              library.custom.some(t => t.id === item.id)) continue
          library.custom.push({ ...parseTheme(item), id: item.id })
        } catch { /* A damaged entry must not hide valid themes. */ }
      }
      library.active = resolveTheme({ ...library, active: data.active }).id
    }
  } catch { /* Use the last built-in theme when storage is unavailable. */ }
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

function mix(a: string, b: string, weight: number) {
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
  const light = foreground(t.surface) === '#000000'
  return {
    ...ui, ...palette(t.side, t.accent, 'nav-'), ...palette(t.editor, t.accent, 'field-'),
    surface: t.surface, side: t.side, bubble: t.bubble, 'bubble-ink': foreground(t.bubble),
    'field-bg': t.editor, 'field-scheme': foreground(t.editor) === '#000000' ? 'light' : 'dark',
    panel: mix(t.surface, foreground(t.surface), .04), editor: ui.hover!, muted: ui.quiet!,
    accent: t.accent, 'on-accent': foreground(t.accent), link: ui.mint!,
    warning: readable(light ? '#974500' : '#ffca8d', t.surface),
    'answer-font': fonts[t.font].family, 'chat-size': t.size + 'px', measure: t.width + 'px',
    'editor-radius': t.radius + 'px', 'message-radius': t.bubbleRadius + 'px', scheme: light ? 'light' : 'dark',
  }
}

export function useThemes() {
  const [library, setLibrary] = useState(loadThemes)
  const [preview, setPreview] = useState<Theme | null>(null)
  const active = resolveTheme(library)
  useLayoutEffect(() => {
    const root = document.documentElement
    const theme = preview ?? active
    root.dataset.theme = theme.base
    if (!preview && active.id === active.base) return
    const style = variables(theme)
    root.dataset.custom = 'true'
    for (const [name, value] of Object.entries(style)) root.style.setProperty('--' + name, value)
    return () => {
      delete root.dataset.custom
      for (const name of Object.keys(style)) root.style.removeProperty('--' + name)
    }
  }, [active, preview])

  function commit(next: Library) {
    try { localStorage.setItem(key, JSON.stringify(next)) }
    catch { throw Error('Не удалось сохранить тему. Проверьте свободное место на устройстве.') }
    try { localStorage.setItem('theme', resolveTheme(next).base) } catch { /* Older clients only. */ }
    setLibrary(next)
    setPreview(null)
  }
  return { library, active, commit, setPreview }
}

export type Themes = ReturnType<typeof useThemes>
