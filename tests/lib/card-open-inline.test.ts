/**
 * An opening line written inline (src/lib/card-open-inline.ts; experiment threads_card_stream):
 * 2026-12-05 14:37Z, the first real turn that opened a thread wrote the tag and its first sentence on
 * one line, and no reader took it (the reply went whole on the card, the tag at its head). Every case
 * here failed before the readers moved such a tag to a line of its own first:
 *   - the real shape (the tag, then Chinese words on its line), the tag then Latin words, mid-line;
 *   - the tag alone reads as before; inside a code fence, inline code or an indented block it is code;
 *   - while it streams, at every character: the chat never shows a step of the tag, the live card
 *     starts with the words after it and ends with the card's own part;
 *   - mixed turns: one inline and one alone, two inline on one line, a pair across two messages;
 *   - with the reader's pair rule off (as main before threads_card_stream) the tag is still hidden;
 *   - text stored with a raw tag reads back with none.
 * Invented garden data; the Chinese words are written as escapes.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardOpenLine, cardTagLine, readCardTags } from '../../src/lib/card-tag.js'
import { openingsAlone, withoutOpeningTags } from '../../src/lib/card-open-inline.js'
import { readCardTurn, turnPairsRow } from '../../src/lib/card-turn.js'
import { cardStreamParts } from '../../src/lib/card-stream.js'
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines.js'

const BED = 'th-0a1b2c3d4e5f'
const HOSE = 'th-1b2c3d4e5f60'
/** "OK, the raised bed takes 40 cm of soil." in Chinese: the shape the first real turn wrote. */
const CJK = '\u597d\u7684\uff0c\u82d7\u5e8a\u8981 40 \u5398\u7c73\u7684\u571f\u3002'
const LATIN = 'The raised bed takes 40 cm of soil.'
const MORE = 'Two parts topsoil, one part compost.'
const HOSE_WORDS = 'A 15 m hose reaches the bed from the tap.'
const HELLO = 'Here is where both stand.'
const lines = (...l: string[]) => l.join('\n')
const read = (t: string) => readCardTags(t, { reply: true })

/** The real shape: the tag, its first sentence right after it on the same line, the end line alone. */
const REAL = lines(`${cardOpenLine(BED)}${CJK}`, '', MORE, cardTagLine(BED))
const LATIN_INLINE = lines(`${cardOpenLine(BED)} ${LATIN}`, MORE, cardTagLine(BED))
const MID = lines(`${HELLO} ${cardOpenLine(BED)} ${LATIN}`, MORE, cardTagLine(BED))

describe('an opening written inline is an opening: the words after it are the first of its thread\'s', () => {
  it('the real shape: the tag, then Chinese words on its line', () => {
    const r = read(REAL)
    expect(r.cards).toEqual([expect.objectContaining({ thread: BED, state: 'answered', part: `${CJK}\n\n${MORE}` })])
    expect(r.opens).toEqual([BED])
    expect(r.faults).toBeUndefined()
    expect(r.errors).toEqual([])
    expect(r.inline).toEqual([BED])
    expect(r.text).not.toContain('walnut-card')
    expect(r.text.startsWith(CJK)).toBe(true)
  })

  it('the tag, then Latin words', () => {
    const r = read(LATIN_INLINE)
    expect(r.cards.map((c) => [c.thread, c.part])).toEqual([[BED, `${LATIN}\n${MORE}`]])
    expect(r.inline).toEqual([BED])
    expect(r.text).toBe(`${LATIN}\n${MORE}`)
  })

  it('at most three spaces before it, as a line of its own may have', () => {
    const r = read(lines(`   ${cardOpenLine(BED)} ${LATIN}`, cardTagLine(BED)))
    expect(r.cards.map((c) => c.part)).toEqual([LATIN])
  })

  it('the tag alone reads as before, and the text is left as it is', () => {
    const alone = lines(cardOpenLine(BED), LATIN, cardTagLine(BED))
    expect(openingsAlone(alone)).toEqual({ text: alone, inline: [] })
    const r = read(alone)
    expect(r.cards.map((c) => c.part)).toEqual([LATIN])
    expect(r.inline).toBeUndefined()
  })

  it('mid-line: an opening there, the words before it belong to what came before', () => {
    const r = read(MID)
    expect(r.cards.map((c) => [c.thread, c.part])).toEqual([[BED, `${LATIN}\n${MORE}`]])
    expect(r.outside).toBe(HELLO)
    expect(r.inline).toEqual([BED])
    expect(r.text).toBe(lines(HELLO, LATIN, MORE))
  })

  it('a list mark before it goes with the words after it', () => {
    expect(openingsAlone(`- ${cardOpenLine(BED)} ${LATIN}`).text).toBe(lines(cardOpenLine(BED), `- ${LATIN}`))
  })

  it('an inline opening that breaks the rule is told as an alone one is, its tag hidden: other attributes, an id never given', () => {
    const extra = read(lines(`<walnut-card open="${BED}" state="answered"/> ${LATIN}`, cardTagLine(BED)))
    expect(extra.faults?.map((f) => f.error)).toEqual([expect.stringContaining('alone, with no other attribute')])
    expect(extra.text).not.toContain('walnut-card')
    const none = read(lines(`<walnut-card open="none"/> ${LATIN}`, cardTagLine(BED)))
    expect(none.faults?.[0]?.error).toContain('names a thread id Walnut gave you')
    expect(none.inline).toEqual([''])
    expect(none.text).not.toContain('walnut-card')
  })
})

