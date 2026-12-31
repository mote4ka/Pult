import { tr } from '../i18n'
import type { MemoryDraft } from './Memory'
import { possibleSecret } from './transfer'

export type SummarySource = {
  name: string, note: string, entries: string[],
  chats: { title: string, goal: string, decisions: string, next: string, answers: string[] }[]
}
export type FilledDraft = { draft: MemoryDraft, next: string, omitted: boolean }

// Prefer complete sentences and never split a surrogate pair at a field boundary.
function excerpt(value: string, limit: number) {
  if (value.length <= limit) return value
  const part = value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '')
  const end = Math.max(...['. ', '! ', '? ', '。', '\n'].map(mark => part.lastIndexOf(mark)))
  return (end > limit / 2 ? part.slice(0, end + 1) : part).trimEnd() + '…'
}

// Long answers often end with test results or caveats. Keep the opening and
// conclusion, and prefer lines about decisions and checks in between.
function highlights(text: string, limit: number) {
  if (text.length <= limit) return text
  const sentences = text.replace(/([.!?。！？])\s+/gu, '$1\n').split(/\n+/).filter(Boolean)
  const first = sentences.shift()!
  const tail = sentences.pop() || first
  const size = Math.floor(limit * 0.32)
  const closing = tail.length > size ? '…' + tail.slice(-size).replace(/^[\uDC00-\uDFFF]/, '') : tail
  const lines = [excerpt(first, size)]
  let left = limit - lines[0]!.length - closing.length - 2
  for (const sentence of sentences.reverse()) {
    if (left < 60) break
    if (!/решени|готов|исправ|добав|реализ|провер|тест|ошиб|блокир|fix|implement|test|pass|fail|block|完成|修复|测试|失败/i.test(sentence)) continue
    const line = excerpt(sentence, left)
    lines.splice(1, 0, line)
    left -= line.length + 1
  }
  return [...lines, closing].join('\n')
}

const stepHeading = /^(?:следующий шаг|следующие шаги|дальше|next steps?|下一步)(?:\s*[:：—–-]\s*|$)(.*)$/i

// A selected passage is already curated. Preserve its code, whitespace and
// conclusion. Split only an unambiguous final section outside fenced code.
export function separateNextStep(text: string) {
  const lines = text.split(/\r?\n/)
  let fence = '', split = -1, start = ''
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    const marker = /^(?:\x60{3,}|~{3,})/.exec(line)?.[0]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    if (fence) continue
    const step = stepHeading.exec(line.replace(/^#{1,6}\s+/, '').replace(/^\*\*(.+?)\*\*/, '$1'))
    if (step) {
      if (split !== -1) return
      split = index
      start = step[1] ?? ''
    } else if (split !== -1 && /^#{1,6}\s/.test(line)) return
  }
  if (split < 1) return
  const decision = lines.slice(0, split).join('\n').trim()
  const next = [start, ...lines.slice(split + 1)].join('\n').trim()
  if (decision && next && next.length <= 8000) return { decision, next }
}

// Extract only an explicit next step. Older replies must not resurrect
// instructions that may already have been completed.
function sections(text: string) {
  const body: string[] = [], steps: string[] = []
  let fence = '', inSteps = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const marker = /^(?:\x60{3,}|~{3,})/.exec(line)?.[0]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    if (!line || fence) continue
    const plain = line.replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '')
    const step = stepHeading.exec(plain)
    if (step) {
      inSteps = true
      if (step[1]) steps.push(step[1])
      continue
    }
    if (/^#{1,6}\s/.test(line)) inSteps = false
    if (inSteps) steps.push(plain)
    else body.push(plain)
  }
  return { body: body.join('\n'), next: steps.join('\n') }
}

export function memoryDraft(source: SummarySource, single: boolean): FilledDraft {
  let omitted = false
  const safe = (text: string) => {
    if (!possibleSecret.test(text) && !text.includes('\0')) return text.trim()
    omitted = true
    return ''
  }
  const project = safe(source.name)
  const lines = new Set<string>()
  const steps = new Set<string>()
  const add = (text: string, size: number) => {
    if (text) lines.add(excerpt(text, size))
  }
  let suggested = ''
  if (!single) {
    add(safe(source.note), 700)
    for (const [index, entry] of source.entries.entries()) {
      const summary = sections(safe(entry))
      add(summary.body, 400)
      if (!index) suggested = summary.next
    }
  }
  for (const chat of source.chats) {
    const goal = safe(chat.goal), decisions = safe(chat.decisions)
    const answers = chat.answers.map(text => sections(safe(text)))
    const next = safe(chat.next) || answers[0]?.next
    const title = safe(chat.title)
    const parts = [
      goal && tr('Goal') + ' · ' + excerpt(goal, single ? 700 : 200),
      decisions && excerpt(decisions, single ? 1300 : 350),
      ...answers.map(a => highlights(a.body, single ? 950 : 500)).reverse(),
    ].filter(Boolean)
    const prefix = !single && title ? excerpt(title, 70) + ' · ' : ''
    if (parts.length) lines.add(prefix + [...new Set(parts)].join('\n'))
    if (next) steps.add(prefix + excerpt(next, single ? 1400 : 320))
  }
  const label = single ? [project, safe(source.chats[0]?.title ?? '') || tr('New chat')].filter(Boolean).join(' / ') : project
  const draft = {
    decision: excerpt([...lines].join('\n\n'), 6400),
    source: excerpt([(single ? tr('Chat') : tr('Project')), label].filter(Boolean).join(' · '), 300),
    author: 'Pult',
  }
  return { draft, next: excerpt([...steps].join('\n') || suggested, 1450), omitted }
}
