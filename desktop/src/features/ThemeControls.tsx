import { useRef } from 'react'
import { FileUp, RotateCcw, X } from 'lucide-react'
import { choices, defaults, ranges, tones } from '../state/appearance'
import type { Appearance, Tone } from '../state/appearance'
import { variables } from '../state/themes'
import type { SavedTheme } from '../state/themes'
import { mediaAccept } from '../state/themeMedia'

export const tabs = ['Цвета', 'Текст и размеры', 'Фон', 'Панели', 'Ответы'] as const
export type Tab = typeof tabs[number]

export function ThemeControls({ value, tab, change, pick, replay, motion, eco }: {
  value: SavedTheme, tab: Tab, change: (next: SavedTheme) => void, pick: (file: File) => void,
  replay: () => void, motion: boolean, eco: boolean,
}) {
  const file = useRef<HTMLInputElement>(null)
  const a = { ...defaults, ...value.look }
  const hasMedia = !!(value.file || value.media)
  const update = (patch: Partial<Appearance>) => change({ ...value, look: { ...value.look, ...patch } })
  function range(...keys: (keyof typeof ranges)[]) {
    return keys.map(k => {
      const [label, min, max, , unit] = ranges[k]
      return <label className="range-control" key={k}>{label}
        <input type="range" min={min} max={max} step={k === 'weight' ? 50 : 1}
          aria-label={label} aria-valuetext={a[k] + ' ' + unit} value={a[k]}
          onChange={e => update({ [k]: e.target.valueAsNumber })} /><span>{a[k]} {unit}</span>
      </label>
    })
  }
  function select(k: keyof typeof choices, label: string) {
    return <label className="font-control">{label}
      <select value={k === 'wallpaper' && hasMedia ? 'local' : a[k]} onChange={e => {
        if (k === 'wallpaper') change({ ...value, file: undefined, media: undefined,
          look: { ...value.look, wallpaper: e.target.value as Appearance['wallpaper'] } })
        else if (k === 'shader' && e.target.value === 'glass') {
          update({ shader: 'glass', fieldOpacity: value.look?.fieldOpacity ?? 54, sidebarOpacity: value.look?.sidebarOpacity ?? 75 })
        } else update({ [k]: e.target.value })
      }}>
        {k === 'wallpaper' && hasMedia && <option value="local">Свой файл</option>}
        {Object.entries(choices[k]).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
      </select>
    </label>
  }
  if (tab === 'Цвета') {
    const css = variables(value)
    const props = { reply: 'reply-ink', prompt: 'bubble-ink', links: 'link', code: 'code-ink',
      codeBg: 'code-bg', heading: 'heading-ink', rule: 'rule', highlight: 'highlight' }
    return <div className="tone-grid">{(Object.keys(tones) as Tone[]).map(k =>
      <div key={k} className="tone-row">
        <label>{tones[k]}<input aria-label={tones[k]} type="color" value={css[props[k]]}
          onChange={e => update({ [k]: e.target.value })} /></label>
        <button type="button" className="icon" title={'Авто • ' + tones[k]} aria-label={'Авто • ' + tones[k]}
          disabled={!value.look?.[k]} onClick={() => update({ [k]: undefined })}><RotateCcw /></button>
      </div>)}</div>
  }
  return <div className="theme-dimensions">
    {tab === 'Текст и размеры' && <>
      {select('uiFont', 'Шрифт интерфейса')}
      {range('codeSize', 'spacing')}
    </>}
    {tab === 'Фон' && <>
      {select('wallpaper', 'Фон приложения')}
      <div className="media-actions">
        <input type="file" hidden ref={file} aria-label="Файл фона" accept={mediaAccept} onChange={e => {
          const picked = e.target.files?.[0]
          if (picked) pick(picked)
          e.target.value = ''
        }} />
        <button type="button" onClick={() => file.current?.click()}><FileUp />{hasMedia ? 'Заменить файл' : 'Выбрать файл'}</button>
        {hasMedia && <button type="button" className="plain" onClick={() => change({ ...value, file: undefined, media: undefined })}><X />Убрать файл</button>}
      </div>
      <p>JPG, PNG, WebP, GIF, MP4 или WebM до 64 МиБ. Свой фон хранится на этом устройстве и не входит в JSON.</p>
      {(hasMedia || a.wallpaper !== 'none') && <>
        {range('veil')}{select('fit', 'Масштаб')}
        {a.fit !== 'fill' && range('positionX', 'positionY')}
      </>}
      {!motion && <p>Движение отключено. На фоне останется один кадр.</p>}
    </>}
    {tab === 'Панели' && <>
      {select('shader', 'Шейдер')}
      {a.shader === 'glass' && <>{range('blur', 'bend')}
        {eco && <p>Чтобы увидеть стекло, выключите экономный режим.</p>}</>}
      {select('frame', 'Вид панелей')}
      {a.frame !== 'plain' && range('edge', 'gap')}
      {range('sidebarOpacity', 'fieldOpacity', 'bubbleOpacity')}
    </>}
    {tab === 'Ответы' && <>
      {select('effect', 'Появление текста')}
      {a.effect !== 'none' && <>
        {range('duration')}
        {motion ? <button className="plain replay" type="button" onClick={replay}><RotateCcw />Повторить эффект</button> :
          <p>Анимации отключены на устройстве или в экономном режиме.</p>}
      </>}
      {range('weight', 'leading', 'tracking')}
    </>}
  </div>
}
