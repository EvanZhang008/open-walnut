import { describe, expect, it } from 'vitest'
import { sameAsk } from '../../web/src/components/org/same-ask'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString()

describe('a chat card gives way to its thread\'s words only for the same ask', () => {
  it('filed with the card\'s own turn, whatever its words are now', () => {
    expect(sameAsk({ words: 'The shed is faded.', at: at(0) }, { words: 'The paint is ready.', at: new Date(Date.parse(at(0)) + 2_000).toISOString() })).toBe(true)
  })
  it('handed over again later, opening with the same question', () => {
    expect(sameAsk({ words: '**Repaint the shed now? I would.** It is faded.', at: at(0) }, { words: 'Repaint the shed now? I would. The green paint is ready.', at: at(20) })).toBe(true)
    // The same with a full-width question mark.
    expect(sameAsk({ words: '\u4FEE\u5417\uFF1F A', at: at(0) }, { words: '\u4FEE\u5417\uFF1F B', at: at(20) })).toBe(true)
  })
  it('a later ask with other words, or of the thread it was merged into, is another ask', () => {
    expect(sameAsk({ words: 'Repaint the shed now?', at: at(0) }, { words: 'Which colour?', at: at(20) })).toBe(false)
    expect(sameAsk({ words: 'The shed is faded.', at: at(0) }, { words: 'The beds are dry.', at: at(20) })).toBe(false)
    expect(sameAsk({ words: 'The shed is faded.' }, { words: 'The beds are dry.', at: at(0) })).toBe(false)
  })
})
