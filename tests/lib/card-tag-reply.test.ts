/**
 * The card line reader with threads_reply_is_card on (src/lib/card-tag.ts, CardReadOptions `reply`):
 * a line is read wherever it stands, each carries its part of the reply, and `latest` is an
 * attribute. Off: every reply reads as before, byte for byte. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { readCardTags } from '../../src/lib/card-tag.js'

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const TABLE = '| Case | Height |\n|---|---|\n| Deer | 2 m |\n| Rabbits | 1 m |'

describe('reading a reply as its cards', () => {
  it('one line at the end: its part is the whole reply above it, a table included', () => {
    const reply = `The fence height by case:\n\n${TABLE}\n\n<walnut-card thread="${A}" state="answered" latest="Result: 2 m for deer"/>`
    const read = readCardTags(reply, { reply: true })
    expect(read.errors).toEqual([])
    expect(read.cards).toEqual([{ thread: A, state: 'answered', latest: 'Result: 2 m for deer', part: `The fence height by case:\n\n${TABLE}` }])
  })

  it('two parts with a line under each: each thread gets its own part, a line further up is read', () => {
    const fence = ['Fence: two metres.', ...Array.from({ length: 6 }, (_, i) => `Detail ${i + 1} on the fence.`)].join('\n')
    const reply = `${fence}\n<walnut-card thread="${A}" state="answered"/>\n\nSeeds: Larch Seeds delivers Friday.\n<walnut-card thread="${B}" state="working"/>`
    const read = readCardTags(reply, { reply: true })
    expect(read.errors).toEqual([])
    expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, fence], [B, 'Seeds: Larch Seeds delivers Friday.']])
  })

  it('lines with nothing between them share the part above the first of them', () => {
    const reply = `Both are done: the fence and the gate.\n<walnut-card thread="${A}" state="done"/>\n<walnut-card thread="${B}" state="answered"/>`
    expect(readCardTags(reply, { reply: true }).cards.map((c) => c.part)).toEqual(['Both are done: the fence and the gate.', 'Both are done: the fence and the gate.'])
  })

  it('a reply made of lines only has an empty part', () => {
    expect(readCardTags(`<walnut-card thread="${A}" state="answered" summary="Two metres."/>`, { reply: true }).cards[0].part).toBe('')
  })

  it('off: a line further up is misplaced, latest is no attribute and is left out, and no part is read', () => {
    const up = `Fence: two metres.\n<walnut-card thread="${A}" state="answered"/>\n${['one', 'two', 'three', 'four'].map((w) => `Line ${w}.`).join('\n')}`
    expect(readCardTags(up).errors).toEqual([`the card line for ${A} is not among the reply's last lines: move it to the end`])
    const latest = readCardTags(`Done.\n<walnut-card thread="${A}" state="answered" latest="Result"/>`)
    expect([latest.cards, latest.errors]).toEqual([[{ thread: A, state: 'answered' }], []])
    expect(latest.left?.map((x) => x.error)).toEqual([expect.stringMatching(new RegExp(`^${A}: "latest" is no attribute of a card line \\(thread, state, needs, until, title, summary, merge, seen, ask, options, kind, why, since, decision, covers, supersedes, words, apart, react, owed\\)$`))])
    expect(readCardTags(`Done.\n<walnut-card thread="${A}" state="answered"/>`).cards).toEqual([{ thread: A, state: 'answered' }])
  })

  it('the text he reads drops every line wherever it stands, on and off', () => {
    const reply = `Fence: two metres.\n<walnut-card thread="${A}" state="answered"/>\n\nSeeds: Friday.\n<walnut-card thread="${B}" state="working"/>`
    expect(readCardTags(reply, { reply: true }).text).toBe('Fence: two metres.\n\nSeeds: Friday.')
    expect(readCardTags(reply).text).toBe('Fence: two metres.\n\nSeeds: Friday.')
  })
})
