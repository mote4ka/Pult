import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Check, Download, Pencil, Plus, RotateCcw, Trash2, Upload } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { colors, exportTheme, fonts, foreground, hex, importTheme, parseTheme, presets, uniqueName } from '../state/themes'
import type { Color, SavedTheme, Theme, Themes } from '../state/themes'

function Thumbnail({ theme: t }: { theme: Theme }) {
  return <span aria-hidden="true" className="theme-thumb" style={{ background: t.surface, color: foreground(t.surface) }}>
    <span style={{ background: t.side, color: foreground(t.side) }}><i /><i /><i /><i /></span>
    <span><b style={{ background: t.bubble }} /><i /><i />
      <span style={{ background: t.editor }}><b style={{ background: t.accent }} /></span>
    </span>
  </span>
}

function ThemeSample({ theme: t }: { theme: Theme }) {
  return <div className="theme-sample" aria-hidden="true" style={{ background: t.surface, color: foreground(t.surface) }}>
    <div style={{ background: t.side, color: foreground(t.side) }}>
      <span style={{ background: t.accent }} /><i /><i /><i />
    </div>
    <div style={{ fontSize: t.size, fontFamily: fonts[t.font].family, width: (54 + (t.width - 600) / 15) + '%' }}>
      <span style={{ background: t.bubble, color: foreground(t.bubble), borderRadius: t.bubbleRadius }}>Что дальше?</span>
      <span>Продолжим работу.</span>
      <div style={{ background: t.editor, borderRadius: t.radius, color: foreground(t.editor) }}>
        <Plus /><span style={{ background: t.accent, color: foreground(t.accent) }}><ArrowUp /></span>
      </div>
    </div>
  </div>
}

type Props = {
  themes: Themes, editing: boolean, edit: (editing: boolean) => void,
  pending: boolean, setPending: (busy: boolean) => void,
}

