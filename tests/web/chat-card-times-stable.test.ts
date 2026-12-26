/**
 * The chat's card times (ChatCardTimesContext) reach every card of the chat, and the chat's rows are
 * made again on each history read, each translation and each streamed chunk held for its language.
 * A new map for rows that say the same draws every card again: with 100 cards, hundreds of draws
 * where there was about one (2026-12-13 review). The rule is the one reply-host-stable.test.ts names
 * for the reply host: a value given to every row is the same object until what it says changes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cardTimesKept } from '../../web/src/components/sessions/chat-card-reply-model'

const rowsOf = () => [
  { role: 'user', timestamp: '2026-12-12T09:00:00.000Z' },
  { role: 'assistant', timestamp: '2026-12-12T09:05:00.000Z', thread: { id: 'th-00000000ab01' } },
  { role: 'assistant', timestamp: '2026-12-12T09:06:00.000Z', wrote: [{ id: 'th-00000000ab01' }, { id: 'th-00000000ab02' }] },
]

describe('the chat\'s card times given to every card', () => {
  it('stay the same object when the chat\'s rows are made again with the same cards', () => {
    const first = cardTimesKept(null, rowsOf())
    // Rows made again (a history read, a translation): new objects, the same cards.
    expect(cardTimesKept(first, rowsOf().map((r) => ({ ...r })))).toBe(first)
    // A row of his, or a row naming no thread, adds no card.
    expect(cardTimesKept(first, [...rowsOf(), { role: 'user', timestamp: '2026-12-12T09:07:00.000Z', thread: { id: 'th-00000000ab01' } }])).toBe(first)
  })

  it('are a new object when a thread\'s cards change', () => {
    const first = cardTimesKept(null, rowsOf())
    const more = cardTimesKept(first, [...rowsOf(), { role: 'assistant', timestamp: '2026-12-12T09:09:00.000Z', thread: { id: 'th-00000000ab02' } }])
    expect(more).not.toBe(first)
    expect(more.get('th-00000000ab02')).toEqual([Date.parse('2026-12-12T09:06:00.000Z'), Date.parse('2026-12-12T09:09:00.000Z')])
    const fewer = cardTimesKept(first, rowsOf().slice(0, 2))
    expect(fewer).not.toBe(first)
  })

  it('the chat history gives the cards the kept value, never a map made fresh per change of its rows', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(src).toMatch(/<ChatCardTimesContext\.Provider value=\{cardTimes\}>/)
    expect(src).toMatch(/const cardTimes = useMemo\(\(\) => \(cardTimesRef\.current = cardTimesKept\(cardTimesRef\.current, messages\)\), \[messages\]\);/)
    expect(src).not.toMatch(/cardTimesOf\(/)
  })

  it('and where his words stand among them: the kept value, read in the chat\'s own order, its live end too', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(src).toMatch(/<ChatOwnWordsContext\.Provider value=\{ownWords\}>/)
    expect(src).toMatch(/const savedSaid = useMemo\(\(\) => chatSaidOf\(messages\), \[messages\]\);/)
    expect(src).toMatch(/const ownWords = ownWordsRef\.current = chatSaidKept\(ownWordsRef\.current, savedSaid, liveEnd\);/)
    expect(src).toMatch(/const liveEnd = buildTimeline\(/)
  })
})
