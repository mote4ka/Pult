import { describe, expect, it } from 'vitest'
import { route } from './routing'
import { conversation } from './client'

const fast = { name: 'qwen2.5:1.5b', digest: 'abc' }
const coding = { name: 'qwen2.5-coder:7b', digest: 'def' }
const models = [coding, fast]

describe('local routing', () => {
  it('previews the route for text, code, multi-step questions and follow-ups', () => {
    expect(route(models, '', 'Привет').model).toBe(fast)
    for (const text of ['напиши функцию', 'Что такое Rust?', 'a'.repeat(1200), 'Докажи теорему', '1. a\n2. b\n3. c']) {
      expect(route(models, '', text).model).toBe(coding)
    }
    expect(route(models, '', 'продолжи', coding).model).toBe(coding)
    expect(route(models, fast.name, 'fn test()').model).toBe(fast)
    expect(route([fast], coding.name, 'тест').model).toBeUndefined()
    expect(route([], '', 'Привет').model).toBeUndefined()
  })
  it('only carries contiguous context from the same model digest', () => {
    const row = { model: fast, text: 'first', answer: 'last' }
    expect(conversation([row], fast, 'next')).toHaveLength(3)
    expect(conversation([row], { ...fast, digest: 'new' }, 'next')).toHaveLength(1)
    expect(conversation([row, { ...row, model: coding }], fast, 'next')).toHaveLength(1)
  })
})
