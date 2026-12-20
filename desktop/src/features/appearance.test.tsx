import { afterEach, describe, expect, it } from 'vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Customization } from './Customization'
import { Answer } from './Message'
import { Letters } from './Lettering'
import { exportTheme, families, importTheme, loadThemes, parseTheme, presets, useThemes, variables } from '../state/themes'
import { tr } from '../i18n'
import { inspectMedia } from '../state/themeMedia'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function Panel() {
  const themes = useThemes()
  const [editing, edit] = useState(false)
  const [pending, setPending] = useState(false)
  return <Customization {...{ themes, editing, edit, pending, setPending }} />
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('advanced themes', () => {
  it('stores accents separately from personal themes and resets only the selected preset', () => {
    const first = render(<Panel />)
    const accent = () => document.documentElement.style.getPropertyValue('--accent')
    const field = () => screen.getByLabelText<HTMLInputElement>('Акцентный цвет')
    for (const t of presets.slice(0, 3)) {
      click(t.name)
      expect(screen.queryByLabelText('Акцентный цвет')).toBeNull()
      expect(screen.queryByLabelText('Цвет фона')).toBeNull()
      expect(screen.queryByRole('switch')).toBeNull()
      expect(accent()).toBe('')
    }
    expect(screen.queryByText('Графит')).toBeNull()
    for (const family of families) {
      click(family.options[0]!.name)
      for (const t of family.options) {
        click(t.id === family.id ? tr(family.original) : t.name)
        expect(field().value).toBe(t.accent)
        expect(accent()).toBe(t.accent)
      }
    }
    click('Omarchy')
    expect(loadThemes().active).toBe('harbor')
    click('Пиксели')
    fireEvent.change(field(), { target: { value: 'bad' } })
    expect(field().getAttribute('aria-invalid')).toBe('true')
    fireEvent.blur(field())
    expect(field().value).toBe('#a3cf71')
    fireEvent.change(field(), { target: { value: 'B5A3FF' } })
    expect(accent()).toBe('#b5a3ff')
    click('Песок')
    fireEvent.change(screen.getByLabelText('Выбрать цвет • Акцентный цвет'), { target: { value: '#752246' } })
    expect(accent()).toBe('#752246')
    expect(loadThemes().custom).toHaveLength(0)
    click('Создать тему')
    expect(screen.getByLabelText<HTMLInputElement>('Акцент').value).toBe('#752246')
    click('Сохранить тему')
    click('Omarchy')
    click('Пиксели')
    first.unmount()

    render(<Panel />)
    expect(accent()).toBe('#b5a3ff')
    click('Сбросить акцент')
    expect(accent()).toBe('#a3cf71')
    expect(loadThemes().accents).toEqual({ sand: '#752246' })
    click('Песок')
    expect(accent()).toBe('#752246')
    click('Сбросить акцент')
    expect(loadThemes().custom[0]?.accent).toBe('#752246')
  })

  it('restores a legacy variant and keeps its manual background when sync is toggled', () => {
    localStorage.setItem('pult-themes-v1', JSON.stringify({ custom: [], active: 'graphite' }))
    const first = render(<Panel />)
    const color = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
    const set = (label: string, value: string) => fireEvent.change(color(label), { target: { value } })
    const toggle = () => fireEvent.click(screen.getByRole('switch', { name: 'В тон акценту' }))
    expect(screen.getByRole('button', { name: 'Графит' }).getAttribute('aria-pressed')).toBe('true')
    click('Omarchy')
    expect(screen.queryByText('Графит')).toBeNull()
    click('Omarchy')
    set('Акцентный цвет', '#ffffff')
    expect(color('Цвет фона').matches(':disabled')).toBe(true)
    expect(color('Цвет фона').value).toBe('#ffffff')
    toggle()
    set('Цвет фона', '#321cab')
    const surface = () => document.documentElement.style.getPropertyValue('--surface')
    const manual = surface()
    set('Акцентный цвет', '#ff4455')
    expect(surface()).toBe(manual)
    toggle()
    expect(surface()).not.toBe(manual)
    click('Lucid')
    first.unmount()
    render(<Panel />)
    click('Omarchy')
    expect(color('Цвет фона').value).toBe('#ff4455')
    toggle()
    expect(color('Цвет фона').value).toBe('#321cab')
    expect(surface()).toBe(manual)
    click('Сбросить цвет фона')
    expect(color('Цвет фона').value).toBe('#9ebee9')
    expect(color('Акцентный цвет').value).toBe('#ff4455')
  })

  it('keeps existing custom themes editable when a new variant has the same name', () => {
    const saved = { ...presets[0], name: 'Закат', id: 'custom-51000000-2222-4444-8111-333333333333' }
    localStorage.setItem('pult-themes-v1', JSON.stringify({ custom: [saved], active: saved.id }))
    render(<Panel />)
    click('Изменить Закат')
    fireEvent.change(screen.getByLabelText('Акцент'), { target: { value: '#123456' } })
    click('Сохранить')
    expect(loadThemes().custom[0]).toMatchObject({ name: 'Закат', accent: '#123456' })
  })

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
