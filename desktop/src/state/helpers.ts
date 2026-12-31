import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import type { Model } from '../features/Usage'
import type { LocalModel } from '../local/routing'

export const services = { deepseek:'DeepSeek', claude:'Claude', gemini:'Gemini' } as const
export type Api = keyof typeof services
export type Helper =
  | { provider:'direct' }
  | { provider:'codex', model:string, effort:string | null }
  | { provider:'ollama', model:LocalModel, consult?:boolean }
  | { provider:'cloud', api:Api, model:string, connection:string }

type Connection = { id:string, models:string[] }
type Preference = Exclude<Helper, {provider:'cloud'}> | { provider:'cloud', api:Api, model:string }
type Helpers = {
  connections:Partial<Record<Api, Connection>>
  // An explicit undefined turns the assistant off for this chat and profile.
  choices:Record<string, Helper | undefined>
  defaultHelper?: Preference
}
const preferenceKey = 'pult.assistant.default'

function identifier(value:unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\s/.test(value)
}

// Only save stable identifiers. Neither credentials nor connection handles survive a restart.
function preference(value:unknown): Preference | undefined {
  if (!value || typeof value !== 'object') return
  const {provider,model,effort,api,consult} = value as Record<string,unknown>
  switch (provider) {
    case 'direct': return {provider}
    case 'codex':
      if (identifier(model) && (effort === null || identifier(effort))) return {provider,model,effort}
      break
    case 'ollama':
      if (model && typeof model === 'object' && 'name' in model && 'digest' in model &&
          identifier(model.name) && typeof model.digest === 'string' && /^[a-f0-9]{64}$/i.test(model.digest))
        return {provider,model:{name:model.name,digest:model.digest}, ...(consult === true ? {consult:true} : {})}
      break
    case 'cloud':
      if (typeof api === 'string' && Object.hasOwn(services,api) && identifier(model))
        return {provider,api:api as Api,model}
  }
}

export function readDefaultHelper() {
  try { return preference(JSON.parse(localStorage.getItem(preferenceKey) ?? 'null')) }
  catch { return undefined }
}

export const useHelpers = create<Helpers>(() => ({
  choices:{}, connections:{}, defaultHelper:readDefaultHelper(),
}))

export function saveDefaultHelper(helper?:Helper) {
  const next = preference(helper)
  if (helper && !next) return false
  try {
    if (next) localStorage.setItem(preferenceKey,JSON.stringify(next))
    else localStorage.removeItem(preferenceKey)
  } catch { return false }
  useHelpers.setState({defaultHelper:next})
  return true
}

export function supportsAssistant(model:Model, effort:string | null) {
  return effort === null ? !model.efforts.length : model.efforts.includes(effort)
}

export function useAssistant(scope:string | undefined, models:Model[]) {
  const {choices,defaultHelper,connections} = useHelpers()
  const overridden = scope !== undefined && Object.hasOwn(choices,scope)
  const choice = overridden ? choices[scope] : defaultHelper
  let helper:Helper | undefined
  if (choice?.provider === 'cloud') {
    const connection = connections[choice.api]
    if (connection?.models.includes(choice.model) && (!('connection' in choice) || choice.connection === connection.id))
      helper = {...choice,connection:connection.id}
  } else if (choice?.provider !== 'codex' || models.some(m => m.id === choice.model && supportsAssistant(m,choice.effort))) {
    helper = choice
  }
  return {choice,helper,overridden}
}

export function inheritHelper(scope:string) {
  useHelpers.setState(s => {
    const choices = {...s.choices}
    delete choices[scope]
    return {choices}
  })
}

export function helperName(helper:Preference) {
  switch (helper.provider) {
    case 'direct': return 'Pult'
    case 'ollama': return 'Ollama · ' + helper.model.name
    case 'codex': return 'Codex · ' + helper.model + (helper.effort ? ' · '+helper.effort : '')
    case 'cloud': return services[helper.api] + ' · ' + helper.model
  }
}

export function selectHelper(scope:string, helper?:Helper) {
  useHelpers.setState(s => ({ choices:{ ...s.choices, [scope]:helper } }))
}

// Store only short-lived handles in the webview. A replacement key invalidates
// every selection for the previous connection, even across project panes.
export async function connectAssistant(api:Api, key?:string, disconnect=false) {
  const connection = await invoke<Connection | null>('assistant_connection',{api,key,disconnect})
  useHelpers.setState(s => ({
    connections:{ ...s.connections, [api]:connection ?? undefined },
    choices:Object.fromEntries(Object.entries(s.choices).map(([scope,h]) =>
      [scope,h?.provider === 'cloud' && h.api === api && h.connection !== connection?.id ? undefined : h])),
  }))
}