describe('code is never an opening', () => {
  it('inside a code fence', () => {
    const fenced = lines('The line looks like this:', '```', `${cardOpenLine(BED)} ${LATIN}`, '```', LATIN)
    expect(openingsAlone(fenced)).toEqual({ text: fenced, inline: [] })
    const r = read(fenced)
    expect(r.opens).toBeUndefined()
    expect(r.text).toBe(fenced)
  })

  it('in inline code, and in a block indented as code', () => {
    const quoted = `Start each thread with \`${cardOpenLine(BED)}\` and its words.`
    expect(openingsAlone(quoted).text).toBe(quoted)
    expect(read(quoted).text).toBe(quoted)
    const indented = lines('Example:', '', `    ${cardOpenLine(BED)} ${LATIN}`)
    expect(openingsAlone(indented).text).toBe(indented)
  })
})

describe('while it streams, split at every character of the tag', () => {
  for (const [name, reply, part] of [['the real shape', REAL, `${CJK}\n\n${MORE}`], ['Latin words', LATIN_INLINE, `${LATIN}\n${MORE}`], ['mid-line', MID, `${LATIN}\n${MORE}`]] as const) {
    it(`${name}: the chat never shows a step of the tag, the live card starts with the words after it`, () => {
      const first = part.slice(0, 2)
      for (let n = 1; n <= reply.length; n++) {
        const sofar = reply.slice(0, n)
        const chat = stripTurnMarker(sofar, true)
        expect(chat, `chat after ${n} characters`).not.toMatch(/<|open="|walnut-c/)
        for (const p of cardStreamParts([sofar])) {
          expect(p.words, `live card after ${n} characters`).not.toMatch(/<|open="/)
          if (p.words) expect(first.startsWith(p.words.slice(0, 2)) || p.words.startsWith(first), `live card after ${n}: ${p.words}`).toBe(true)
        }
      }
      // Whole: the live card holds exactly what the card keeps.
      expect(cardStreamParts([reply])).toEqual([{ thread: BED, words: part, closed: true }])
    })
  }

  it('the tag whole with words in the same piece: the live card shows the words at once', () => {
    const piece = `${cardOpenLine(BED)}${CJK}`
    expect(cardStreamParts([piece])).toEqual([{ thread: BED, words: CJK, closed: false }])
    expect(stripTurnMarker(piece, true)).toBe(CJK)
  })
})

describe('mixed turns: each pair holds its own words', () => {
  it('one opening inline, another alone', () => {
    const r = read(lines(HELLO, `${cardOpenLine(BED)} ${LATIN}`, cardTagLine(BED), cardOpenLine(HOSE), HOSE_WORDS, cardTagLine(HOSE)))
    expect(r.cards.map((c) => [c.thread, c.part])).toEqual([[BED, LATIN], [HOSE, HOSE_WORDS]])
    expect(r.inline).toEqual([BED])
    expect(r.outside).toBe(HELLO)
  })

  it('two inline on one line, for two threads, each end line at the end', () => {
    const r = read(lines(`${cardOpenLine(BED)} ${LATIN} ${cardOpenLine(HOSE)} ${HOSE_WORDS}`, cardTagLine(BED), cardTagLine(HOSE)))
    expect(r.cards.map((c) => [c.thread, c.part])).toEqual([[BED, LATIN], [HOSE, HOSE_WORDS]])
    expect(r.inline).toEqual([BED, HOSE])
    expect(r.text).not.toContain('walnut-card')
  })

  it('a pair across two messages of the turn, its opening inline in the first', () => {
    const reads = readCardTurn([`${cardOpenLine(BED)}${CJK}`, lines(MORE, cardTagLine(BED))], { reply: true })
    // A message's chunk joins the next with a blank line, as with the opening alone (card-pairs.ts segText).
    expect(reads[1].cards.map((c) => [c.thread, c.part])).toEqual([[BED, `${CJK}\n\n${MORE}`]])
    expect(reads.flatMap((r) => r.faults ?? [])).toEqual([])
    expect(cardStreamParts([`${cardOpenLine(BED)}${CJK}`, lines(MORE, cardTagLine(BED))])).toEqual([{ thread: BED, words: `${CJK}\n\n${MORE}`, closed: true }])
  })
})

describe('the turn\'s log row counts its openings, ids and counts only', () => {
  it('pairs read, openings read inline, openings with no end line', () => {
    const reads = readCardTurn([lines(`${cardOpenLine(BED)} ${LATIN}`, cardTagLine(BED)), lines(cardOpenLine(HOSE), HOSE_WORDS)], { reply: true })
    expect(turnPairsRow(reads)).toEqual({ pairs: [BED], inline: 1, unclosed: [HOSE] })
    expect(turnPairsRow(readCardTurn([lines(LATIN, cardTagLine(BED))], { reply: true }))).toEqual({})
  })
})

describe('with the pair rule off (as main before threads_card_stream)', () => {
  it('the tag is still hidden, the end line read from the last lines, and the words kept', () => {
    const r = readCardTags(LATIN_INLINE)
    expect(r.cards).toEqual([{ thread: BED, state: 'answered' }])
    expect(r.text).toBe(`${LATIN}\n${MORE}`)
    expect(r.errors).toEqual([])
  })

  it('a reply with no opening reads exactly as before', () => {
    const plain = lines(LATIN, '', cardTagLine(BED))
    expect(openingsAlone(plain).text).toBe(plain)
    expect(readCardTags(plain)).toEqual({ text: LATIN, cards: [{ thread: BED, state: 'answered' }], errors: [], unread: [], unnamed: [], tagged: true })
  })

  it('the developer\'s fold holds the tag alone, which the turn\'s opening check reads', () => {
    const split = splitInternalLines(REAL)
    expect(split.text).toBe(`${CJK}\n\n${MORE}`)
    expect(split.hidden?.split('\n')).toContain(cardOpenLine(BED))
    expect(readCardTags(split.hidden).opens).toEqual([BED])
  })
})

describe('text stored with a raw opening tag reads back with none', () => {
  it('a summary that begins with it, one with it mid-line, a latest line', () => {
    expect(withoutOpeningTags(`${cardOpenLine(BED)}${CJK}\n\n${MORE}`)).toBe(`${CJK}\n\n${MORE}`)
    expect(withoutOpeningTags(lines(cardOpenLine(BED), '', LATIN))).toBe(LATIN)
    expect(withoutOpeningTags(`${HELLO} ${cardOpenLine(BED)} ${LATIN}`)).toBe(lines(HELLO, LATIN))
    expect(withoutOpeningTags(`<walnut-card open="${BED}" state="done"/> ${LATIN}`)).toBe(LATIN)
  })

  it('text with none, or one only shown in code, is the same string', () => {
    for (const t of [LATIN, `Start with \`${cardOpenLine(BED)}\`.`, lines('```', cardOpenLine(BED), '```')]) expect(withoutOpeningTags(t)).toBe(t)
  })
})

/**
 * The inline shapes as cases a twin can run (tests/fixtures/internal-lines/inline-opening-cases.json,
 * the shape of cases.json): the phone's strip (ios-native CardTagLines.swift) still reads card lines
 * whole, so these join its shared cases when its twin of card-open-inline.ts lands.
 */
describe('the inline cases a twin of the rule runs (inline-opening-cases.json)', () => {
  const cases: Array<{ label: string; text: string; streaming?: boolean; inline: string[]; shown: string; mustShow?: boolean }> =
    JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/internal-lines/inline-opening-cases.json'), 'utf8'))
  it('has the shapes: the real one, mid-line, code, streaming', () => {
    expect(cases.length).toBeGreaterThanOrEqual(22)
    expect(cases.some((c) => c.text.includes('\r\n'))).toBe(true)
    expect(cases.filter((c) => c.streaming).length).toBeGreaterThanOrEqual(5)
    expect(cases.filter((c) => c.mustShow).length).toBeGreaterThanOrEqual(3)
    expect(fs.readFileSync(path.join(__dirname, '../fixtures/internal-lines/inline-opening-cases.json'), 'utf8')).toMatch(/^[\x00-\x7f]*$/)
  })
  it.each(cases.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    expect(stripInternalLines(c.text, c.streaming ?? false)).toBe(c.shown)
    expect(stripTurnMarker(c.text, c.streaming ?? false)).toBe(c.shown)
    // The ids of the openings read off a line that also held words, as the turn's log row counts them.
    expect(openingsAlone(c.text).inline).toEqual(c.inline)
    if (c.mustShow) expect(c.shown).toBe(c.text)
    else if (!c.label.includes('stays code')) expect(c.shown).not.toContain('<w')
  })
})
