// Native code accepts only service IDs. No project or browser state enters a URL.
export const sites = {
  codex: 'Codex Web',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  kimi: 'Kimi',
}
export type Site = keyof typeof sites
export type Selection = { service: Site, slot: number }

const key = (project: string) => 'pult.web.' + project
const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= 9

export function remembered(project: string, fallback = 1): Selection {
  try {
    const value = JSON.parse(localStorage.getItem(key(project)) || 'null')
    if (value && typeof value.service === 'string' && Object.hasOwn(sites,value.service) && valid(value.slot)) {
      return {service: value.service, slot: value.slot}
    }
  } catch { /* Ignore corrupt or unavailable preferences. */ }
  return {service:'codex', slot:valid(fallback) ? fallback : 1}
}

export function remember(project: string, {service,slot}: Selection) {
  try { localStorage.setItem(key(project), JSON.stringify({service,slot})) }
  catch { /* The active session is still usable. */ }
}
