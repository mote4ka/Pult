import grove from '../wallpapers/grove.svg?raw'
import peaks from '../wallpapers/peaks.svg?raw'
import pixels from '../wallpapers/pixels.svg?raw'
import weave from '../wallpapers/weave.svg?raw'
import { mix, type Theme } from './themes'

// A stable, progressively sparser edge pattern keeps the reading area clear.
function pixelBorder() {
  let seed = 41
  let path = ''
  for (let y = 0; y < 62; y++) {
    for (let x = 0; x < 100; x++) {
      seed = (seed * 16807) % 2147483647
      const side = Math.min(x, 99 - x) / 18
      const bottom = (61 - y) / 10
      const corner = Math.min(y, 61 - y) / 16
      const density = .21 * Math.exp(-3 * side) + .34 * Math.exp(-4 * bottom) + .55 * Math.exp(-2 * (side + corner))
      if (seed / 2147483647 < density) path += `M${x * 16 + 4} ${y * 16 + 8}h8v8h-8z`
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" shape-rendering="crispEdges">
    <path fill="SURFACE" d="M0 0h1600v1000H0z"/><path fill="PIXEL" d="${path}"/></svg>`
}

const patterns = { grove, peaks, pixels, weave, dither: pixelBorder() }

// Use the same artwork for thumbnails, the workspace and the glass shader's source image.
export function wallpaperUrl({ look, surface, accent }: Theme) {
  const { wallpaper } = look ?? {}
  const tint = look?.matchAccent ? accent : look?.tint
  if (!wallpaper || wallpaper === 'none') return ''
  let svg = patterns[wallpaper]
  if (wallpaper === 'dither') {
    svg = svg.replace('SURFACE', surface).replace('PIXEL', mix(surface, tint ?? accent, .16))
  } else if (tint) {
    svg = svg.replace(/#[0-9a-f]{6}/gi, color => {
      if (wallpaper === 'pixels') {
        if (color === '#0e0e14') return surface
        return color === '#a2d36e' ? tint : mix(surface, tint, .58)
      }
      // Retain shadows and highlights even with a black or white tint.
      const rgb = parseInt(color.slice(1), 16)
      const level = (.3 * (rgb >> 16) + .59 * ((rgb >> 8) & 255) + .11 * (rgb & 255)) / 255
      const gray = mix('#000000', '#ffffff', level)
      return mix(gray, tint, Math.min(level, 1 - level) * 1.24)
    })
  }
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}
