import { tr, type MessageKey } from '../i18n'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Infinity as Maximum, RotateCcw, Zap } from 'lucide-react'
import type { Conversation } from '../ipc/workspace'
import { Popup } from './Popup'
import { useWorkspace } from '../state/workspace'
import type { Model } from './Usage'
import './model-picker.css'

export const ClassicPicker = createContext(false)

const levels: Record<string, MessageKey> = {
  none: "None", minimal: "Minimal", low: "Low", medium: "Medium",
  high: "High", xhigh: "Extra high", max: "Maximum", ultra: "Ultra",
}
export function effortName(value: string) {
  const label = Object.hasOwn(levels, value) && levels[value]
  return label ? tr(label) : value
}

type Selection = Pick<Conversation, 'id' | 'model' | 'effort'>

export function generation(chat: Selection, models: Model[]) {
  const model = chat.model ? models.find(m => m.id === chat.model) : models.find(m => m.default) ?? models[0]
  const effort = chat.model ? chat.effort : model?.preferred ?? null
  const allowed = !!model && (effort ? model.efforts.includes(effort) : model.efforts.length === 0)
  return { model, effort, allowed }
}

function ReasoningSlider({ model, effort, save, models }: {
  model: Model, effort: string | null, save: (value: string) => void, models: () => void,
}) {
  const values = [...new Set(model.efforts)]
  const order = Object.keys(levels)
  if (values.every(v => order.includes(v))) values.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const max = values.length - 1
  const preferred = model.preferred && values.includes(model.preferred) ? model.preferred : values[0]
  const [preview, show] = useState<number>()
  const dragging = useRef(false)
  const current = preview !== undefined && preview <= max ? preview : values.indexOf(effort ?? '')
  const index = Math.max(0, current)
  const label = current < 0 ? tr('Reasoning effort unavailable') : effortName(values[index]!)
  function select(index: number) {
    const value = values[index]
    show(undefined)
    if (value && value !== effort) save(value)
  }
  return <>
    <div className="depth-heading">
      <button type="button" className="icon" aria-label={tr('Lowest available effort')} title={tr('Lowest available effort')}
        disabled={!values.length || values[0] === effort} onClick={() => select(0)}><Zap /></button>
      <button type="button" className="depth-model" onClick={models} aria-label={tr('Account models')}>
        <strong>{values.length ? label : tr('Model')}</strong>
        <span><span className="truncate">{model.label}</span><ChevronRight /></span>
      </button>
      <button type="button" className="icon" aria-label={tr('Reset reasoning to default')} title={tr('Reset reasoning to default')}
        disabled={!preferred || preferred === effort} onClick={() => preferred && save(preferred)}><RotateCcw /></button>
    </div>
    {max > 0 && <div className="depth-controls">
      <div className="depth-track">
        <div className="depth-fill" style={{ width: 'calc(16px + (100% - 32px) * ' + index / max + ')' }} />
        <div className="depth-stops" aria-hidden="true">{values.map(value => <i key={value} />)}</div>
        <input type="range" min={0} step={1} max={max} value={index} aria-label={tr('Reasoning effort')}
          aria-valuetext={label} onPointerDown={e => {
            dragging.current = true
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onChange={e => dragging.current ? show(e.currentTarget.valueAsNumber) : select(e.currentTarget.valueAsNumber)}
          onPointerUp={e => {
            dragging.current = false
            select(e.currentTarget.valueAsNumber)
          }}
          onPointerCancel={() => { dragging.current = false; show(undefined) }} />
      </div>
      <button type="button" className="icon depth-max" aria-label={tr('Highest available effort')}
        title={tr('Highest available effort')} disabled={values[max] === effort} onClick={() => select(max)}><Maximum /></button>
    </div>}
    {max === 0 && effort !== values[0] && <button className="plain" onClick={() => select(0)}>{effortName(values[0]!)}</button>}
  </>
}

export function ModelPicker({ chat, models, disabled, onPick }: {
  chat: Selection, models: Model[], disabled: boolean, onPick?: (model: string, effort: string | null) => void,
}) {
  const classic = useContext(ClassicPicker)
  const [menu, open] = useState<'models' | 'effort' | 'slider'>()
  const trigger = useRef<HTMLButtonElement>(null)
  const ref = useRef<HTMLDivElement>(null)
  const { save, busy } = useWorkspace()
  const { model, effort } = generation(chat, models)
  useEffect(() => { if (disabled || busy) open(undefined) }, [disabled, busy])
  useEffect(() => { open(undefined) }, [classic, chat.id])
  useEffect(() => {
    if (!menu) return
    const hide = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) open(undefined) }
    document.addEventListener('pointerdown', hide)
    return () => { document.removeEventListener('pointerdown', hide) }
  }, [menu])
  async function pick(choice: Model, reasoning: string | null) {
    if (disabled || busy) return
    if (onPick) onPick(choice.id, reasoning)
    else if (!await save({ type: 'setModel', id: chat.id, model: choice.id, effort: reasoning })) return
    open(undefined)
    trigger.current?.focus()
  }
  return <div className={classic ? 'model-picker' : 'model-picker codex-picker'} ref={ref}>
    <button ref={trigger} className="plain pick" aria-label={tr("Select model")} title={tr("Model and reasoning effort")}
      disabled={!models.length || disabled || busy} aria-expanded={!!menu} onClick={() => open(menu ? undefined : !classic && model && model.efforts.length ? 'slider' : 'models')}>
      <strong className="truncate">{model?.label ?? chat.model ?? tr("Model")}</strong>
      {effort && <span className="effort">{effortName(effort)}</span>}{classic && <ChevronDown />}
    </button>
    {menu && <Popup trigger={trigger} close={() => open(undefined)} className={menu === 'slider' && model ? 'model-list depth-panel' : 'model-list'}
      label={menu === 'models' ? tr("Model selection") : tr("Reasoning depth")}>
      {menu === 'slider' && model ?
        <ReasoningSlider key={JSON.stringify([model.id, model.efforts])} model={model} effort={effort} save={value => void pick(model, value)} models={() => open('models')} />
      : menu === 'models' || !model ? <>
        {!classic && model && model.efforts.length > 0 && <button className="plain reasoning" onClick={() => open('slider')}>
          <ChevronLeft />{tr('Reasoning effort')}
        </button>}
        {classic && model && model.efforts.length > 0 && <button className="plain reasoning" onClick={() => open('effort')}>
          {tr("Reasoning")}<small className="ml-auto">{effort && effortName(effort)}</small><ChevronRight />
        </button>}
        <div className="popup-label">{tr("Account models")}</div>
        {models.map(m => <button key={m.id} disabled={busy} className="plain" aria-pressed={model?.id === m.id}
          onClick={() => void pick(m, effort && m.efforts.includes(effort) ? effort : m.preferred)}>
          {m.label}{model?.id === m.id && <Check className="ml-auto" />}</button>)}
      </> : <>
        <button className="plain reasoning" onClick={() => open('models')}><ChevronLeft />{model.label}</button>
        <div className="popup-label">{tr("Reasoning effort")}</div>
        {model.efforts.map(value => <button key={value} className="plain" disabled={busy} aria-pressed={value === effort}
          onClick={() => void pick(model, value)}>{effortName(value)}{value === effort && <Check className="ml-auto" />}</button>)}
      </>}
    </Popup>}
  </div>
}
