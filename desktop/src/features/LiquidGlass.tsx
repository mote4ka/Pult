import { memo, useEffect, useLayoutEffect, useRef } from 'react'
import { defaults } from '../state/appearance'
import { familyOf, type SavedTheme } from '../state/themes'
import fragment from './glass.frag?raw'

// Sample only the part behind the composer. Moving backgrounds stay on the
// native compositor: refracting every frame would require repeated GPU uploads.
function crop(canvas: HTMLCanvasElement, img: HTMLImageElement | null) {
  const tile = document.createElement('canvas')
  tile.width = canvas.width
  tile.height = canvas.height
  if (!img?.naturalWidth || img.dataset.moving) return tile
  const area = img.getBoundingClientRect()
  const box = canvas.getBoundingClientRect()
  const style = getComputedStyle(img)
  const [x, y] = style.objectPosition.split(' ').map(v => parseFloat(v) / 100)
  const scale = (style.objectFit === 'contain' ? Math.min : Math.max)(area.width / img.naturalWidth, area.height / img.naturalHeight)
  const w = style.objectFit === 'fill' ? area.width : img.naturalWidth * scale
  const h = style.objectFit === 'fill' ? area.height : img.naturalHeight * scale
  tile.getContext('2d')?.drawImage(img, (area.left - box.left + (area.width - w) * (x ?? .5)) * tile.width / box.width,
    (area.top - box.top + (area.height - h) * (y ?? .5)) * tile.height / box.height,
    w * tile.width / box.width, h * tile.height / box.height)
  return tile
}

function setup(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, premultipliedAlpha: false })
  if (!gl) return
  const program = gl.createProgram()!
  for (const [type, source] of [
    [gl.VERTEX_SHADER, 'attribute vec2 p; void main(){gl_Position=vec4(p,0.,1.);}'],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return
  }
  gl.useProgram(program)
  const vertex = gl.getAttribLocation(program, 'p')
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(vertex)
  gl.vertexAttribPointer(vertex, 2, gl.FLOAT, false, 0, 0)
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return {
    draw(theme: SavedTheme, img: HTMLImageElement | null) {
      const w = canvas.clientWidth, h = canvas.clientHeight
      if (!w || !h || gl.isContextLost()) return
      const scale = Math.min(1.5, devicePixelRatio, Math.sqrt(420000 / (w * h)))
      if (canvas.width !== Math.round(w * scale)) canvas.width = Math.round(w * scale)
      if (canvas.height !== Math.round(h * scale)) canvas.height = Math.round(h * scale)
      gl.viewport(0, 0, canvas.width, canvas.height)
      const location = (name: string) => gl.getUniformLocation(program, name)
      const a = { ...defaults, ...theme.look }
      gl.uniform2f(location('size'), canvas.width, canvas.height)
      gl.uniform1f(location('radius'), Math.min(w / 2, h / 2, theme.radius) * scale)
      gl.uniform1f(location('strength'), a.bend / 100)
      gl.uniform1f(location('lucidScale'), familyOf(theme.base)?.id === 'lucid' ? scale : 0)
      gl.uniform1f(location('textureAlpha'), 1 - a.veil / 100)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, crop(canvas, img))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      canvas.dataset.rendered = 'true'
    },
    dispose() {
      gl.deleteTexture(texture)
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
    },
  }
}

export default memo(function Glass({ theme, placement }: { theme: SavedTheme, placement: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const latest = useRef(theme)
  const refresh = useRef<(() => void) | null>(null)
  // Pointer movement changes a CSS reflection without uploading the wallpaper again.
  useEffect(() => {
    const field = ref.current?.parentElement
    if (!field || familyOf(theme.base)?.id !== 'lucid' || placement === 'sample' || !window.matchMedia) return
    const motion = window.matchMedia('(prefers-reduced-motion: no-preference)')
    let frame = 0
    let x = 0, y = 0
    const move = (event: PointerEvent) => {
      if (!motion.matches || event.pointerType === 'touch') return
      x = event.clientX
      y = event.clientY
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const bounds = field.getBoundingClientRect()
        field.style.setProperty('--glint', `${x - bounds.left}px ${y - bounds.top}px`)
      })
    }
    const clear = () => {
      cancelAnimationFrame(frame)
      frame = 0
      field.style.removeProperty('--glint')
    }
    field.addEventListener('pointermove', move)
    field.addEventListener('pointerleave', clear)
    motion.addEventListener?.('change', clear)
    return () => {
      clear()
      field.removeEventListener('pointermove', move)
      field.removeEventListener('pointerleave', clear)
      motion.removeEventListener?.('change', clear)
    }
  }, [theme.base, placement])
  useLayoutEffect(() => {
    latest.current = theme
    refresh.current?.()
  }, [theme, placement])
  useEffect(() => {
    const canvas = ref.current!
    if (!window.WebGLRenderingContext || !window.ResizeObserver) return
    const host = canvas.closest('.theme-sample, .layout')!
    let renderer = setup(canvas)
    if (!renderer) return
    let frame = 0
    function request() {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        try { renderer?.draw(latest.current, host.querySelector(':scope > .wallpaper img')) }
        catch { delete canvas.dataset.rendered }
      })
    }
    function lost(event: Event) { event.preventDefault(); delete canvas.dataset.rendered }
    function restore() { renderer = setup(canvas); request() }
    refresh.current = request
    const observer = new ResizeObserver(request)
    observer.observe(canvas)
    observer.observe(host)
    const main = host.querySelector('main')
    if (main) observer.observe(main)
    host.addEventListener('load', request, true)
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', restore)
    return () => {
      refresh.current = null
      cancelAnimationFrame(frame)
      observer.disconnect()
      host.removeEventListener('load', request, true)
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restore)
      renderer?.dispose()
    }
  }, [])
  return <canvas aria-hidden="true" className="glass-lens" ref={ref} />
})
