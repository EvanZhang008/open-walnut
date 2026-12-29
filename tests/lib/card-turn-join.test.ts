/**
 * One turn, one thread, its words from several messages (src/lib/card-turn.ts joinTurnWords;
 * threads_reply_is_card). 2026-12-06, real use: in 24 of 976 turns with card lines a second message
 * of the turn (after a Stop hook that is not Walnut's sent it on) added a few sentences under the
 * thread's line again, and the card kept only those. The rule: later words are added below, whatever
 * the state of either line (decided 2026-12-23: nothing but the agent may remove what it wrote); they take
 * the place of an earlier piece only when they say all of it again (every sentence and line of it,
 * whole, one of theirs: rewrites).
 *
 * The cases (tests/fixtures/internal-lines/turn-join-cases.json) are ASCII with escapes so the Swift
 * port reads the same bytes: the phone's live card (ios-native/Walnut/Timeline/CardTurnJoin.swift,
 * with CardStream.swift and CardPairs.swift) runs them in ios-native/WalnutTests/CardTurnJoinTests.swift,
 * so a change of the rule here fails there until the port follows. Each case runs
 * through the turn-end write's reading (readCardTurn, then turnWordsOf) and, for a
 * turn with opening lines, through the live card (cardStreamParts), which must end on the same words.
 * Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag.js'
import { joinTurnWords, readCardTurn, rewrites, turnJoinsRow, turnWordsOf, unitKey, unitsOf, unitsRepeated, type TurnJoin } from '../../src/lib/card-turn.js'
import { cardStreamParts } from '../../src/lib/card-stream.js'
import { turnLinesNow } from '../../src/core/org/reply-card-decision.js'
import type { ThreadsFile } from '../../src/core/org/threads-model.js'
import { cardsWithWords, turnLines } from '../../src/core/org/turn-words.js'

const NO_THREADS = { version: 1, taskId: 'garden-1', threads: [] } as unknown as ThreadsFile

// `was`: a thread now and the ids merged into it before the turn (the lines name them as written).
interface Case { label: string; messages: string[]; words: Record<string, string>; joins: Record<string, TurnJoin[]>; was?: Record<string, string[]> }
// The threads file a case's merges make: each old id a closed record pointing to the thread now.
const fileOf = (was: Record<string, string[]>): ThreadsFile => ({
  threads: Object.entries(was).flatMap(([now, olds]) => [
    { id: now, title: 'now', messages: [], was: olds },
    ...olds.map((id) => ({ id, title: 'old', messages: [], closed: true, mergedInto: { id: now } })),
  ]),
} as unknown as ThreadsFile)
const RAW = fs.readFileSync(path.join(import.meta.dirname, '../fixtures/internal-lines/turn-join-cases.json'), 'utf8')
const CASES = JSON.parse(RAW) as Case[]

describe('the shared cases', () => {
  it('cover every way a later message joins, and every case is ASCII', () => {
    const joins = new Set(CASES.flatMap((c) => Object.values(c.joins).flat()))
    expect([...joins].sort()).toEqual(['added', 'first', 'rewrite'])
    // The file is ASCII: its Chinese words are escapes (a Swift port would read the same bytes).
    expect(RAW).toMatch(/^[\x20-\x7e\n]*$/)
    expect(CASES.some((c) => /[\u4e00-\u9fff]/u.test(c.messages.join('')))).toBe(true)
  })

  for (const c of CASES) {
    it(c.label, () => {
      const read = readCardTurn(c.messages, { reply: true })
      // The server names every message's lines as the threads are now before it joins (turnLinesNow).
      const reads = c.was ? turnLinesNow(fileOf(c.was), read) : read
      for (const [thread, words] of Object.entries(c.words)) {
        expect(turnWordsOf(reads, thread), thread).toEqual({ words, joins: c.joins[thread] })
        // The turn-end write: the newest line's card carries the turn's words for its thread (turn-words.ts).
        const file = c.was ? fileOf(c.was) : NO_THREADS
        const newest = [...reads].reverse().flatMap((r) => r.cards).find((x) => x.thread === thread)!
        expect(cardsWithWords(file, [newest], turnLines(file, read)).cards[0]!.part?.trim() || words, thread).toBe(words)
      }
      // The live card ends on the words the card keeps (a turn with opening lines streams).
      if (c.was) return // the live card has no threads file; the stored card is what names the thread now
      const live = cardStreamParts(c.messages)
      for (const p of live) if (p.closed && c.words[p.thread] !== undefined) expect(p.words, `live ${p.thread}`).toBe(c.words[p.thread])
    })
  }
})

describe('the rewrite measure: unit equals unit (review 1206 r2, M3)', () => {
  const P1 = 'The raised bed takes 40 cm of soil: two parts topsoil to one part compost, over a layer of cardboard.'
  const P2 = 'Water it in well after filling and let it settle for a week before planting the seedlings out.'
  const P3 = 'Leeks and chard do well in the first year; leave the carrots for the second, once the soil is loose.'
  const ANS = [P1, P2, P3].join('\n\n')
  const ADD = 'One correction to the above: the cardboard goes under the topsoil, not over it.'
  const R = (words: string) => words
  it('the units are the lines, cut after each sentence (and after a semicolon)', () => {
    expect(unitsOf(`${P1} ${P2}\n\n- a\n- b`)).toEqual([P1, P2, '- a', '- b'])
    expect(unitsOf('\u82d7\u5e8a\u3002\u6d47\u6c34\u3002')).toEqual(['\u82d7\u5e8a\u3002', '\u6d47\u6c34\u3002'])
  })
  it('a unit is compared with white space, case, leading list or quote marks and end punctuation set aside, nothing more', () => {
    expect(unitKey('  - All   Tests pass. ')).toBe('all tests pass')
    expect(unitKey('> 1. Yes!')).toBe('yes')
    expect(unitKey('\u6d4b\u8bd5\u901a\u8fc7\u4e86\u3002')).toBe('\u6d4b\u8bd5\u901a\u8fc7\u4e86')
    // A number is no list mark unless a space follows it, nor a minus sign one.
    expect(unitKey('3.5 m')).not.toBe(unitKey('4.5 m'))
    expect(unitKey('-5 degrees')).not.toBe(unitKey('5 degrees'))
  })
  it('a unit is repeated only whole: never inside another one, never by likeness', () => {
    expect(rewrites('No', 'Note: the shed key is under the pot.')).toBe(false)
    expect(rewrites('All tests pass.', 'The type check passes too, and all tests pass on WebKit.')).toBe(false)
    expect(rewrites('Yes.', 'Yes. And 40 cm of soil.')).toBe(true)
    expect(unitsRepeated(ANS, `${P1}\n\n${P2.replace('a week', 'ten days')}\n\n${P3}`)).toEqual({ units: 4, equal: 3 })
  })
  // The accepted trade: what is not repeated whole is said twice, never lost.
  const kinds: Array<[string, string, boolean]> = [
    ['repeated whole and one more sentence', `${ANS} Cover with fleece if frost comes.`, true],
    ['paragraphs reordered', [P3, P1, P2].join('\n\n'), true],
    ['one sentence changed', ANS.replace('a week', 'ten days'), false],
    ['a sentence split in two', ANS.replace('cardboard.', 'cardboard. It goes on first.').replace(': two parts', '. Two parts'), false],
    ['a long line partly repeated', `${P1.slice(0, 60)}. And more.`, false],
    ['every number changed', ANS.replace('40', '45'), false],
    ['one of three paragraphs replaced', [P1, P2, 'Beans do well in the first year instead.'].join('\n\n'), false],
    ['shortened to a third', 'Use 40 cm of soil, two parts topsoil to one compost; water and wait a week.', false],
    ['translated', '\u82b1\u575b\u9700\u898140\u5398\u7c73\u7684\u571f\u3002', false],
    ['bullets instead of prose', '- 40 cm soil\n- two parts topsoil, one compost', false],
  ]
  for (const [kind, later, rewrite] of kinds) {
    it(`${kind}: ${rewrite ? 'replaces' : 'added below (said twice, nothing lost)'}`, () => {
      expect(joinTurnWords([R(ANS), R(later)]).joins).toEqual(['first', rewrite ? 'rewrite' : 'added'])
    })
  }
  it('a repeat of one earlier piece takes that piece\'s place and keeps the others in order', () => {
    const A2 = `${ANS} Cover with fleece if frost comes.`
    expect(joinTurnWords([R(ANS), R(ADD), R(A2)])).toEqual({ words: `${A2}\n\n${ADD}`, joins: ['first', 'added', 'rewrite'] })
    expect(joinTurnWords([R(P1), R(P2), R(`${P1} ${P2} ${P3}`)])).toEqual({ words: `${P1} ${P2} ${P3}`, joins: ['first', 'added', 'rewrite'] })
  })
  it('the log row of a turn\'s joins holds counts only, never words', () => {
    const A = 'th-0a1b2c3d4e5f'
    const reads = readCardTurn([`${ANS}\n${cardTagLine(A)}`, `${P1} Cover it.\n${cardTagLine(A)}`], { reply: true })
    const row = turnJoinsRow(reads)
    expect(row).toEqual({ joined: [{ pieces: 2, joins: ['first', 'added'], units: [4], equal: [1] }] })
    expect(JSON.stringify(row)).not.toMatch(/bed|soil|th-/)
    expect(turnJoinsRow(readCardTurn([`${ANS}\n${cardTagLine(A)}`], { reply: true }))).toEqual({})
  })
})

// review 1206 r1, F3: the joined words were cut at their end, so the newest words went first, and the session
// was told a length no single message of it had.
describe('over the cap', () => {
  const first = Array.from({ length: 573 }, (_, i) => `Bed ${i} gets ${(i % 7) + 30} cm of soil.`).join(' ')
  const add = 'One correction: the cardboard goes under the topsoil, not over it.'
  it('the newest piece stays whole, the oldest loses its end, and the turn\'s total is told', () => {
    const j = joinTurnWords([first, add], { max: 16000 })
    expect(j.words.length).toBeLessThanOrEqual(16000)
    expect(j.words.endsWith(`\n\n${add}`)).toBe(true)
    expect(j.words.startsWith('Bed 0 gets 30 cm')).toBe(true)
    expect(j.total).toBe(first.length + 2 + add.length)
  })
  it('under the cap nothing is cut and no total is told', () => {
    expect(joinTurnWords(['Bed 1.', add], { max: 16000 }).total).toBeUndefined()
  })
  it('a card cut to the cap says the turn\'s total (turn-words.ts joined, turnTotal)', () => {
    const A = 'th-0a1b2c3d4e5f'
    const reads = readCardTurn([`${first}\n${cardTagLine(A)}`, `${add}\n${cardTagLine(A)}`], { reply: true })
    const card = cardsWithWords(NO_THREADS, reads[1]!.cards, turnLines(NO_THREADS, reads)).cards[0]!
    expect(card.turnTotal).toBe(first.length + 2 + add.length)
    expect(card.part!.endsWith(add)).toBe(true)
  })
})

describe('the live card while the later message is written', () => {
  const A = 'th-0a1b2c3d4e5f'
  const ANS = 'The raised bed takes 40 cm of soil.'
  const FIX = 'One correction: the cardboard goes under the topsoil.'
  const first = ['Here it is.', '', cardOpenLine(A), ANS, cardTagLine(A)].join('\n')
  it('the first message\'s words stay, and the second\'s grow below them', () => {
    expect(cardStreamParts([first, cardOpenLine(A)])).toEqual([{ thread: A, words: ANS, closed: false }])
    expect(cardStreamParts([first, `${cardOpenLine(A)}\nOne correction: the card`])).toEqual([{ thread: A, words: `${ANS}\n\nOne correction: the card`, closed: false }])
    expect(cardStreamParts([first, `${cardOpenLine(A)}\n${FIX}\n${cardTagLine(A)}`])).toEqual([{ thread: A, words: `${ANS}\n\n${FIX}`, closed: true }])
  })
  it('below the words of a working line too: they stay, and the new words grow below them', () => {
    const hold = [cardOpenLine(A), 'Checking the chart.', cardTagLine(A, 'working')].join('\n')
    expect(cardStreamParts([hold, cardOpenLine(A)])[0]!.words).toBe('Checking the chart.')
    expect(cardStreamParts([hold, `${cardOpenLine(A)}\n${ANS}`])[0]!.words).toBe(`Checking the chart.\n\n${ANS}`)
  })
})
