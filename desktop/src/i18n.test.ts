import { expect, it, vi } from 'vitest'
import { initializeLanguage, locale, quotaText, resolveLocale, setLanguage, statusText, stepText, tr } from './i18n'
import { messages } from './messages'
import { chatMessages } from './chatMessages'
import { until } from './state/workspace'

it('resolves system locales, including Linux locale names and regional variants', () => {
  for (const tag of ['ru', 'ru_KZ.UTF-8', 'RU-RU']) expect(resolveLocale(tag)).toBe('ru')
  for (const tag of ['zh', 'zh-Hans', 'zh-TW']) expect(resolveLocale(tag)).toBe('zh-CN')
  for (const tag of ['de', 'en-AU', 'constructor', '']) expect(resolveLocale(tag)).toBe('en')
})

it('follows the OS by default and respects a saved override until it is cleared', async () => {
  localStorage.clear()
  vi.resetModules()
  const fresh = await import('./i18n')
  const native = vi.fn(async () => 'zh-Hans')
  await fresh.initializeLanguage(native)
  expect(native).toHaveBeenLastCalledWith('system')
  expect(fresh.locale).toBe('zh-CN')
  fresh.setLanguage('ru')
  expect(localStorage.getItem('pult.language')).toBe('ru')
  vi.resetModules()
  const reopened = await import('./i18n')
  await reopened.initializeLanguage(native)
  expect(reopened.locale).toBe('ru')
  reopened.setLanguage('system')
  expect(localStorage.getItem('pult.language')).toBeNull()
  expect(reopened.locale).toBe('zh-CN')
})

it('formats application-owned strings and preserves arbitrary text and path segments', async () => {
  await initializeLanguage(async () => 'ja-JP')
  setLanguage('system')
  expect(locale).toBe('en')
  expect(statusText('Запрос остановлен.')).toBe('Request stopped.')
  expect(statusText('different error')).toBe('different error')
  expect(stepText('Чтение · Неделя/Проект')).toBe('Read · Неделя/Проект')
  expect(quotaText('5 ч · осталось 20%')).toBe('5 h · remaining 20%')
  expect(quotaText('Неделя · лимит исчерпан')).toBe('Week · quota exhausted')
  expect(tr('You: {0}\nReply: {1}', '雪 {1}', 'тест')).toBe('You: 雪 {1}\nReply: тест')
  const date = new Date(2026, 2, 1)
  expect(until('2026-03-03', date)).toBe('In 2 days')
  setLanguage('zh-CN')
  expect(until('2026-03-03', date)).toMatch(/2\s*天后/)
  expect(quotaText('Лимит восстановлен · Неделя')).toBe('额度已恢复 · 每周')
  expect(stepText('Запись · notes.txt')).toBe('写入 · notes.txt')
})

it('keeps every translation nonempty with all substitution slots', () => {
  const slots = (text: string) => text.match(/\{\d+\}/g)?.sort() ?? []
  for (const [source, translations] of Object.entries({ ...messages, ...chatMessages })) {
    for (const value of translations) {
      expect(value.trim(), source).not.toBe('')
      expect(slots(value), source).toEqual(slots(source))
    }
  }
})
