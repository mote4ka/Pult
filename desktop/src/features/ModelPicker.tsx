import { tr, type MessageKey } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Conversation } from '../ipc/workspace'
import { Popup } from './Popup'
import { useWorkspace } from '../state/workspace'
import type { Model } from './Usage'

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

export function ModelPicker({ chat, models, disabled, onPick }: {
  chat: Selection, models: Model[], disabled: boolean, onPick?: (model: string, effort: string | null) => void,
}) {
  const [menu, open] = useState<'models' | 'effort'>()
  const trigger = useRef<HTMLButtonElement>(null)
  const ref = useRef<HTMLDivElement>(null)
  const { save, busy } = useWorkspace()
  const { model, effort } = generation(chat, models)
  useEffect(() => {
    const hide = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) open(undefined) }
    document.addEventListener('pointerdown', hide)
    return () => { document.removeEventListener('pointerdown', hide) }
  }, [])
  async function pick(choice: Model, reasoning: string | null) {
    if (onPick) onPick(choice.id, reasoning)
    else if (!await save({ type: 'setModel', id: chat.id, model: choice.id, effort: reasoning })) return
    open(undefined)
    trigger.current?.focus()
  }
  return <div className="model-picker" ref={ref}>
    <button ref={trigger} className="plain pick" aria-label={tr("Select model")} title={tr("Model and reasoning effort")}
      disabled={!models.length || disabled || busy} aria-expanded={!!menu} onClick={() => open(menu ? undefined : 'models')}>
      <strong className="truncate">{model?.label ?? chat.model ?? tr("Model")}</strong>
      {effort && <span className="effort">{effortName(effort)}</span>}<ChevronDown />
    </button>
    {menu && <Popup trigger={trigger} close={() => open(undefined)} className="model-list"
      label={menu === 'models' ? tr("Model selection") : tr("Reasoning depth")}>
      {menu === 'models' || !model ? <>
        {model && model.efforts.length > 0 && <button className="plain reasoning" onClick={() => open('effort')}>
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
