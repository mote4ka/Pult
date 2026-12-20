import grove from '../wallpapers/grove.svg?raw'
import peaks from '../wallpapers/peaks.svg?raw'
import pixels from '../wallpapers/pixels.svg?raw'
import weave from '../wallpapers/weave.svg?raw'
import { mix, type Theme } from './themes'

const patterns = { grove, peaks, pixels, weave }

// Use the same artwork for thumbnails, the workspace and the glass shader's source image.
export function wallpaperUrl({ look, surface, accent }: Theme) {
  const { wallpaper } = look ?? {}
  const tint = look?.matchAccent ? accent : look?.tint
  if (!wallpaper || wallpaper === 'none') return ''
  let svg = patterns[wallpaper]
  if (tint) {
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
