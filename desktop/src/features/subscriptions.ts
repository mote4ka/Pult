import type { Profile } from '../ipc/workspace'
import { daysLeft } from '../state/workspace'

export const currencies = ['USD', 'EUR', 'RUB', 'CNY', 'GBP', 'KZT', 'TRY', 'INR', 'BRL', 'CAD', 'AUD']
export type Fee = { currency: string, cents: number }
export type Fees = Map<string, Fee>

// User-entered monthly estimates. No conversion between currencies.
export function parseFee(amount: string, currency: string): Fee | undefined {
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(amount.trim())
  if (!match || !currencies.includes(currency)) return
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return { currency, cents }
}

export function readFees(key: string): Fees {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '[]')
    const fees: Fees = new Map()
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!Array.isArray(item)) continue
        const [id, fee] = item
        if (typeof id === 'string' && currencies.includes(fee?.currency) &&
            Number.isSafeInteger(fee.cents) && fee.cents >= 0 && fee.cents < 1e11) fees.set(id, fee)
      }
    }
    return fees
  } catch { return new Map() }
}

export function monthlyTotals(profiles: Profile[], fees: Fees, now: Date) {
  const sums = new Map<string, number>()
  for (const p of profiles) {
    const fee = fees.get(p.id)
    if (!fee || (p.eventKind === 'end' && p.eventDate && daysLeft(p.eventDate, now) < 0)) continue
    sums.set(fee.currency, (sums.get(fee.currency) ?? 0) + fee.cents)
  }
  return [...sums].sort(([a], [b]) => a.localeCompare(b))
}
