import { afterEach, describe, expect, it, vi } from 'vitest'
import { File as LocalFile } from 'node:buffer'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Customization } from './Customization'
import { Answer } from './Message'
import { Letters } from './Lettering'
import { defaultTheme, exportTheme, families, importTheme, loadThemes, parseTheme, presets, useThemes, variables } from '../state/themes'
import { tr } from '../i18n'
import { Wallpaper } from './Wallpaper'
import * as media from '../state/themeMedia'
import { inspectMedia } from '../state/themeMedia'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

function Panel() {
  const themes = useThemes()
  const [editing, edit] = useState(false)
  const [pending, setPending] = useState(false)
  return <>
    <Wallpaper theme={themes.theme} motion={themes.motion} />
    <Customization {...{ themes, editing, edit, pending, setPending }} />
  </>
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value

describe('theme editor', () => {
  it('follows OS changes and wake, persists the preference and restores the last manual choice',()=>{
    const scheme=Object.assign(new EventTarget(),{matches:true})
    vi.stubGlobal('matchMedia',(query:string)=>query.includes('color-scheme') ? scheme : {matches:false})
    const surface=()=>document.documentElement.style.getPropertyValue('--surface')
    const setting=()=>screen.getByLabelText<HTMLInputElement>('Codex · Как в системе')
    const first=render(<Panel/>)
    expect(setting().checked).toBe(true)
    expect(surface()).toBe('#000000')
    scheme.matches=false
    act(()=>{ scheme.dispatchEvent(new Event('change')) })
    expect(surface()).toBe('#ffffff')
    first.unmount()
    localStorage.setItem('theme','claude')
    const second=render(<Panel/>)
    expect(setting().checked).toBe(false)
    fireEvent.click(setting())
    expect(surface()).toBe('#ffffff')
    expect(loadThemes()).toMatchObject({active:'claude',followSystem:true})
    second.unmount()
    render(<Panel/>)
    scheme.matches=true
    fireEvent.focus(window)
    expect(surface()).toBe('#000000')
    fireEvent.click(setting())
    expect(document.documentElement.dataset.theme).toBe('claude')
    fireEvent.click(setting())
    click('Чёрная')
    expect(setting().checked).toBe(false)
    scheme.matches=false
    act(()=>{ scheme.dispatchEvent(new Event('change')) })
    expect(surface()).toBe('#000000')
  })
  it('resets one field to the selected variant, including invalid hex and explicit text colors', { timeout: 15_000 }, () => {
    render(<Panel />)
    click('Создать тему')
    change('Основа', 'text-violet')
    change('Акцент', 'bad')
    change('Фон чата', '#111aaa')
    expect(screen.getByRole('alert')).toBeDefined()
    click('Сбросить • Акцент')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(value('Акцент')).toBe('#c19bff')
    expect(value('Фон чата')).toBe('#111aaa')
    click('Авто • Заголовки')
    expect(value('Заголовки')).not.toBe('#ffacdf')
    click('Сбросить • Заголовки')
    expect(value('Заголовки')).toBe('#ffacdf')
    click('Текст и размеры')
    change('Шрифт чата', 'serif')
    change('Размер текста', '24')
    change('Ширина чата', '955')
    click('Сбросить • Шрифт чата')
    click('Сбросить • Размер текста')
    expect(value('Шрифт чата')).toBe('mono')
    expect(value('Размер текста')).toBe('15')
    expect(value('Ширина чата')).toBe('955')
    click('Сохранить тему')
    expect(loadThemes().custom[0]).toMatchObject({ base: 'text-violet', width: 955, surface: '#111aaa', look: { heading: '#ffacdf' } })
  })

  it('isolates wallpaper, frame, glass, reply effects and colors until save', () => {
    localStorage.setItem('theme', 'omarchy')
    const { container } = render(<Panel />)
    const root = document.documentElement
    const wallpaper = container.querySelector('.wallpaper img')!
    const style = root.style.cssText
    click('Создать тему')
    change('Основа', 'lucid-lagoon')
    const sample = screen.getByRole('img', { name: 'Предпросмотр темы' })
    expect(sample.dataset).toMatchObject({ theme: 'lucid', frame: 'tiled', effect: 'focus' })
    expect(sample.hasAttribute('data-glass')).toBe(true)
    expect(sample.querySelector('img')?.src).not.toBe(wallpaper.getAttribute('src'))
    expect(sample.querySelector('.letter')).not.toBeNull()
    click('Фон')
    change('Тонировка фона', '26')
    change('По горизонтали', '82')
    click('Сбросить • Тонировка фона')
    expect(value('Тонировка фона')).toBe('69')
    expect(sample.querySelector<HTMLElement>('.wallpaper')?.style.objectPosition).toBe('82% 50%')
    click('Панели')
    change('Размытие стекла', '27')
    change('Вид панелей', 'plain')
    click('Сбросить • Размытие стекла')
    expect(sample.style.getPropertyValue('--glass-blur')).toBe('16px')
    expect(sample.dataset.frame).toBe('plain')
    click('Ответы')
    change('Появление текста', 'none')
    expect(sample.querySelector('.letter')).toBeNull()
    expect(root.style.cssText).toBe(style)
    expect(root.dataset).toMatchObject({ theme: 'omarchy', effect: 'type', frame: 'terminal' })
    expect(root.hasAttribute('data-glass')).toBe(false)
    expect(wallpaper.isConnected).toBe(true)
    expect(loadThemes().custom).toHaveLength(0)
    click('Отмена')
    expect(wallpaper.isConnected).toBe(true)
    expect(sample.isConnected).toBe(false)
  })

  it('restores a saved local image without reverting other edits and releases only draft URLs', async () => {
    const saved = { ...presets[0]!, id: 'custom-' + crypto.randomUUID(), name: 'Море', media: crypto.randomUUID(), accent: '#1177aa' }
    localStorage.setItem('pult-themes-v1', JSON.stringify({ custom: [saved], active: saved.id }))
    const old = new LocalFile(['saved'], 'saved.png', { type: 'image/png' })
    const picked = new LocalFile(['new'], 'new.png', { type: 'image/png' })
    vi.spyOn(media, 'readMedia').mockResolvedValue(old as unknown as Blob)
    vi.spyOn(media, 'inspectMedia').mockResolvedValue(undefined)
    const revoke = vi.fn()
    let count = 0
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = (file: Blob) => 'blob:' + (file === picked ? 'new' : 'saved') + ++count
      static revokeObjectURL = revoke
    })
    const { container } = render(<Panel />)
    await waitFor(() => expect(container.querySelector('img')?.src).toBe('blob:saved1'))
    click('Изменить Море')
    change('Акцент', '#fedcba')
    change('Фон чата', '#222222')
    change('К каким значениям сбрасывать параметры', 'opening')
    click('Сбросить • Акцент')
    expect(value('Акцент')).toBe('#1177aa')
    click('Фон')
    const preview = () => container.querySelector<HTMLImageElement>('.theme-sample img')?.src
    await waitFor(() => expect(preview()).toBe('blob:saved2'))
    fireEvent.change(screen.getByLabelText('Файл фона'), { target: { files: [picked] } })
    await waitFor(() => expect(preview()).toBe('blob:new3'))
    expect(revoke).toHaveBeenCalledWith('blob:saved2')
    click('Сбросить • Фон приложения')
    await waitFor(() => expect(preview()).toBe('blob:saved4'))
    expect(revoke).toHaveBeenCalledWith('blob:new3')
    expect(revoke).not.toHaveBeenCalledWith('blob:saved1')
    click('Сохранить')
    expect(loadThemes().custom[0]).toMatchObject({ media: saved.media, accent: saved.accent, surface: '#222222' })
    expect(container.querySelector('img')?.src).toBe('blob:saved1')
  })
})

