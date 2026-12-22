import { expect, it } from 'vitest'
import { splitTimeline } from './timeline'

it('separates confirmed additions at the saved boundaries without changing the source text', () => {
  const turn = {
    text: 'first\n\npart\n\n📝\n\nmore',
    steps: ['earlier', 'later'],
    attachments: [{ name: 'first.txt' }, { name: 'second.pdf' }, { name: 'third.png' }],
    timeline: { stepOffset: 100, followUps: [
      { after: 12, length: 2, files: 1 },
      { after: 101, length: 0, files: 1 },
      { after: 101, length: 4, files: 0 },
    ] },
  }
  expect(splitTimeline(turn)).toEqual({
    text: 'first\n\npart', attachments: [{ name: 'first.txt' }],
    replies: [
      { after: 0, text: '📝', attachments: [{ name: 'second.pdf' }] },
      { after: 1, text: '', attachments: [{ name: 'third.png' }] },
      { after: 1, text: 'more', attachments: [] },
    ],
  })
  expect(turn.text).toBe('first\n\npart\n\n📝\n\nmore')
})

it('allows an attachment-only first message and a missing activity log after a crash', () => {
  const timeline = { stepOffset: 0, followUps: [{ after: 8, length: 4, files: 0 }] }
  expect(splitTimeline({ text: 'next', timeline, attachments: [{ name: 'a.png' }] })).toEqual({
    text: '', attachments: [{ name: 'a.png' }], replies: [{ after: 0, text: 'next', attachments: [] }],
  })
})

it('never guesses boundaries for old or inconsistent history', () => {
  expect(splitTimeline({ text: 'one\n\ntwo' })).toBeUndefined()
  for (const mark of [
    { after: 0, length: 20, files: 0 },
    { after: 0, length: 2, files: 0 },
    { after: 0, length: 3, files: 1 },
    { after: -1, length: 3, files: 0 },
  ]) {
    expect(splitTimeline({ text: 'one\n\ntwo', timeline: { stepOffset: 0, followUps: [mark] } })).toBeUndefined()
  }
})
