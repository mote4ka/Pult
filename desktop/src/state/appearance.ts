import { tr } from '../i18n'
export const choices = {
  wallpaper: { none: "Solid color", dither: "Pixel border", pixels: "Pixels", weave: "Graphite", grove: "Olive", peaks: "Mountains" },
  fit: { cover: "Cover", contain: "Fit", fill: "Stretch" },
  shader: { off: "No effect", glass: 'Liquid Glass' },
  effect: { classic: "Fade", focus: "Focus", glow: "Letter glow", type: "Typing", none: "No animation" },
  uiFont: { system: "System", mono: "Monospace", serif: "Serif" },
  frame: { plain: "Solid", tiled: "Tiled", terminal: "Terminal" },
} as const

// Min, max, initial value and unit are shared by the editor and file validator.
export const ranges = {
  veil: ["Background tint", 0, 100, 54, '%'],
  positionX: ["Horizontal position", 0, 100, 50, '%'],
  positionY: ["Vertical position", 0, 100, 50, '%'],
  sidebarOpacity: ["Sidebar opacity", 20, 100, 100, '%'],
  fieldOpacity: ["Input opacity", 10, 100, 100, '%'],
  bubbleOpacity: ["Message opacity", 20, 100, 100, '%'],
  blur: ["Glass blur", 0, 28, 12, 'px'],
  bend: ["Refraction", 0, 100, 55, '%'],
  edge: ["Panel corners", 0, 30, 10, 'px'],
  gap: ["Window gap", 0, 24, 10, 'px'],
  spacing: ["Message spacing", 8, 60, 21, 'px'],
  leading: ["Line height", 115, 220, 165, '%'],
  weight: ["Font weight", 300, 800, 400, ''],
  tracking: ["Letter spacing", -4, 12, 0, '%'],
  duration: ["Effect duration", 80, 650, 310, "ms"],
  codeSize: ["Code size", 11, 24, 14, 'px'],
} as const

export const tones = {
  reply: "Reply", prompt: "My text", links: "Links", heading: "Headings",
  code: "Code", codeBg: "Code background", rule: "Borders", highlight: "Selection",
} as const
export type Tone = keyof typeof tones
export type Appearance = { [K in keyof typeof choices]: keyof (typeof choices)[K] } &
  Record<keyof typeof ranges, number> & Partial<Record<Tone | 'tint', string>> & { matchAccent?: boolean }
export const defaults: Appearance = {
  wallpaper: 'none', fit: 'cover', shader: 'off', effect: 'classic', uiFont: 'system', frame: 'plain',
  ...Object.fromEntries(Object.entries(ranges).map(([key, spec]) => [key, spec[3]])) as Record<keyof typeof ranges, number>,
}
export const hex = /^#[0-9a-f]{6}$/i
export function parseAppearance(input: unknown): Partial<Appearance> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error(tr("Invalid appearance settings."))
  const result: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue
    if (Object.hasOwn(choices, k)) {
      if (typeof v !== 'string' || !Object.hasOwn(choices[k as keyof typeof choices], v)) throw Error(tr("Unknown appearance option."))
    } else if (Object.hasOwn(ranges, k)) {
      const [, min, max] = ranges[k as keyof typeof ranges]
      if (!Number.isInteger(v) || v < min || v > max) throw Error(tr("Check dimensions and effects."))
    } else if (k === 'matchAccent') {
      if (typeof v !== 'boolean') throw Error(tr("Invalid appearance settings."))
    } else if (k === 'tint' || Object.hasOwn(tones, k)) {
      if (typeof v !== 'string' || !hex.test(v)) throw Error(tr("Invalid color."))
    } else continue
    result[k] = v
  }
  return result
}
