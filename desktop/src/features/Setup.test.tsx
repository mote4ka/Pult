import { describe, expect, it } from 'vitest'
import { shouldOfferReauthentication, type Status } from './Usage'

describe('profile reauthentication', () => {
  const failed: Status = {
    reason: 'Codex could not check the account. Refresh and try again.', ready: false, inspectionFailed: true,
    login: null, identity: '', user: '', version: '', space: '', plan: '', windows: [], models: [], checkedAt: 0,
  }
  it('distinguishes an account check failure from quota, connectivity and stale data', () => {
    expect(shouldOfferReauthentication(failed)).toBe(true)
    for (const reason of ['', 'Лимит подписки исчерпан или расход остановлен.', 'Не удалось подтвердить остаток подписки. Обновите данные.', 'Offline']) {
      expect(shouldOfferReauthentication({ ...failed, reason })).toBe(false)
    }
    for (const override of [{ stale: true }, { ready: true }, { login: 'codex login' }, { missingCli: true },
      { windows: [{ label: 'Неделя', left: 0, reset: null }] }]) {
      expect(shouldOfferReauthentication({ ...failed, ...override })).toBe(false)
    }
    expect(shouldOfferReauthentication(undefined)).toBe(false)
  })
})
