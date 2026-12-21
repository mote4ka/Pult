import { beforeEach, expect, it } from 'vitest'
import type { Profile } from '../ipc/workspace'
import { QuotaJournal } from '../features/quotaJournal'
import { checkReminders as check, readSettings } from '../features/Preferences'
import type { Status } from '../features/Usage'
import { age, clockChanged, expired, localTime } from './daily'

const now = new Date(2026, 11, 30, 12)
const seconds = Math.floor(+now / 1000)
const profile: Profile = {id:'test', name:'Work', provider:'codex', enabled:true, eventKind:null, eventDate:null}
function sample(left: number, reset: number | null = seconds + 60): Status {
  return { identity:'opaque-id', user:'person@example.org', version:'1', plan:'Pro', space:'', login:null,
    reason:'', ready:left > 0, models:[], checkedAt:seconds, windows:[{label:'5 ч', left, reset}] }
}
let journal: QuotaJournal
beforeEach(() => { localStorage.clear(); journal = new QuotaJournal() })
function checkReminders(p: Profile, a: Status | undefined, date: Date, options: ReturnType<typeof readSettings>) {
  return check(p, a, date, options, journal)
}

it('deduplicates quota alerts by identity and period, and requires confirmed recovery', () => {
  const run = (status: Status | undefined) => checkReminders(profile, status, now, readSettings()).map(n => n.kind)
  expect(run(sample(20))).toEqual(['warning'])
  expect(run(sample(18))).toEqual([])
  expect(run(sample(5))).toEqual(['critical'])
  expect(run(sample(0))).toEqual(['exhausted'])
  expect(run(sample(0))).toEqual([])
  expect(run(undefined)).toEqual([])
  expect(run(sample(80, seconds))).toEqual([])
  expect(run({ ...sample(80), stale:true })).toEqual([])
  expect(run(sample(80, seconds+200))).toEqual(['recovery'])
  expect(run(sample(80, seconds+200))).toEqual([])
  expect(run(sample(17, seconds+200))).toEqual(['warning'])
  expect(run({...sample(16, seconds+200), identity:'second'})).toEqual(['warning'])
  expect(JSON.stringify(localStorage)).not.toContain('example.org')
})

it('handles unknown reset times, disabled reminders, profiles and manual subscription dates', () => {
  const dated: Profile = { ...profile, eventDate:'2027-01-02', eventKind:'renewal' }
  const opts = readSettings()
  expect(checkReminders({...dated,enabled:false},sample(0),now,opts)).toHaveLength(0)
  expect(checkReminders(dated, sample(10), now, {...opts,warning:false,subscription:false})).toHaveLength(0)
  expect(checkReminders(dated,sample(4,null),now,opts).map(n => n.kind)).toEqual(['subscription','critical'])
  expect(checkReminders(dated,sample(3,null),now,opts)).toHaveLength(0)
  expect(checkReminders(dated,sample(92,null),now,opts)).toHaveLength(0)
  expect(checkReminders(dated,sample(19,null),now,opts)).toHaveLength(1)
  expect(checkReminders({...dated,eventDate:'2026-12-29'},undefined,now,opts)).toHaveLength(0)
})

it('detects day and zone transitions and elapsed reset deadlines', () => {
  const t = localTime(new Date(2026,11,30,23,59,50))
  expect(clockChanged(t,localTime(new Date(+t.date+5000)))).toBe(false)
  expect(clockChanged(t,localTime(new Date(+t.date+15000)))).toBe(true)
  expect(clockChanged(t,{...t,zone:'changed'})).toBe(true)
  expect(clockChanged(t,{...t,offset:t.offset+60})).toBe(true)
  expect(expired(sample(80),seconds+59)).toBe(false)
  expect(expired(sample(80),seconds+60)).toBe(true)
  expect(age(seconds,seconds+180)).toBe('3 мин назад')
})
