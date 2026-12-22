// Keep in sync with context.rs. The smaller budget is always opt-in.
export const MAX_SHARED_CHARS = 512_000
export const COMPACT_CHARS = 24_000

// Estimate the extra input added by Request::prompt in chat.rs. This is a
// preview, never a quota or a substitute for the token usage reported by Codex.
export function estimateSharedTokens(context: string): number {
  if (!context.trim()) return 0
  const prompt = 'User-approved background (quoted JSON):\n' +
    JSON.stringify(context) + '\n\nUser message:\n'
  let estimate = 0
  for (const char of prompt) {
    const cp = char.codePointAt(0)!
    if (cp <= 127) estimate += /[a-zA-Z0-9 ]/.test(char) ? 0.25 : 0.5
    else if (cp < 0x530) estimate += 0.4
    else if (cp > 0xffff) estimate += 2
    else estimate += 1
  }
  return Math.ceil(estimate)
}

export interface Exchange {
  id: number
  text: string
  answer: string
}

export interface SharedSource {
  id: number
  shortened: boolean
}

export interface ContextInfo {
  turns: number[]
  shared: SharedSource[]
  window: [number, number] | null
}

type Render = (row: Exchange) => string
type Part = { id: number, text: string, shortened: boolean }

// Keep both ends of a long question or answer. Do not cut an emoji in half.
function excerpt(text: string, size: number) {
  if (text.length <= size) return text
  const gap = ' […] '
  const space = Math.max(0, size - gap.length)
  const left = Math.ceil(space / 2)
  const right = text.length - Math.floor(space / 2)
  return text.slice(0, left).replace(/[\uD800-\uDBFF]$/, '') + gap +
    text.slice(right).replace(/^[\uDC00-\uDFFF]/, '')
}

function compact(row: Exchange, render: Render, budget: number): string {
  const available = budget - render({ ...row, text: '', answer: '' }).length
  if (available < 48) return ''
  const question = Math.min(row.text.length,
    Math.max(Math.floor(available / 3), available - row.answer.length))
  const text = excerpt(row.text, question)
  return render({ ...row, text, answer: excerpt(row.answer, available - text.length) })
}

// Reserve roughly a third for older exchanges when the entire selection won't fit.
// All sizes use UTF-16 units, the same limit as the Rust request validator.
export function planContext(rows: Exchange[], render: Render, limit: number, shorten: boolean) {
  const budget = Math.max(0, limit)
  const parts: Part[] = []
  let used = 0
  let index = rows.length - 1
  for (; index >= 0; index--) {
    const row = rows[index]!
    const text = render(row)
    const cost = text.length + (parts.length ? 2 : 0)
    if (shorten && used + cost > budget) break
    parts.push({ id: row.id, text, shortened: false })
    used += cost
  }
  if (index >= 0) {
    while (used > budget * 2 / 3 && parts.length) {
      used -= parts.pop()!.text.length + (parts.length ? 2 : 0)
      index++
    }
    for (; index >= 0; index--) {
      const row = rows[index]!
      const remaining = budget - used - (parts.length ? 2 : 0)
      if (remaining <= 0) break
      const share = Math.max(320, Math.floor(remaining / (index + 1)))
      const size = Math.min(remaining, parts.length ? share : Math.max(share, Math.floor(remaining / 2)))
      const full = render(row)
      const text = full.length <= size ? full : compact(row, render, size)
      if (!text || text.length > remaining) break
      used += text.length + (parts.length ? 2 : 0)
      parts.push({ id: row.id, text, shortened: text !== full })
    }
  }
  parts.reverse()
  return {
    text: parts.map(item => item.text).join('\n\n'),
    sources: parts.map(({ id, shortened }) => ({ id, shortened })),
    omitted: rows.length - parts.length,
    shortened: parts.filter(item => item.shortened).length,
  }
}

export function sharedSources(sources: SharedSource[] = []) {
  const included = new Map<number, boolean>()
  for (const item of sources) {
    if (included.get(item.id) !== false) included.set(item.id, item.shortened)
  }
  return included
}

// Pair only the visible local text. Image paths and file content never enter a handoff.
export function localExchanges(messages: { user: boolean, text: string }[]): Exchange[] {
  const result: Exchange[] = []
  let pending: Exchange | undefined
  for (const message of messages) {
    if (!message.text.trim()) continue
    if (message.user || !pending) {
      pending = { id: result.length + 1, text: message.user ? message.text : '', answer: '' }
      result.push(pending)
    }
    if (!message.user) {
      pending.answer = pending.answer ? pending.answer + '\n\n' + message.text : message.text
    }
  }
  return result
}