describe('advanced themes', () => {
  it('stores accents separately from personal themes and resets only the selected preset', () => {
    const first = render(<Panel />)
    const accent = () => document.documentElement.style.getPropertyValue('--accent')
    const field = () => screen.getByLabelText<HTMLInputElement>('Акцентный цвет')
    click('Omarchy')
    expect(field().value).toBe('#ffffff')
    click('Классика')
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
    expect(loadThemes().active).toBe('omarchy-classic')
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

  it.each(families)('shows a single row of four palettes for $id', family => {
    render(<Panel />)
    const parents = within(screen.getByRole('group', { name: 'Встроенные темы' }))
      .getAllByRole('button').filter(button => button.hasAttribute('aria-expanded'))
    expect(parents.map(t => t.textContent)).toEqual([
      'Стандартная', 'Codex', 'Claude Code', 'Omarchy', 'Lucid', 'Text', 'Графит', 'Песок', 'Гавань',
    ])
    if (family.id !== defaultTheme) click(family.parent.name)
    const group = screen.getByRole('group', { name: tr('{0} variants', family.parent.name) })
    expect(within(group).getAllByRole('button')).toHaveLength(family.id==='codex' ? 5 : 4)
    for (const t of family.options) {
      fireEvent.click(within(group).getByRole('button', { name: t.id === family.id ? tr(family.original) : t.name }))
      expect(document.documentElement.dataset.theme).toBe(family.id)
      expect(loadThemes().active).toBe(t.id)
      if (['standard', 'codex', 'claude'].includes(family.id)) {
        expect(screen.queryByLabelText('Акцентный цвет')).toBeNull()
        expect(screen.queryByLabelText('Цвет фона')).toBeNull()
        expect(screen.queryByRole('switch')).toBeNull()
      } else {
        expect(screen.getByLabelText<HTMLInputElement>('Акцентный цвет').value).toBe(t.accent)
      }
      expect(document.documentElement.style.getPropertyValue('--accent')).toBe(t.look ? t.accent : '')
    }
    click(family.parent.name)
    expect(group.isConnected).toBe(false)
  })

  it('restores Graphite as its own theme and keeps its manual background when sync is toggled', () => {
    localStorage.setItem('pult-themes-v1', JSON.stringify({ custom: [], active: 'graphite', variants: { omarchy: 'graphite' } }))
    const first = render(<Panel />)
    const color = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
    const set = (label: string, value: string) => fireEvent.change(color(label), { target: { value } })
    const toggle = () => fireEvent.click(screen.getByRole('switch', { name: 'В тон акценту' }))
    expect(screen.getByRole('button', { name: 'Графит' }).getAttribute('aria-pressed')).toBe('true')
    click('Omarchy')
    expect(loadThemes().active).toBe('omarchy')
    expect(screen.getByRole('button', { name: 'Моно' }).getAttribute('aria-pressed')).toBe('true')
    click('Графит')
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
    click('Графит')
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
