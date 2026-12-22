import { tr, type MessageKey } from '../i18n'
import { create } from 'zustand'
import { type CSSProperties, createContext, useContext, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Infinity as Maximum, RotateCcw, Zap } from 'lucide-react'
import type { Conversation } from '../ipc/workspace'
import { Popup } from './Popup'
import { useWorkspace } from '../state/workspace'
import type { Model } from './Usage'
import './model-picker.css'

export const ClassicPicker = createContext(false)

const levels: Record<string, MessageKey> = {
  none: "None", minimal: "Minimal", low: "Low", medium: "Medium",
  high: "High", xhigh: "Extra high", max: "Maximum", ultra: "Ultra", persistent: "Persistent",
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

// Speed belongs to one chat, sign-in and model for this Pult session.
// It must never update the saved model/effort pair or a new chat's defaults.
const useFast = create<Record<string, boolean>>(() => ({}))

export function useChatSpeed(scope: string, model?: Model) {
  const key = JSON.stringify([scope, model?.id])
  const active = useFast(state => state[key])
  return {
    tier: active ? model?.fastTier ?? undefined : undefined,
    toggle() {
      if (model?.fastTier) useFast.setState(state => ({ [key]: !state[key] }))
    },
  }
}

type Speed = ReturnType<typeof useChatSpeed>

// Keep model tints stable when the CLI changes its catalog order.
function modelTint(id: string): CSSProperties {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return { '--model-tint': (56 + hash % 41) + '%' } as CSSProperties
}

function SpeedButton({ model, speed, compact }: { model: Model, speed: Speed, compact?: boolean }) {
  const label = tr('Fast mode · 1.5×')
  return <button type="button" className={compact ? 'icon depth-fast' : 'plain depth-fast'}
    aria-label={label} aria-pressed={!!speed.tier} disabled={!model.fastTier}
    title={model.fastTier ? label : tr('Fast mode is unavailable for this model')} onClick={speed.toggle}>
    <Zap />{!compact && label}
  </button>
}

function ReasoningSlider({ model, effort, save, models, speed }: {
  model: Model, effort: string | null, save: (value: string) => void, models: () => void, speed: Speed,
}) {
  const values = [...new Set(model.efforts)]
  const order = Object.keys(levels)
  if (values.every(v => order.includes(v))) values.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  // Persistent is a deliberate overdrag, never the last ordinary slider stop.
  const persistent = values.length > 1 && values.includes('persistent')
  const stops = persistent ? values.filter(v => v !== 'persistent') : values
  const max = stops.length - 1
  const preferred = model.preferred && values.includes(model.preferred) ? model.preferred : stops[0]
  const [preview, show] = useState<string>()
  const dragging = useRef<number | null>(null)
  const current = preview ?? effort
  const beyond = persistent && current === 'persistent'
  const index = beyond ? max : Math.max(0, stops.indexOf(current ?? ''))
  const label = current && values.includes(current) ? effortName(current) : tr('Reasoning effort unavailable')
  const fraction = max > 0 ? index / max : 1
  const highest = persistent ? 'persistent' : stops[max]
  const hint = persistent ? tr('Drag beyond the right edge for Persistent') : undefined

  function select(value?: string) {
    dragging.current = null
    show(undefined)
    if (value && value !== effort) save(value)
  }
  function position(input: HTMLInputElement, x: number) {
    const bounds = persistent && input.closest('.depth-panel')?.getBoundingClientRect()
    if (bounds && bounds.width > 0 && x > bounds.right) return 'persistent'
    return stops[input.valueAsNumber]
  }
  function cancel() {
    dragging.current = null
    show(undefined)
  }

  return <div className="depth-dial" data-persistent={beyond || undefined}
    style={{ '--strength': (beyond ? 100 : 46 + fraction * 46) + '%' } as CSSProperties}>
    <div className="depth-heading">
      <SpeedButton compact model={model} speed={speed} />
      <button type="button" className="depth-model" onClick={models} aria-label={tr('Account models')}>
        <strong key={label} aria-live="polite">{label}</strong>
        <span><span className="truncate">{model.label}</span><ChevronRight /></span>
      </button>
      <button type="button" className="icon" aria-label={tr('Reset reasoning to default')} title={tr('Reset reasoning to default')}
        disabled={!preferred || preferred === effort} onClick={() => select(preferred)}><RotateCcw /></button>
    </div>
    {(max > 0 || persistent) && <div className="depth-controls">
      <div className="depth-track">
        <div className="depth-fill" style={{ width: 'calc(16px + (100% - 32px) * ' + fraction + ')' }} />
        <div className="depth-stops" aria-hidden="true">{stops.map(value => <i key={value} />)}</div>
        <input type="range" min={0} step={1} max={max} value={index} aria-label={tr('Reasoning effort')}
          aria-valuetext={label} title={hint} onPointerDown={e => {
            if (e.button !== 0 || dragging.current !== null) return
            dragging.current = e.pointerId
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onPointerMove={e => {
            if (dragging.current === e.pointerId) show(position(e.currentTarget, e.clientX))
          }}
          onChange={e => {
            const value = stops[e.currentTarget.valueAsNumber]
            if (dragging.current === null) select(value)
            else show(value)
          }}
          onPointerUp={e => {
            if (dragging.current === e.pointerId) select(position(e.currentTarget, e.clientX))
          }}
          onPointerCancel={cancel} onLostPointerCapture={cancel} />
      </div>
      <button type="button" className="icon depth-max" aria-label={persistent ? tr('Persistent') : tr('Highest available effort')}
        title={hint ?? tr('Highest available effort')} disabled={highest === effort} onClick={() => select(highest)}><Maximum /></button>
    </div>}
    {max === 0 && !persistent && effort !== stops[0] && <button className="plain" onClick={() => select(stops[0])}>{effortName(stops[0]!)}</button>}
  </div>
}

export function ModelPicker({ chat, models, disabled, onPick, speed }: {
  chat: Selection, models: Model[], disabled: boolean, speed: Speed, onPick?: (model: string, effort: string | null) => void,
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
  return <div className={classic ? 'model-picker' : 'model-picker codex-picker'} ref={ref}
    style={model && modelTint(model.id)}>
    <button ref={trigger} className="plain pick" aria-label={tr("Select model")} title={tr("Model and reasoning effort")}
      disabled={!models.length || disabled || busy} aria-expanded={!!menu} onClick={() => open(menu ? undefined : !classic && model && model.efforts.length ? 'slider' : 'models')}>
      {speed.tier && <span className="speed-badge" title={tr('Fast mode · 1.5×')}><Zap />1.5×</span>}
      <strong className="truncate">{model?.label ?? chat.model ?? tr("Model")}</strong>
      {effort && <span className="effort">{effortName(effort)}</span>}{classic && <ChevronDown />}
    </button>
    {menu && <Popup trigger={trigger} close={() => open(undefined)} className={menu === 'slider' && model ? 'model-list depth-panel' : 'model-list'}
      label={menu === 'models' ? tr("Model selection") : tr("Reasoning depth")}>
      {menu === 'slider' && model ?
        <ReasoningSlider speed={speed} key={JSON.stringify([model.id, model.efforts])} model={model} effort={effort} save={value => void pick(model, value)} models={() => open('models')} />
      : menu === 'models' || !model ? <>
        {!classic && model && model.efforts.length > 0 && <button className="plain reasoning" onClick={() => open('slider')}>
          <ChevronLeft />{tr('Reasoning effort')}
        </button>}
        {classic && model && model.efforts.length > 0 && <button className="plain reasoning" onClick={() => open('effort')}>
          {tr("Reasoning")}<small className="ml-auto">{effort && effortName(effort)}</small><ChevronRight />
        </button>}
        {model?.fastTier && (classic || !model.efforts.length) && <SpeedButton model={model} speed={speed} />}
        <div className="popup-label">{tr("Account models")}</div>
        {models.map(m => <button key={m.id} style={modelTint(m.id)} disabled={busy} className="plain model-option" aria-pressed={model?.id === m.id}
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
