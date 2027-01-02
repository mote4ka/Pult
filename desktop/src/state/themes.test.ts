import { beforeEach, describe, expect, it } from 'vitest'
import { exportTheme, families, foreground, importTheme, loadThemes, parseTheme, presets, readable, resolveTheme, uniqueName, variables } from './themes'
import paper from '../../themes/paper.json'
import twilight from '../../themes/twilight.json'
import { wallpaperUrl } from './wallpaper'

beforeEach(() => localStorage.clear())

describe('portable themes', () => {
  it('round-trips both sample themes and never exports IDs, file paths or account data', () => {
    for (const sample of [paper, twilight]) {
      const t = importTheme(JSON.stringify(sample))
      const extra = { ...t, id: 'secret', project: 'scratch', token: 'private' }
      expect(JSON.parse(exportTheme(extra))).toEqual(sample)
      expect(variables(t)['message-radius']).toBe(t.bubbleRadius + 'px')
      expect(variables(t).measure).toBe(t.width + 'px')
    }
  })
  it('keeps message spacing separate from the Tailwind spacing scale', () => {
    const style = variables({ ...presets[0]!, look: { spacing: 60 } })
    expect(style['message-spacing']).toBe('60px')
    expect(style).not.toHaveProperty('spacing')
  })
  it('refuses arbitrary CSS, unknown versions and out-of-range values', () => {
    const t = presets[0]!
    for (const invalid of [{ accent: 'url(file)' }, { side: '#abc' }, { font: '__proto__' }, { base: 'custom' },
      { width: '600' }, { size: 11 }, { radius: -1 }, { bubbleRadius: 37 }, { name: ' ' }]) {
      expect(() => parseTheme({ ...t, ...invalid })).toThrow()
    }
    expect(() => importTheme(JSON.stringify({version: 3, theme: t}))).toThrow()
    expect(() => importTheme(' '.repeat(16385))).toThrow()
  })
  it('recovers old preferences, isolates damaged entries and prevents name collisions', () => {
    localStorage.setItem('theme', 'claude')
    localStorage.setItem('pult-themes-v1', '{')
    expect(loadThemes().active).toBe('claude')
    const valid = { ...paper.theme, id: 'custom-12345678-3333-4444-5555-aaaabbbbcccc' }
    localStorage.setItem('pult-themes-v1', JSON.stringify({ active: 'missing', custom: [
      { ...valid, side: 'bad' }, valid, valid, null,
    ] }))
    expect(loadThemes()).toEqual({ active: 'standard', custom: [valid] })
    expect(uniqueName(loadThemes(),'бумага')).toBe('бумага 2')
    expect(uniqueName(loadThemes(),'Codex')).toBe('Codex 2')
  })
  it('ignores malformed and unsupported preset accents without losing valid colors', () => {
    localStorage.setItem('pult-themes-v1', JSON.stringify({ active: 'codex', custom: [], accents: {
      standard: '#fea090', codex: '#fea090', claude: '#fea090', 'codex-light': '#123456', lucid: 'url(file)', text: ['#ffffff'],
      sand: '#abcdef', unknown: '#123456',
    } }))
    const library = loadThemes()
    expect(library.accents).toEqual({ sand: '#abcdef' })
    expect(resolveTheme(library)).toMatchObject({ side: '#161617', accent: '#ffffff' })
    expect(resolveTheme(library, 'sand').accent).toBe('#abcdef')
  })
  it('only accepts known variants in their group and validated background settings', () => {
    localStorage.setItem('pult-themes-v1', JSON.stringify({ custom: [], active: 'codex',
      variants: { omarchy: 'lucid', lucid: 'lucid-frost', text: 'hidden' },
      backgrounds: { claude: { color: '#ffffff', linked: false }, graphite: { color: 'url(file)', linked: false },
        text: { color: '#ffaa55', linked: 'false' }, sand: { color: '#bb8844', linked: false } },
    }))
    const library = loadThemes()
    expect(library.variants).toEqual({ lucid: 'lucid-frost' })
    expect(library.backgrounds).toEqual({ sand: { color: '#bb8844', linked: false } })
    for (const look of [{ tint: 'red' }, { matchAccent: 1 }]) expect(() => parseTheme({ ...presets[3], look })).toThrow()
  })
  it('gives each family its own light and dark palettes with distinct IDs and colors', () => {
    expect(new Set(presets.map(t => t.id)).size).toBe(37)
    for (const { options } of families) {
      expect(new Set(options.map(t => foreground(t.surface))).size).toBe(2)
      expect(new Set(options.map(t => t.accent)).size).toBe(options.length)
    }
  })
  it('defaults to the monochrome pixel border and preserves the original green Omarchy wallpaper', () => {
    const mono = resolveTheme({ active: 'omarchy', custom: [] })
    const classic = resolveTheme({ active: 'omarchy-classic', custom: [] })
    expect(mono).toMatchObject({ surface: '#070707', accent: '#ffffff', look: { wallpaper: 'dither' } })
    expect(decodeURIComponent(wallpaperUrl(mono))).toContain('fill="#2f2f2f"')
    expect(classic).toMatchObject({ surface: '#0e0e14', accent: '#a3cf71', look: { wallpaper: 'pixels', veil: 10 } })
    expect(decodeURIComponent(wallpaperUrl(classic))).toContain('fill="#a3cf71"')
  })
  it('renders the same tint in the workspace and exported copies, independently of accent when unlinked', () => {
    for (const active of ['omarchy', 'omarchy-classic', 'graphite', 'lucid', 'harbor'] as const) {
      const base = { active, custom: [] }
      const linked = resolveTheme({ ...base, accents: { [active]: '#ee55ff' } })
      const manual = { ...base, backgrounds: { [active]: { color: '#ee55ff', linked: false } } }
      const image = wallpaperUrl(linked)
      expect(image).not.toBe(wallpaperUrl(resolveTheme(base)))
      expect(wallpaperUrl(resolveTheme(manual))).toBe(image)
      expect(wallpaperUrl(importTheme(exportTheme(linked)))).toBe(image)
      if (active === 'omarchy-classic') expect(decodeURIComponent(image)).toContain('fill="#ee55ff"')
    }
  })
  it('keeps foreground and accent text visible on opposite or identical backgrounds', () => {
    expect(foreground('#ffffff')).toBe('#000000')
    expect(foreground('#151515')).toBe('#ffffff')
    expect(readable('#ffffff','#ffffff')).not.toBe('#ffffff')
    expect(readable('#000000','#000000')).not.toBe('#000000')
    expect(readable('#70dfaf','#111214')).toBe('#70dfaf')
  })
})
