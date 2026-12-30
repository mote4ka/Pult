import { tr, type MessageKey } from '../i18n'
import { create } from 'zustand'
import { type ReactNode, type CSSProperties, createContext, useContext, useEffect, useRef, useState } from 'react'
import { Bot, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Infinity as Maximum, RotateCcw, Workflow, Zap } from 'lucide-react'
import type { Change, Conversation } from '../ipc/workspace'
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
type ModelChange = Extract<Change, { type: 'setModel' }>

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
    title={model.fastTier ? label + ' · ' + tr('Token counts reflect actual usage. Quota costs may differ.') : tr('Fast mode is unavailable for this model')} onClick={speed.toggle}>
    <Zap />{!compact && label}
  </button>
}

const thumbSize = 33
const holdMs = 1000
type Drag = { id: number, hold?: { timer: number, until: number } }
type Preview = { value: string, fraction: number, pull: number, holding?: boolean }

function ReasoningSlider({ model, effort, save, models, speed }: {
  model: Model, effort: string | null, save: (value: string) => void, models: () => void, speed: Speed,
}) {
  const values = [...new Set(model.efforts)]
  const order = Object.keys(levels)
  if (values.every(v => order.includes(v))) values.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const persistent = values.length > 1 && values.includes('persistent')
  const stops = persistent ? values.filter(v => v !== 'persistent') : values
  const max = stops.length - 1
  const preferred = model.preferred && values.includes(model.preferred) ? model.preferred : stops[0]
  const [preview, show] = useState<Preview>()
  const range = useRef<HTMLInputElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const dragging = useRef<Drag | null>(null)
  const current = preview?.value ?? effort
  const active = persistent && current === 'persistent'
  const holding = preview?.holding
  const index = active ? max : Math.max(0, stops.indexOf(current ?? ''))
  const label = current && values.includes(current) ? effortName(current) : tr('Reasoning effort unavailable')
  const fraction = max > 0 ? index / max : 1
  const highest = persistent ? 'persistent' : stops[max]
  const hint = persistent ? tr('Drag past the right edge and hold for 1 second for Persistent') : undefined
  const notice = holding ? tr('Keep holding to enable') : active && !preview ? tr('Consumes usage limits faster') : null

  function cancel() {
    window.clearTimeout(dragging.current?.hold?.timer)
    dragging.current = null
    show(undefined)
  }
  useEffect(() => {
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', cancel)
      window.clearTimeout(dragging.current?.hold?.timer)
    }
  }, [])

  function select(value?: string) {
    cancel()
    if (value && value !== effort) {
      range.current?.focus({ preventScroll: true })
      save(value)
    }
  }

  function position(drag: Drag, x: number): Preview {
    const box = track.current!.getBoundingClientRect()
    const end = box.right - thumbSize / 2
    const edge = persistent && track.current!.closest('.depth-panel')?.getBoundingClientRect().right
    // Captured pointers can travel far outside the panel. Only stretch the thumb towards ∞.
    const distance = edge && edge > end ? Math.min(1, Math.max(0, (x - end) / (edge - end))) : 0
    const pull = 1 - (1 - distance) ** 2
    const merged = { value: 'persistent', fraction: 1, pull: 1 }
    if (edge && x > edge && effort !== 'persistent') {
      // Preview even if the pointer stops moving. Check the deadline again on release.
      drag.hold ??= {
        until: performance.now() + holdMs,
        timer: window.setTimeout(() => show(merged), holdMs),
      }
      return performance.now() >= drag.hold.until ? merged
        : { value: stops[max]!, fraction: 1, pull: 1, holding: true }
    }
    if (drag.hold) {
      window.clearTimeout(drag.hold.timer)
      drag.hold = undefined
    }
    if (edge && effort === 'persistent' && x >= box.right) return merged
    const ratio = max === 0 ? 1 : box.width <= thumbSize ? (range.current?.valueAsNumber ?? 0) / max
      : Math.min(1, Math.max(0, (x - box.left - thumbSize / 2) / (box.width - thumbSize)))
    return { value: stops[Math.round(ratio * max)]!, fraction: ratio, pull }
  }

  return <div className="depth-dial" data-persistent={active || undefined} data-holding={holding}
    data-ultra={current === 'ultra' || holding || undefined} data-dragging={!!preview || undefined}
    style={{
      '--thumb-size': thumbSize + 'px', '--hold-time': holdMs + 'ms',
      '--fraction': preview?.fraction ?? fraction, '--pull': preview?.pull ?? 0,
      '--strength': (active ? 100 : 46 + fraction * 46) + '%',
      '--period': (active ? 0.8 : holding ? 1 : 6 * Math.pow(0.23, fraction)) + 's',
    } as CSSProperties}>
    <div className="depth-heading">
      <SpeedButton compact model={model} speed={speed} />
      <button type="button" className="depth-model" onClick={models} aria-label={tr('Account models')}>
        <strong aria-live="polite">{holding ? tr('Persistent') : label}</strong>
        <span aria-live="polite">{notice ?? <><span className="truncate">{model.label}</span><ChevronRight /></>}</span>
      </button>
      <button type="button" className="icon" aria-label={tr('Reset reasoning to default')} title={tr('Reset reasoning to default')}
        disabled={!preferred || preferred === effort} onClick={() => select(preferred)}><RotateCcw /></button>
    </div>
    {(max > 0 || persistent) && <div className="depth-controls"
      onPointerDown={e => {
        if (e.button !== 0 || dragging.current || (!active && (e.target as Element).closest('button'))) return
        e.preventDefault()
        range.current?.focus({ preventScroll: true })
        dragging.current = { id: e.pointerId }
        e.currentTarget.setPointerCapture?.(e.pointerId)
        show(position(dragging.current, e.clientX))
      }}
      onPointerMove={e => {
        const drag = dragging.current
        if (drag && drag.id === e.pointerId) show(position(drag, e.clientX))
      }}
      onPointerUp={e => {
        const drag = dragging.current
        if (!drag || drag.id !== e.pointerId) return
        const next = position(drag, e.clientX)
        select(next.holding ? undefined : next.value)
      }}
      onPointerCancel={e => { if (dragging.current?.id === e.pointerId) cancel() }}
      onLostPointerCapture={e => { if (dragging.current?.id === e.pointerId) cancel() }}>
      <div className="depth-track" ref={track} title={preview ? undefined : hint}>
        <div className="depth-fill" />
        <div className="depth-stops" aria-hidden="true">
          {stops.map((value, i) => <i key={value} data-filled={i <= index || undefined} />)}
        </div>
        <input ref={range} type="range" min={0} step={1} max={max} value={index} aria-label={tr('Reasoning effort')}
          aria-valuetext={label} aria-description={notice ?? hint}
          onKeyDown={e => {
            if (active && !preview && ['ArrowLeft', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
              e.preventDefault()
              select(e.key === 'Home' ? stops[0] : stops[max])
            }
          }}
          onChange={e => {
            const next = e.currentTarget.valueAsNumber
            if (!dragging.current) select(stops[next])
            else show({ value: stops[next]!, fraction: max ? next / max : 1, pull: 0 })
          }} />
        <span className="depth-thumb" aria-hidden="true" />
      </div>
      <button type="button" className="icon depth-max" aria-label={persistent ? tr('Persistent') : tr('Highest available effort')}
        aria-pressed={persistent ? active : undefined} title={preview ? undefined : hint ?? tr('Highest available effort')}
        disabled={!persistent && highest === effort} onClick={() => select(highest)}><Maximum /></button>
    </div>}
    {max === 0 && !persistent && effort !== stops[0] && <button className="plain" onClick={() => select(stops[0])}>{effortName(stops[0]!)}</button>}
  </div>
}

