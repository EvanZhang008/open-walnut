/** Words above an emoji with no state (src/lib/card-receipt.ts): on no card, told once, and told apart by the lines' shape alone. Sample data. */
import { describe, expect, it } from 'vitest'
import { looseWordsIn, withoutReceiptWords } from '../../src/lib/card-receipt.js'
import { chatCardPieces } from '../../src/lib/card-chat-pieces.js'
import { readTurnBlocks } from '../../src/lib/card-turn-blocks.js'

const UP = '\u{1F44D}', A = 'th-aaaaaaaaaaaa', B = 'th-bbbbbbbbbbbb'
const OPTS = { reply: true, said: true, request: true, under: true }
const read = (text: string) => readTurnBlocks([text], OPTS)
const parts = (text: string) => read(text).reads.flatMap((r) => r.cards.map((c) => [c.thread, c.part ?? '']))

describe('words above an emoji with no state', () => {
  it.each([
    ['on a thread', `Noted.\n\n<walnut-card thread="${A}" react="${UP}"/>`, A],
    ['with no thread', `Noted.\n\n<walnut-card react="${UP}"/>`, undefined],
    ['owed', `Noted.\n\n<walnut-card thread="${A}" react="${UP}" owed="yes"/>`, A],
    ['with a latest line', `Noted.\n\n<walnut-card thread="${A}" react="${UP}" latest="Kept"/>`, A],
    ['on an opening line', `Noted.\n\n<walnut-card open="${A}" react="${UP}"/>`, A],
    ['closing a pair', `<walnut-card open="${A}"/>\nNoted.\n<walnut-card thread="${A}" react="${UP}"/>`, A],
    ['closing a pair with no thread', `<walnut-card open="${A}"/>\nNoted.\n<walnut-card react="${UP}"/>`, A],
  ])('%s: on no card, with one note and no fault', (_name, text, thread) => {
    const r = read(text), last = r.reads.at(-1)!
    expect([parts(text), last.faults, last.errors, last.notes?.map((n) => n.thread)]).toEqual([[], undefined, [], [thread]])
    expect(r.texts.join('')).not.toContain('Noted')
    expect(looseWordsIn(text)).toBe(false)
  })

  it('the emoji alone has no note, and a text with no emoji is the same text', () => {
    expect(withoutReceiptWords(`<walnut-card thread="${A}" react="${UP}"/>`).notes).toEqual([])
    const plain = `Words.\n\n<walnut-card thread="${A}" state="done"/>`
    expect(withoutReceiptWords(plain)).toEqual({ text: plain, notes: [] })
  })

  it('two in a row have one note, for the words above both', () => {
    expect(withoutReceiptWords(`Noted.\n<walnut-card thread="${A}" react="${UP}"/>\n<walnut-card thread="${B}" react="${UP}"/>`).notes).toHaveLength(1)
  })

  it('words with their own line right below the emoji are that line\'s, and so are those of a pair that goes on', () => {
    expect(parts(`Two seconds.\n<walnut-card react="${UP}"/>\n<walnut-card thread="${A}" state="done"/>`)).toEqual([[A, 'Two seconds.']])
    expect(parts(`<walnut-card open="${A}"/>\nTwo seconds.\n<walnut-card react="${UP}"/>\n<walnut-card thread="${A}" state="done"/>`)).toEqual([[A, 'Two seconds.']])
  })

  it('beside the answer of another card: that one keeps its words', () => {
    const text = `<walnut-card open="${B}"/>\nBoth load.\n<walnut-card thread="${B}" state="done"/>\n\nNoted.\n\n<walnut-card thread="${A}" react="${UP}"/>`
    expect(parts(text)).toEqual([[B, 'Both load.']])
    expect(looseWordsIn(text)).toBe(false)
  })

  it('words below it are on no line', () => {
    expect(looseWordsIn(`<walnut-card react="${UP}"/>\n\nTwo seconds.`)).toBe(true)
    expect(looseWordsIn(`Two seconds.\n<walnut-card thread="${A}" state="done"/>\n\nAnd small.`)).toBe(true)
  })

  it('the chat draws them as plain words, in no card', () => {
    for (const text of [`Noted.\n\n<walnut-card thread="${A}" react="${UP}"/>`, `<walnut-card open="${A}"/>\nNoted.\n<walnut-card thread="${A}" react="${UP}"/>`]) {
      const drawn = chatCardPieces(text)
      // None: the text is drawn as it is, its lines hidden.
      expect(JSON.stringify(drawn ?? [])).not.toContain(A)
    }
  })
})
