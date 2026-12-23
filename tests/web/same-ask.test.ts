import { describe, expect, it } from 'vitest'
import { sameAsk } from '../../web/src/components/org/same-ask'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString()

describe('a chat card gives way to its thread\'s words only for the same ask', () => {
  it('filed with the card\'s own turn, whatever its words are now', () => {
    expect(sameAsk({ words: 'The roof leaks.', at: at(0) }, { words: 'A roofer can come.', at: new Date(Date.parse(at(0)) + 2_000).toISOString() })).toBe(true)
  })
  it('handed to him again later, opening with the same question', () => {
    expect(sameAsk({ words: '**Mend the roof now? I would.** It leaks.', at: at(0) }, { words: 'Mend the roof now? I would. A roofer is free on Monday.', at: at(20) })).toBe(true)
    // The same with a full-width question mark.
    expect(sameAsk({ words: '\u4FEE\u5417\uFF1F A', at: at(0) }, { words: '\u4FEE\u5417\uFF1F B', at: at(20) })).toBe(true)
  })
  it('a later ask with other words, or of the thread it was merged into, is another ask', () => {
    expect(sameAsk({ words: 'Mend the roof now?', at: at(0) }, { words: 'Which roofer?', at: at(20) })).toBe(false)
    expect(sameAsk({ words: 'The roof leaks.', at: at(0) }, { words: 'The gutter hangs.', at: at(20) })).toBe(false)
    expect(sameAsk({ words: 'The roof leaks.' }, { words: 'The gutter hangs.', at: at(0) })).toBe(false)
  })
})