export function ModelPicker({ chat, models, disabled, nextRequest, onPick, speed, verifier, delegation, orchestrator }: {
  delegation?: ReactNode
  orchestrator?: { active: boolean, count: number, pending: number, open: () => void }
  verifier?: { name?:string, open:()=>void }
  chat: Selection, models: Model[], disabled: boolean, nextRequest?: boolean, speed: Speed, onPick?: (model: string, effort: string | null) => void,
}) {
  const classic = useContext(ClassicPicker)
  const [menu, open] = useState<'models' | 'effort' | 'slider'>()
  const trigger = useRef<HTMLButtonElement>(null)
  const ref = useRef<HTMLDivElement>(null)
  const { save, busy } = useWorkspace()
  const [pending, setPending] = useState<ModelChange>()
  const latest = useRef<ModelChange | null>(null)
  const { model, effort } = generation(pending?.id === chat.id ? pending : chat, models)
  useEffect(() => { if (disabled || !models.length) open(undefined) }, [disabled, models.length])
  useEffect(() => { open(undefined) }, [classic, chat.id])
  useEffect(() => {
    if (!menu) return
    const hide = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('.context-menu.number-menu')) return
      if (!ref.current?.contains(e.target as Node)) open(undefined)
    }
    document.addEventListener('pointerdown', hide, true)
    return () => { document.removeEventListener('pointerdown', hide, true) }
  }, [menu])
  async function pick(choice: Model, reasoning: string | null) {
    if (disabled || (busy && !latest.current)) return
    if (onPick) {
      onPick(choice.id, reasoning)
      return
    }
    // A held arrow key can change the level again before the previous save finishes.
    const next: ModelChange = { type: 'setModel', id: chat.id, model: choice.id, effort: reasoning }
    const saving = !!latest.current
    latest.current = next
    setPending(next)
    if (saving) return
    try {
      let selection = next
      while (await save(selection)) {
        if (latest.current === selection) break
        selection = latest.current
      }
    } finally {
      latest.current = null
      setPending(undefined)
    }
  }
  return <div className={classic ? 'model-picker' : 'model-picker codex-picker'} ref={ref}
    style={model && modelTint(model.id)}>
    <button ref={trigger} className="plain pick" aria-label={tr("Select model")} title={nextRequest ? tr("For the next request") : tr("Model and reasoning effort")}
      disabled={!models.length || disabled || (busy && !menu && !pending)} aria-busy={!!pending} aria-expanded={!!menu}
      onClick={() => open(menu ? undefined : !classic && model && model.efforts.length ? 'slider' : 'models')}>
      {nextRequest && <Clock3 className="next-model" aria-hidden="true" />}
      {speed.tier && <span className="speed-badge" title={tr('Fast mode · 1.5×')}><Zap />1.5×</span>}
      <strong className="truncate">{model?.label ?? chat.model ?? tr("Model")}</strong>
      {effort && <span className="effort" data-persistent={effort === 'persistent' || undefined}>{effortName(effort)}</span>}{classic && <ChevronDown />}
    </button>
    {menu && <Popup trigger={trigger} close={() => open(undefined)} className={menu === 'slider' && model ? 'model-list depth-panel' : 'model-list'}
      label={menu === 'models' ? tr("Model selection") : tr("Reasoning depth")}>
      {nextRequest && <div className="next-model-note"><Clock3 aria-hidden="true" />{tr('For the next request')}</div>}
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
        {models.map(m => <button key={m.id} style={modelTint(m.id)} aria-disabled={busy && !pending} className="plain model-option" aria-pressed={model?.id === m.id}
          onClick={() => void pick(m, effort && m.efforts.includes(effort) ? effort : m.preferred)}>
          {m.label}{model?.id === m.id && <Check className="ml-auto" />}</button>)}
      </> : <>
        <button className="plain reasoning" onClick={() => open('models')}><ChevronLeft />{model.label}</button>
        <div className="popup-label">{tr("Reasoning effort")}</div>
        {model.efforts.map(value => <button key={value} className="plain" aria-disabled={busy && !pending} aria-pressed={value === effort}
          onClick={() => void pick(model, value)}>{effortName(value)}{value === effort && <Check className="ml-auto" />}</button>)}
      </>}
      {(verifier || delegation || orchestrator) && <div className="model-tools">
        {verifier && <button type="button" className="plain verification-link" aria-label={tr('Assistant')}
          onClick={()=>{open(undefined); verifier.open()}}>
          <Bot aria-hidden="true"/>{tr('Assistant')}<small className="truncate">{verifier.name ?? tr('Off')}</small>
        </button>}
        {delegation}
        {orchestrator && <button type="button" className="plain" aria-label={tr('Orchestrator')}
          aria-pressed={orchestrator.active} onClick={()=>{open(undefined); orchestrator.open()}}>
          <Workflow aria-hidden/>{tr('Orchestrator')}
          <small>{orchestrator.active ? tr('Agents · {0}', orchestrator.count) : tr('Off')}
            {orchestrator.pending > 0 && ' · ' + tr('Consultations · {0}', orchestrator.pending)}</small>
        </button>}
      </div>}
    </Popup>}
  </div>
}
