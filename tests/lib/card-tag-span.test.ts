/**
 * A card tag written over several lines is a card line too (src/lib/card-tag.ts cardSpans).
 *
 * 2026-12-01, production: a decision's summary held a short draft over several lines, the reader
 * took a card tag only when it stood on one line, and the reply read as holding no card line at all:
 * nothing was written, nothing was refused, nothing went back to the session, and the raw tag stayed
 * in the chat text. The class: a card tag the reader does not recognise is dropped without a word.
 * Its members here: a value holding line breaks, attributes on lines of their own, and a start that
 * never closes (no "/>", an odd quote, more than CARD_SPAN_MAX lines), each read or refused with a
 * reason, never left as text; and while a reply streams, no part of such a tag shows.
 */
import { describe, expect, it } from 'vitest'
import { CARD_SPAN_MAX, cardLinesOf, cardSpans, cardTagLine, hasCardLine, readCardTags, stripCardTags } from '../../src/lib/card-tag.js'
import { splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines.js'
import { NO_ACTION_TAG, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { hasWordsBeyondControl, withoutWalnutControl } from '../../src/lib/walnut-control-text.js'

const BREAD = 'th-1a2b3c4d5e6f'
const OVEN = 'th-0f9e8d7c6b5a'
const WORDS = 'The rye loaves are booked for Monday.'
const ABOUT = '<walnut-about tasks="abc-123"/>'
const DRAFT = ['Booked for Monday.', 'Suggested note:', 'Hello neighbour,', 'The loaves are ready at nine.', 'The bakery']
/** A decision whose summary is a draft over several lines, as the session wrote it. */
const DECISION = [
  `<walnut-card thread="${BREAD}" state="needs" decision="new" title="Rye order" ask="Send the note?" summary="${DRAFT[0]}`,
  ...DRAFT.slice(1),
  '" options="Send; Not yet" kind="outward" why="it goes to a neighbour"/>',
].join('\n')
const unclosed = (start: string) => `the card line that starts "${start.trim().slice(0, 40)}" has no closing "/>" within ${CARD_SPAN_MAX} lines: write the whole tag, ending in "/>", with &quot; for a quote inside a value`

describe('a tag over several lines is read as one card line', () => {
  it('a value with line breaks: the summary keeps them, every other value is one line', () => {
    const read = readCardTags(`${WORDS}\n\n${DECISION}`)
    expect(read.errors).toEqual([])
    expect(read.tagged).toBe(true)
    expect(read.text).toBe(WORDS)
    expect(read.cards).toEqual([{ thread: BREAD, state: 'needs', decision: 'new', title: 'Rye order', ask: 'Send the note?', summary: `${DRAFT.join('\n')}`, options: ['Send', 'Not yet'], kind: 'outward', why: 'it goes to a neighbour' }])
    // Each summary line trimmed, its inner spaces one, at most one blank line in a row; the rest collapse to one line.
    const loose = readCardTags(`<walnut-card thread="${BREAD}" state="needs" ask="Send\n  the note?" summary="  Booked   for Monday.\n\n\n\n  Hello neighbour,  \n"/>`)
    expect(loose.cards).toEqual([{ thread: BREAD, state: 'needs', ask: 'Send the note?', summary: 'Booked for Monday.\n\nHello neighbour,' }])
  })

  it('attributes on lines of their own', () => {
    const tag = `<walnut-card\n  thread="${BREAD}"\n  state="answered"\n  summary="Rye is in the oven."\n/>`
    expect(readCardTags(`${WORDS}\n${tag}`)).toMatchObject({ text: WORDS, cards: [{ thread: BREAD, state: 'answered', summary: 'Rye is in the oven.' }], errors: [] })
    expect(readCardTags(`${WORDS}\n<walnut-card thread="${BREAD}"\nstate="answered"/>`).cards).toEqual([{ thread: BREAD, state: 'answered' }])
  })

  it('a tag counts as one line: the tasks line and the agent-ack line may follow it', () => {
    const read = readCardTags([WORDS, '', DECISION, ABOUT, NO_ACTION_TAG].join('\n'))
    expect(read.cards.map((c) => c.thread)).toEqual([BREAD])
    expect(read.text).toBe([WORDS, '', ABOUT, NO_ACTION_TAG].join('\n'))
    // Four other lines after it are too many, as for a tag on one line: named as misplaced, still hidden.
    const far = readCardTags([WORDS, DECISION, ABOUT, NO_ACTION_TAG, 'One more.', 'And another.'].join('\n'))
    expect(far.cards).toEqual([])
    expect(far.errors).toEqual([`the card line for ${BREAD} is not among the reply's last lines: move it to the end`])
    expect(far.text).not.toContain('walnut-card')
    expect(far.text).not.toContain(DRAFT[2])
  })

  it('two tags, one over lines, in the reply\'s order', () => {
    const read = readCardTags([WORDS, '', cardTagLine(OVEN, 'working'), DECISION].join('\n'))
    expect(read.errors).toEqual([])
    expect(read.cards.map((c) => [c.thread, c.state])).toEqual([[OVEN, 'working'], [BREAD, 'needs']])
    expect(read.text).toBe(WORDS)
  })

  it('Windows line ends read the same', () => {
    const read = readCardTags(`${WORDS}\r\n${DECISION.replace(/\n/g, '\r\n')}\r\n`)
    expect(read.errors).toEqual([])
    expect(read.cards[0]?.summary).toBe(DRAFT.join('\n'))
  })

  it('every line of the tag is a card line, for a reader that goes line by line', () => {
    const lines = [WORDS, ...DECISION.split('\n'), 'After.']
    expect(cardLinesOf(lines)).toEqual([false, ...DECISION.split('\n').map(() => true), false])
    expect(cardSpans(lines)).toEqual([{ start: 1, end: DECISION.split('\n').length, closed: true, open: false }])
    expect(hasCardLine(`${WORDS}\n${DECISION}`)).toBe(true)
  })

  it('no reader of a reply\'s text shows any part of it; the developer\'s fold holds it whole', () => {
    const reply = `${WORDS}\n\n${DECISION}\n${ABOUT}`
    for (const shown of [stripCardTags(reply), stripInternalLines(reply), stripTurnMarker(reply), withoutWalnutControl(reply).trim()]) {
      expect(shown).not.toContain('walnut-card')
      for (const l of DRAFT.slice(1)) expect(shown).not.toContain(l)
      expect(shown.startsWith(WORDS)).toBe(true)
    }
    expect(splitInternalLines(reply).hidden).toContain(DECISION)
    expect(hasWordsBeyondControl(DECISION)).toBe(false)
  })
})

describe('what is no card tag stays text', () => {
  it.each([
    ['a tag over lines inside a code fence', `Like this:\n\`\`\`\n${DECISION}\n\`\`\``],
    ['a tag over lines inside a fence still open at the end', `Like this:\n~~~\n${DECISION}`],
    ['a sentence that begins with the name', `${WORDS}\n<walnut-card is the tag a reply ends with,\nso "the card" closes with />`],
    ['a sentence that begins with a whole tag', `${WORDS}\n<walnut-card title="Rye"/> is how it looks,\nand "this" ends >`],
    ['an indented tag over lines (code)', `${WORDS}\n\n    <walnut-card thread="${BREAD}"\n    state="answered"/>`],
  ])('%s', (_label, text) => {
    expect(readCardTags(text)).toEqual({ text, cards: [], errors: [], unread: [], unnamed: [], tagged: false })
    expect(stripInternalLines(text)).toBe(text)
  })
})

describe('a start that never closes is hidden and sent back, never text', () => {
  it('no "/>": the start line is hidden, gives the reason and its unread row; the lines after it stay', () => {
    const start = `<walnut-card thread="${BREAD}" state="needs" ask="Rye or wheat?" summary="Both are in`
    const read = readCardTags(`${WORDS}\n${start}\nstock this week.`)
    expect(read.cards).toEqual([])
    expect(read.errors).toEqual([unclosed(start)])
    // Typed as a start with no end, so a reader of a shape that may have cut a tag (the Stop check) can leave it to the whole reply.
    expect(read.unread).toEqual([{ thread: BREAD, needs: true, error: unclosed(start), unclosed: true }])
    expect(read.unclosed).toEqual([unclosed(start)])
    expect(read.tagged).toBe(true)
    // A line refused for another reason is no start with no end.
    const other = readCardTags(`${WORDS}\n<walnut-card thread="${BREAD}" state="needs" options="Rye; Wheat"/>`)
    expect(other.unclosed).toBeUndefined()
    expect(other.unread[0].unclosed).toBeUndefined()
    expect(read.text).toBe(`${WORDS}\nstock this week.`)
  })

  it('an odd quote: the tag never closes', () => {
    const start = `<walnut-card thread="${BREAD}" state="answered" summary="the "rye" is "in"/>`
    const read = readCardTags(`${WORDS}\n${start}`)
    expect(read.errors).toEqual([unclosed(start)])
    expect(read.unread).toEqual([{ thread: BREAD, needs: false, error: unclosed(start), unclosed: true }])
    expect(read.text).toBe(WORDS)
  })

  it('a start further up that never closes is named too', () => {
    const start = `<walnut-card thread="${OVEN}" state="working" summary="Heating`
    const read = readCardTags([start, 'One.', 'Two.', 'Three.', 'Four.', cardTagLine(BREAD)].join('\n'))
    expect(read.cards).toEqual([{ thread: BREAD, state: 'answered' }])
    expect(read.errors).toEqual([unclosed(start)])
    expect(read.text).toBe('One.\nTwo.\nThree.\nFour.')
  })

  it(`a tag over more than ${CARD_SPAN_MAX} lines is unclosed; one of ${CARD_SPAN_MAX} reads`, () => {
    const tagOf = (n: number) => [`<walnut-card thread="${BREAD}" state="answered" summary="Loaf 1.`, ...Array.from({ length: n - 2 }, (_, i) => `Loaf ${i + 2}.`), '"/>'].join('\n')
    expect(readCardTags(`${WORDS}\n${tagOf(CARD_SPAN_MAX)}`).cards).toHaveLength(1)
    const long = readCardTags(`${WORDS}\n${tagOf(CARD_SPAN_MAX + 1)}`)
    expect(long.cards).toEqual([])
    expect(long.errors).toEqual([unclosed(tagOf(1).split('\n')[0])])
  })

  it('a tag never runs into another one', () => {
    const start = `<walnut-card thread="${OVEN}" state="working" summary="Heating`
    const read = readCardTags([WORDS, start, cardTagLine(BREAD)].join('\n'))
    expect(read.cards).toEqual([{ thread: BREAD, state: 'answered' }])
    expect(read.errors).toEqual([unclosed(start)])
  })
})

describe('while a reply streams in', () => {
  const CARD = /walnut-c|thread=|th-1a|Suggested|neighbour|The bakery|options=/

  it('no part of a tag over lines shows at any length, and the words before it stay', () => {
    for (const reply of [`${WORDS}\n\n${DECISION}`, `${WORDS}\n${DECISION}\n${ABOUT}\n${NO_ACTION_TAG}`, `${WORDS}\n<walnut-card\n  thread="${BREAD}"\n  state="answered"\n/>`]) {
      for (let end = 1; end <= reply.length; end++) {
        const part = reply.slice(0, end)
        for (const [name, shown] of [['stripCardTags', stripCardTags(part, true)], ['stripInternalLines', stripInternalLines(part, true)], ['stripTurnMarker', stripTurnMarker(part, true)]] as const) {
          expect(shown, `${name} at ${end}: ${JSON.stringify(part)}`).not.toMatch(CARD)
          if (end >= WORDS.length) expect(shown.startsWith(WORDS), `${name} at ${end}`).toBe(true)
        }
      }
    }
  })

  it('a tag on one line behaves as before', () => {
    expect(stripCardTags(`${WORDS}\n${cardTagLine(BREAD)}`, true)).toBe(WORDS)
    expect(stripCardTags(`${WORDS}\n<walnut-card thr`, true)).toBe(WORDS)
    expect(stripCardTags(`${WORDS}\n\n${cardTagLine(BREAD)}\nAnd then`, true)).toBe(`${WORDS}\n\nAnd then`)
  })

  it(`a start more than ${CARD_SPAN_MAX} lines back can no longer close: the lines after it show`, () => {
    const text = [WORDS, `<walnut-card thread="${BREAD}" state="answered" summary="Loaf`, ...Array.from({ length: CARD_SPAN_MAX }, (_, i) => `Row ${i}.`)].join('\n')
    const shown = stripCardTags(text, true)
    expect(shown).not.toContain('walnut-card')
    expect(shown).toContain(`Row ${CARD_SPAN_MAX - 1}.`)
  })
})
