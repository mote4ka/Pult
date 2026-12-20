export const choices = {
  wallpaper: { none: 'Однотонный', pixels: 'Пиксели', weave: 'Графит', grove: 'Олива', peaks: 'Горы' },
  fit: { cover: 'Заполнить', contain: 'Вместить', fill: 'Растянуть' },
  shader: { off: 'Без эффекта', glass: 'Liquid Glass' },
  effect: { classic: 'Плавно', focus: 'В фокусе', glow: 'Подсветка букв', type: 'Печать', none: 'Без анимации' },
  uiFont: { system: 'Системный', mono: 'Моноширинный', serif: 'С засечками' },
  frame: { plain: 'Сплошной', tiled: 'Оконный', terminal: 'Терминал' },
} as const

// Min, max, initial value and unit are shared by the editor and file validator.
export const ranges = {
  veil: ['Тонировка фона', 0, 100, 54, '%'],
  positionX: ['По горизонтали', 0, 100, 50, '%'],
  positionY: ['По вертикали', 0, 100, 50, '%'],
  sidebarOpacity: ['Плотность панели', 20, 100, 100, '%'],
  fieldOpacity: ['Плотность поля ввода', 10, 100, 100, '%'],
  bubbleOpacity: ['Плотность сообщений', 20, 100, 100, '%'],
  blur: ['Размытие стекла', 0, 28, 12, 'px'],
  bend: ['Преломление', 0, 100, 55, '%'],
  edge: ['Скругление панелей', 0, 30, 10, 'px'],
  gap: ['Зазор между окнами', 0, 24, 10, 'px'],
  spacing: ['Между сообщениями', 8, 60, 21, 'px'],
  leading: ['Высота строки', 115, 220, 165, '%'],
  weight: ['Толщина букв', 300, 800, 400, ''],
  tracking: ['Межбуквенный интервал', -4, 12, 0, '%'],
  duration: ['Длительность эффекта', 80, 650, 310, 'мс'],
  codeSize: ['Размер кода', 11, 24, 14, 'px'],
} as const

export const tones = {
  reply: 'Ответ', prompt: 'Мой текст', links: 'Ссылки', heading: 'Заголовки',
  code: 'Код', codeBg: 'Фон кода', rule: 'Границы', highlight: 'Выделение',
}
export type Tone = keyof typeof tones
export type Appearance = { [K in keyof typeof choices]: keyof (typeof choices)[K] } &
  Record<keyof typeof ranges, number> & Partial<Record<Tone, string>>
export const defaults: Appearance = {
  wallpaper: 'none', fit: 'cover', shader: 'off', effect: 'classic', uiFont: 'system', frame: 'plain',
  ...Object.fromEntries(Object.entries(ranges).map(([key, spec]) => [key, spec[3]])) as Record<keyof typeof ranges, number>,
}
export const hex = /^#[0-9a-f]{6}$/i
export function parseAppearance(input: unknown): Partial<Appearance> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Некорректное оформление.')
  const result: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue
    if (Object.hasOwn(choices, k)) {
      if (typeof v !== 'string' || !Object.hasOwn(choices[k as keyof typeof choices], v)) throw Error('Неизвестный вариант оформления.')
    } else if (Object.hasOwn(ranges, k)) {
      const [, min, max] = ranges[k as keyof typeof ranges]
      if (!Number.isInteger(v) || v < min || v > max) throw Error('Проверьте размеры и эффекты.')
    } else if (Object.hasOwn(tones, k)) {
      if (typeof v !== 'string' || !hex.test(v)) throw Error('Некорректный цвет.')
    } else continue
    result[k] = v
  }
  return result
}

export function wallpaperUrl(name: Appearance['wallpaper']) {
  return name === 'none' ? '' : '/wallpapers/' + name + '.svg'
}
