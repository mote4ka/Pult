import type { Turn } from '../ipc/workspace'
import type { FilePreview } from './attachments'

type Part = { text: string, attachments: FilePreview[], after: number }

// Keep the complete question for copying and handoffs. Only split it for display.
// Older histories have no boundaries. A malformed boundary must never hide text.
export function splitTimeline(turn: Pick<Turn, 'text' | 'attachments' | 'steps' | 'timeline'>) {
  const { timeline, text, attachments = [], steps = [] } = turn
  if (!timeline?.followUps.length) return
  const { followUps, stepOffset } = timeline
  const replies: Part[] = []
  let end = text.length
  let files = attachments.length
  let next = Infinity
  for (let index = followUps.length - 1; index >= 0; index--) {
    const mark = followUps[index]!
    if (![mark.length, mark.files, mark.after, stepOffset].every(n => Number.isSafeInteger(n) && n >= 0) ||
        mark.length > end || mark.files > files || mark.after > next) return
    const start = end - mark.length
    const first = files - mark.files
    replies.push({
      text: text.slice(start, end),
      attachments: attachments.slice(first, files),
      after: Math.min(steps.length, Math.max(0, mark.after - stepOffset)),
    })
    if (mark.length && start) {
      if (start < 3 || text.slice(start - 2, start) !== '\n\n') return
      end = start - 2
    } else end = start
    files = first
    next = mark.after
  }
  return { text: text.slice(0, end), attachments: attachments.slice(0, files), replies: replies.reverse() }
}
