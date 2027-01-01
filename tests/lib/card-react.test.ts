/** The emoji a card line puts on his message (src/lib/card-react.ts): read with or without a thread, never a word of the reply. Invented data. */
import { describe, expect, it } from 'vitest'
import { readCardTags, stripCardTags } from '../../src/lib/card-tag.js'
import { isCardOnlyReply } from '../../src/lib/card-only-reply.js'
import { isOneEmoji } from '../../src/lib/card-react.js'
import { reactsOnly } from '../../src/core/org/message-reactions.js'

const UP = '\u{1F44D}'
const TH = 'th-aaaaaaaaaaaa'
const OPTS = { reply: true, said: true, request: true, under: true }

describe('an emoji on a card line', () => {
  it.each([UP, '\u2705', '\u{1F44D}\u{1F3FD}', '\u2764\ufe0f', '\u{1F469}\u200d\u{1F4BB}', '\u{1F1EB}\u{1F1F7}'])('%s is one emoji', (e) => { expect(isOneEmoji(e)).toBe(true) })
  it.each(['ok', '', `${UP}${UP}`, `${UP} done`, '7', '<b>'])('"%s" is none', (e) => { expect(isOneEmoji(e)).toBe(false) })

  it('alone, with no thread: a reply of that line alone, no card, no error, nothing on the screen', () => {
    const text = `<walnut-card react="${UP}"/>`
    const r = readCardTags(text, OPTS)
    expect([r.reacts, r.cards, r.errors, r.unnamed, r.text]).toEqual([[{ emoji: UP, receipt: true }], [], [], [], ''])
    expect(isCardOnlyReply(text)).toBe(true)
    expect(stripCardTags(text)).toBe('')
    expect(reactsOnly(text)).toBe(true)
  })

  it('beside a state line: the state is read as it was, the emoji beside it, and wip says the work goes on', () => {
    const r = readCardTags(`<walnut-card thread="${TH}" state="wip" react="${UP}" owed="yes" latest="Ordering the seeds"/>`, OPTS)
    expect(r.errors).toEqual([])
    expect(r.cards).toMatchObject([{ thread: TH, state: 'working', latest: 'Ordering the seeds' }])
    expect(r.reacts).toEqual([{ emoji: UP, thread: TH, open: true }])
    // Where the matter stands says nothing of his message: only owed="yes" keeps it waiting.
    for (const state of ['wip', 'snoozed', 'done']) expect(readCardTags(`<walnut-card thread="${TH}" state="${state}" react="${UP}" latest="The bed waits for the soil"/>`, OPTS).reacts, state).toEqual([{ emoji: UP, thread: TH }])
    expect(readCardTags(`<walnut-card react="${UP}" owed="yes"/>`, OPTS)).toMatchObject({ cards: [], reacts: [{ emoji: UP, open: true }] })
    // The matter it is for, by its number, and never the number of one message.
    expect(readCardTags(`<walnut-card thread="${TH}" react="${UP}" request="#57"/>`, OPTS)).toMatchObject({ cards: [], reacts: [{ emoji: UP, thread: TH, request: 57 }] })
    // His messages by id: the emoji is said of each of them, and the tag is no card line either.
    expect(readCardTags(`<walnut-card thread="${TH}" react="${UP}" request="tm-0a1b2c3d4e5f tm-0a1b2c3d4e60"/>`, OPTS)).toMatchObject({ cards: [], reacts: [{ emoji: UP, thread: TH, ids: ['tm-0a1b2c3d4e5f', 'tm-0a1b2c3d4e60'] }] })
    // With no emoji it says nothing, and the line keeps its place.
    expect(readCardTags(`<walnut-card thread="${TH}" state="wip" owed="yes"/>`, OPTS)).toMatchObject({ cards: [{ thread: TH }] })
  })

  it('between words and their own line it takes nothing from them', () => {
    const with_ = readCardTags(`The hose is 15 m.\n\n<walnut-card react="${UP}"/>\n<walnut-card thread="${TH}" state="done"/>`, OPTS)
    const without = readCardTags(`The hose is 15 m.\n\n<walnut-card thread="${TH}" state="done"/>`, OPTS)
    expect(with_.cards).toEqual(without.cards)
    expect(with_.text).toBe(without.text)
    expect(reactsOnly(`The hose is 15 m.\n<walnut-card react="${UP}"/>\n<walnut-card thread="${TH}" state="done"/>`)).toBe(false)
    // With no line of their own they are the chat's alone (card-receipt.ts): nothing for him to read on a card.
    expect(reactsOnly(`The hose is 15 m.\n<walnut-card react="${UP}"/>`)).toBe(true)
  })

  it('inside a pair it is no part of its words', () => {
    const r = readCardTags(`<walnut-card open="${TH}"/>\nThe hose is 15 m.\n<walnut-card react="${UP}"/>\n<walnut-card thread="${TH}" state="done"/>`, OPTS)
    expect(r.faults ?? []).toEqual([])
    expect(r.cards[0]?.part).toBe('The hose is 15 m.')
  })

  it('what is no emoji is told, and code stays code', () => {
    expect(readCardTags(`<walnut-card thread="${TH}" state="done" react="ok"/>`, OPTS).errors[0]).toContain('react is one emoji')
    expect(readCardTags(`\`\`\`\n<walnut-card react="${UP}"/>\n\`\`\``, OPTS).reacts).toBeUndefined()
  })
})