export function Customization({ themes, editing, edit, pending, setPending }: Props) {
  const { active, library, commit, setPreview } = themes
  const [draft, setDraft] = useState<SavedTheme>(active)
  const [remove, setRemove] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const create = useRef<HTMLButtonElement>(null)
  const returning = useRef(false)
  const isNew = !library.custom.some(t => t.id === draft.id)
  const all = [...presets, ...library.custom]
  const duplicate = all.some(t => t.id !== draft.id && t.name.toLowerCase() === draft.name.trim().toLowerCase())

  useLayoutEffect(() => {
    if (!editing && returning.current) {
      create.current?.focus({ preventScroll: true })
      returning.current = false
    }
  }, [editing])

  function clear() { setError(''); setNotice(''); setRemove('') }
  function change(t: SavedTheme) { setDraft(t); setPreview(t); clear() }

  function begin(t: Theme, originalId?: string) {
    returning.current = true
    const name = originalId ? t.name : uniqueName(library, t.name)
    change({ ...t, id: originalId ?? 'custom-' + crypto.randomUUID(), name })
    edit(true)
  }

  function apply(id: string, custom = library.custom) {
    clear()
    try {
      commit({ active: id, custom })
      edit(false)
    } catch (e) { setError((e as Error).message) }
  }

  async function share(t: SavedTheme) {
    clear()
    setPending(true)
    try {
      const saved = await invoke<boolean>('export_theme', { json: exportTheme(t) })
      if (saved) setNotice('Тема сохранена в файл.')
    } catch (e) { setError(typeof e === 'string' ? e : 'Не удалось сохранить файл темы.') }
    finally { setPending(false) }
  }

  async function load(file: File) {
    clear()
    setPending(true)
    try {
      if (file.size > 16384) throw Error()
      begin(importTheme(await file.text()))
    } catch { setError('Не удалось открыть тему. Выберите JSON Пульта размером до 16 КиБ.') }
    finally { setPending(false) }
  }

  if (editing) return <ThemeEditor value={draft} change={change} isNew={isNew} duplicate={duplicate} error={error}
    cancel={() => { clear(); setPreview(null); edit(false) }}
    save={() => {
      try {
        const saved = { ...parseTheme(draft), id: draft.id }
        apply(saved.id, isNew ? [...library.custom, saved] : library.custom.map(t => t.id === saved.id ? saved : t))
      } catch (e) { setError((e as Error).message) }
    }} />

  return <>
    <h4>Оформление</h4>
    <div className="theme-presets" role="group" aria-label="Встроенные темы">
      {presets.map(t => <button key={t.id} disabled={pending} aria-pressed={t.id === active.id}
        onClick={() => apply(t.id)}>
        <Thumbnail theme={t} />
        <span>{t.name}{t.id === active.id && <Check />}</span>
      </button>)}
    </div>
    <div className="theme-tools">
      <h4>Мои темы</h4>
      <input hidden ref={picker} type="file" accept=".json,application/json" aria-label="Файл темы" onChange={e => {
        const file = e.target.files?.[0]
        if (file) void load(file)
        e.target.value = ''
      }} />
      <button className="plain" disabled={pending} onClick={() => picker.current?.click()}><Upload />Импорт</button>
      <button ref={create} disabled={pending} onClick={() => begin({ ...active, name: 'Моя тема' })}><Plus />Создать тему</button>
    </div>
    {!library.custom.length && <p className="theme-intro">За основу возьмём текущую тему «{active.name}». Можно изменить цвета, шрифт и размеры чата.</p>}
    {library.custom.map(t => <div key={t.id} className="theme-row">
      {remove === t.id ? <>
        <span className="min-w-0">Удалить «{t.name}»?</span>
        <button className="plain ml-auto" autoFocus onClick={clear}>Отмена</button>
        <button onClick={() => apply(active.id === t.id ? t.base : active.id, library.custom.filter(item => item.id !== t.id))}>Удалить</button>
      </> : <>
        <button className="plain theme-name" aria-pressed={active.id === t.id} disabled={pending} onClick={() => apply(t.id)}>
          <span className="theme-chips" aria-hidden="true">{[t.side, t.surface, t.bubble, t.accent].map((c, i) =>
            <i key={i} style={{ background: c }} />)}</span>
          <span className="truncate">{t.name}</span>{active.id === t.id && <Check />}</button>
        <button className="icon" disabled={pending} aria-label={'Изменить ' + t.name} title="Изменить" onClick={() => begin(t, t.id)}><Pencil /></button>
        <button className="icon" disabled={pending} aria-label={'Экспорт ' + t.name} title="Экспорт в JSON" onClick={() => void share(t)}><Download /></button>
        <button className="icon" disabled={pending} aria-label={'Удалить ' + t.name} title="Удалить" onClick={() => { clear(); setRemove(t.id) }}><Trash2 /></button>
      </>}
    </div>)}
    {error && <p className="warning" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </>
}

function ThemeEditor({ value, change, isNew, duplicate, error, cancel, save }: {
  value: SavedTheme, change: (t: SavedTheme) => void, isNew: boolean, duplicate: boolean,
  error: string, cancel: () => void, save: () => void,
}) {
  const [raw, setRaw] = useState<Partial<Record<Color, string>>>({})
  const [dimensions, showDimensions] = useState(false)
  const name = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    name.current?.focus({ preventScroll: true })
    name.current?.select()
    name.current?.closest('.editor-body')?.scrollTo?.(0, 0)
  }, [])
  function reset(t: Theme) {
    setRaw({})
    change({ ...t, id: value.id, name: value.name })
  }
  function updateColor(key: Color, input: string) {
    const next = input.startsWith('#') ? input : '#' + input
    setRaw(previous => ({ ...previous, [key]: input }))
    if (hex.test(next)) change({ ...value, [key]: next.toLowerCase() })
  }
  const invalid = Object.values(raw).some(s => !/^#?[\da-f]{6}$/i.test(s))
  const message = error || (duplicate ? 'Это название уже занято.' : invalid ? 'Введите HEX-код цвета, например #70dfaf.' : '')
  return <form className="theme-editor" onSubmit={e => {
    e.preventDefault()
    if (!invalid && !duplicate && value.name.trim()) save()
  }}>
    <div className="editor-body">
      <div className="theme-identity">
        <label>Название темы
          <input ref={name} required maxLength={40} value={value.name} onChange={e => change({ ...value, name: e.target.value })} />
        </label>
        <label>Основа
          <select value={value.base} onChange={e => reset(presets.find(t => t.id === e.target.value)!)}>
            {presets.map(t => <option value={t.id} key={t.id}>{t.name}</option>)}
          </select>
        </label>
      </div>
      <ThemeSample theme={value} />
      <div className="palette-title">
        <div role="group" aria-label="Параметры темы">
          <button type="button" aria-pressed={!dimensions} onClick={() => showDimensions(false)}>Цвета</button>
          <button type="button" aria-pressed={dimensions} disabled={invalid} onClick={() => showDimensions(true)}>Текст и размеры</button>
        </div>
        <button type="button" className="plain" title="Вернуть цвета, шрифт и размеры исходной темы" onClick={() => reset(presets.find(t => t.id === value.base)!)}>
          <RotateCcw />Сбросить</button></div>
      {!dimensions ? <div className="theme-colors">
        {(Object.keys(colors) as Color[]).map(k => <div className="color-control" key={k}>
          <label htmlFor={'hex-' + k}>{colors[k]}</label>
          <div><input type="color" aria-label={'Выбрать цвет • ' + colors[k]} value={value[k]}
            onChange={e => updateColor(k, e.target.value)} />
          <input id={'hex-' + k} type="text" spellCheck={false} autoComplete="off" maxLength={7}
            value={raw[k] ?? value[k]} aria-invalid={raw[k] !== undefined && !/^#?[\da-f]{6}$/i.test(raw[k]!)}
            onChange={e => updateColor(k, e.target.value)} /></div>
        </div>)}
      </div> : <div className="theme-dimensions">
        <label className="font-control">Шрифт чата
          <select value={value.font} onChange={e => change({ ...value, font: e.target.value as Theme['font'] })}>
            {Object.entries(fonts).map(([id,f]) => <option key={id} value={id}>{f.name}</option>)}
          </select>
        </label>
        {([['size', 'Размер текста', 12, 24], ['width', 'Ширина чата', 600, 1200],
          ['bubbleRadius', 'Скругление сообщений', 0, 36], ['radius', 'Скругление поля ввода', 0, 36]] as const)
          .map(([k, label, min, max]) => <label className="range-control" key={k}>{label}
            <input type="range" min={min} max={max} value={value[k]} aria-label={label} aria-valuetext={value[k] + ' пикселей'}
              onChange={e => change({ ...value, [k]: e.target.valueAsNumber })} /><span>{value[k]} px</span>
          </label>)}
      </div>}
    </div>
    <div className="prefs-footer">
      {message && <small className="warning" role="alert">{message}</small>}
      <button type="button" className="plain" onClick={cancel}>Отмена</button>
      <button className="primary" type="submit" disabled={!value.name.trim() || duplicate || invalid}>{isNew ? 'Сохранить тему' : 'Сохранить'}</button>
    </div>
  </form>
}
