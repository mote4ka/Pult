import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { Answer } from './Message'
import { Letters } from './Lettering'
import { exportTheme, importTheme, loadThemes, parseTheme, presets, variables } from '../state/themes'
import { inspectMedia } from '../state/themeMedia'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('advanced themes', () => {
  it('round-trips each preset without paths, blobs, local IDs or executable styles', () => {
    for (const t of presets) {
      const file = exportTheme({ ...t, look: { ...t.look, shader: 'glass', duration: 435 } })
      const data = JSON.parse(file)
      expect(data.version).toBe(2)
      const imported = importTheme(JSON.stringify({ version: 2, theme: {
        ...data.theme, media: 'untrusted', file: 'private', id: 'my-id',
        look: { ...data.theme.look, url: 'https://example.org', css: 'background:red' },
      } }))
      expect(exportTheme(imported)).toBe(file)
      expect(variables(imported)['effect-time']).toBe('435ms')
    }
  })
  it('keeps a local reference after restart and never exports it', () => {
    const media = '51000000-2222-4444-8111-333333333333'
    const t = { ...presets[4]!, id: 'custom-' + media, media }
    localStorage.setItem('pult-themes-v1', JSON.stringify({ custom: [t], active: t.id }))
    const saved = loadThemes().custom[0]!
    expect(saved.media).toEqual(media)
    expect(exportTheme(saved)).not.toContain(media)
    expect(importTheme(exportTheme(saved))).toEqual(parseTheme(t))
  })
  it('rejects invalid shaders, colors, wallpaper URLs, fonts and extreme settings', () => {
    for (const look of [{ shader: 'javascript:' }, { blur: 29 }, { veil: -1 }, { fit: '__proto__' },
      { wallpaper: 'https://example.org/' }, { uiFont: 'url(x)' }, { weight: '700' }, { codeBg: 'red' },
      { duration: 0 }, { gap: 25 }, { effect: 'constructor' }, { reply: null }]) {
      expect(() => importTheme(JSON.stringify({ version: 2, theme: { ...presets[0], look } }))).toThrow()
    }
  })
  it('rejects oversized or mismatched files before opening the decoder', async () => {
    await expect(inspectMedia({ size: 64 * 1024 * 1024 + 1 } as Blob)).rejects.toThrow('64 МиБ')
    await expect(inspectMedia(new Blob(['<svg/>'], { type: 'image/svg+xml' }))).rejects.toThrow()
    const invalid = { type: 'image/png', size: 6, slice: () => ({ arrayBuffer: async () => new TextEncoder().encode('<svg/>').buffer }) }
    await expect(inspectMedia(invalid as Blob)).rejects.toThrow('Не удалось прочитать фон')
  })
})

describe('response effects', () => {
  it('keeps emoji and accents intact, even on a long streamed answer', () => {
    const text = 'текст '.repeat(3000) + 'и\u0306 👩‍💻'
    const { container } = render(<Letters text={text} />)
    const letters = Array.from(container.querySelectorAll('.letter')).map(el => el.textContent)
    expect(letters.length).toBeLessThanOrEqual(48)
    expect(letters).toContain('и\u0306')
    expect(letters).toContain('👩‍💻')
    expect(container.textContent).toBe(text)
  })
  it('preserves Markdown and code and removes letter nodes after streaming', () => {
    const text = '**Пример**\n\n`x + y`\n\nТекст в конце'
    const { container, rerender } = render(<Answer animate text={text} />)
    expect(container.querySelector('code')?.textContent).toBe('x + y')
    expect(container.querySelector('code .letter')).toBeNull()
    expect(container.querySelector('.letter')).not.toBeNull()
    const content = container.textContent
    rerender(<Answer text={text} />)
    expect(container.textContent).toBe(content)
    expect(container.querySelector('.letter')).toBeNull()
    expect(container.querySelector('strong')?.textContent).toBe('Пример')
  })
})
