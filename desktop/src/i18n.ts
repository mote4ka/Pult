import { useSyncExternalStore } from 'react'
import { messages as baseMessages } from './messages'
import { chatMessages } from './chatMessages'

const messages = { ...baseMessages, ...chatMessages }

export type MessageKey = keyof typeof messages
export const languages = { en: 'English', ru: 'Русский', 'zh-CN': '简体中文' }
type Locale = keyof typeof languages
type Preference = Locale | 'system'
const key = 'pult.language'

export function resolveLocale(tag: string): Locale {
  const language = tag.split(/[-_.@]/, 1)[0]?.toLowerCase()
  return language === 'zh' ? 'zh-CN' : language === 'ru' ? 'ru' : 'en'
}
function preference(value: string | null): Preference {
  return value && Object.hasOwn(languages, value) ? value as Locale : 'system'
}

let system = resolveLocale(navigator.language)
let selection = preference(localStorage.getItem(key))
export let locale = selection === 'system' ? system : selection
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
export function useLanguage() {
  useSyncExternalStore(subscribe, () => selection + ':' + locale)
  return { selection, system }
}

function apply(value: Preference) {
  selection = value
  locale = value === 'system' ? system : value
  document.documentElement.lang = locale
  for (const notify of listeners) notify()
}

let syncNative: (value: Preference) => Promise<string> = async () => navigator.language
let revision = 0

async function syncSystemLanguage() {
  const request = ++revision
  const tag = await syncNative(selection).catch(() => navigator.language)
  if (request === revision) {
    system = resolveLocale(tag)
    apply(selection)
  }
}

// Resolve the OS locale before the first database open creates the starter project.
export async function initializeLanguage(native?: typeof syncNative) {
  if (native) syncNative = native
  await syncSystemLanguage()
  window.addEventListener('languagechange', syncSystemLanguage)
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      apply(preference(localStorage.getItem(key)))
      void syncSystemLanguage()
    }
  })
}

export function setLanguage(value: string) {
  const next = preference(value)
  if (next === 'system') localStorage.removeItem(key)
  else localStorage.setItem(key, next)
  apply(next)
  void syncSystemLanguage()
}

export function tr(id: MessageKey, ...args: (string | number)[]): string {
  const template = locale === 'en' ? id : messages[id][locale === 'ru' ? 0 : 1]
  return args.length ? template.replace(/\{(\d+)\}/g, (_, i) => String(args[+i])) : template
}

// Match only application-owned status strings, including older SQLite history.
// Chat text, profile names, project titles and file paths never go through this lookup.
const backend = new Map((Object.keys(messages) as MessageKey[]).map(id => [messages[id][0] as string, id]))
export function statusText(value: string) {
  const id = backend.get(value)
  return id ? tr(id) : Object.hasOwn(chatMessages, value) ? tr(value as MessageKey) : value
}

export function quotaText(value: string) {
  // The quota journal uses stable provider labels for threshold deduplication.
  return value.replace(/ · возможное исчерпание в течение часа|Лимит восстановлен · | · лимит исчерпан| · осталось | \(досрочно\)|Неделя|Основной|Второй|\d+ (?:ч|мин)/g, part => {
    const duration = /^(\d+) (ч|мин)$/.exec(part)
    return duration ? tr(duration[2] === 'ч' ? '{0} h' : '{0} min', duration[1]!) : statusText(part)
  })
}

export function stepText(value: string) {
  const step = /^(Чтение|Обзор|Запись|Файл) · (.*)$/.exec(value)
  if (!step) return value
  const action = statusText(step[1]!)
  return step[2] === 'не выполнено' ? tr('{0} · failed', action) : action + ' · ' + step[2]
}
