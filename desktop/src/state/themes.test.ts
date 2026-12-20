import { beforeEach, describe, expect, it } from 'vitest'
import { exportTheme, foreground, importTheme, loadThemes, parseTheme, presets, readable, resolveTheme, uniqueName, variables } from './themes'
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
      standard: '#fea090', codex: '#fea090', claude: '#fea090', lucid: 'url(file)', text: ['#ffffff'],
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
  it('renders the same tint in the workspace and exported copies, independently of accent when unlinked', () => {
    for (const active of ['omarchy', 'graphite', 'lucid', 'harbor'] as const) {
      const base = { active, custom: [] }
      const white = resolveTheme({ ...base, accents: { [active]: '#ffffff' } })
      const manual = { ...base, backgrounds: { [active]: { color: '#ffffff', linked: false } } }
      const image = wallpaperUrl(white)
      expect(image).not.toBe(wallpaperUrl(resolveTheme(base)))
      expect(wallpaperUrl(resolveTheme(manual))).toBe(image)
      expect(wallpaperUrl(importTheme(exportTheme(white)))).toBe(image)
      if (active === 'omarchy') expect(decodeURIComponent(image)).toContain('fill="#ffffff"')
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
