/**
 * The class of 2026-12-15 (src/lib/card-merge-line.ts onePerThread): two plain state lines of one thread in one message
 * (working, waiting, answered, or update read as working) refused both, so the thread lost the line it was meant to get.
 * The org's rule: one line per thread per reply, and a conflicting line drops only itself. So for every pair of plain state
 * lines, whatever each carries, one is read, the first with words above it, else the first (review dupline r1, M1:
 * plainLineRead), and only the other is refused, told once; the chat draws the read line's card and the other's words
 * as words (N1); a merge or decision pair keeps today's rule (both refused). The attributes a plain line may carry are enumerated from CARD_ATTRIBUTES, so a new
 * attribute fails here until it has a case.
 */
import { describe, expect, it } from 'vitest'
import { CARD_ATTRIBUTES, CARD_TAG_NAME, readCardTags } from '../../src/lib/card-tag.js'
import { REPLY_READ, chatCards } from '../../src/lib/card-chat-pieces.js'
import { CARD_STREAM_READ } from '../../src/lib/card-stream.js'
import { readTurnBlocks } from '../../src/lib/card-turn-blocks.js'
import { LATER_WORDS_ON_NO_CARD, plainStateLine } from '../../src/lib/card-merge-line.js'

const A = 'th-a1b2c3d4e5f6'
const B = 'th-0f1e2d3c4b5a'
const C = 'th-c0ffee123456'
const WORDS = 'The tomato beds are dug and the netting is up.'
const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
const once = (n: number) => `${n} card lines name ${A}: the first was read, the later ${n > 2 ? 'ones were' : 'one was'} not`
const worded = `2 card lines name ${A}: the first with words above it was read, the other was not`
const MORE = 'The mint goes in the north bed.'

type Attr = (typeof CARD_ATTRIBUTES)[number]
/** What each attribute adds to a plain state line, or why a plain state line never carries it. */
const ON_PLAIN: Record<Attr, string | { never: string }> = {
  thread: '',
  state: '',
  needs: ' needs="you"',
  until: ' until="4h"',
  title: ' title="Herb bed"',
  summary: ' summary="Basil is in."',
  seen: ' seen="yes"',
  apart: ' apart="the shed roof is another matter"',
  under: ` under="${B}"`,
  latest: ' latest="Seeds are in"',
  continues: ' continues="#3"',
  replaces: ' replaces="#3"',
  same: ' same="#3"',
  follows: ' follows="#3"',
  asks: ' asks="How deep do the seeds go?"',
  request: ' request="new"',
  about: ' about="How deep the seeds go in the north bed"',
  merge: { never: ` merge="${B}"` },
  ask: { never: ' ask="Which bed gets the mint?"' },
  options: { never: ' options="North (recommended);South"' },
  kind: { never: ' kind="choice"' },
  why: { never: ' why="Only you know the shade"' },
  since: { never: ' since="The beds are dug"' },
  decision: { never: ' decision="same"' },
  covers: { never: ' covers="yes"' },
  supersedes: { never: ' supersedes="ask-0a1b2c"' },
  words: ' words="North, please"',
  react: ' react="\u{1F44D}"',
  // With an emoji too it is a receipt, whose words are the chat's (lib/card-merge-line.ts receiptWords).
  owed: ' owed="yes"',
}
const extras = Object.values(ON_PLAIN).filter((v): v is string => typeof v === 'string')
const PLAIN_STATES = ['working', 'waiting', 'answered', 'update'] as const
/** Every plain state line form that reads: each state with each attribute alone on it (replaces, say, goes with answered or update only). */
const plainLines = PLAIN_STATES.flatMap((s) => extras.map((x) => tag(`thread="${A}" state="${s}"${x}`))).filter((l) => !readCardTags(`${WORDS}\n\n${l}`, REPLY_READ).errors.length)

describe('two plain state lines of one thread: the first is read, only the later one is refused', () => {
  it('every attribute of a card line is listed as one a plain state line carries or never does', () => {
    expect(Object.keys(ON_PLAIN).sort()).toEqual([...CARD_ATTRIBUTES].sort())
  })

  // Review dupline r1, m3: a `never` is checked, not stated: a plain state line carrying it reads as another kind of line
  // (a question is a decision, state="answered" with merge is the merge line), or as the plain line without it, told (2026-12-30).
  it('each attribute a plain line never carries makes it no plain state line, or is left out of it and told, on every plain state', () => {
    for (const [attr, v] of Object.entries(ON_PLAIN)) {
      if (typeof v === 'string') continue
      for (const s of PLAIN_STATES) {
        const read = readCardTags(`${WORDS}\n\n${tag(`thread="${A}" state="${s}"${v.never}`)}`, REPLY_READ)
        const plain = read.cards.filter((c) => plainStateLine(c))
        if (!plain.length) continue
        expect(plain.map((c) => attr in c), `${attr} on ${s}`).toEqual([false])
        expect((read.left ?? []).map((x) => x.error).join('\n'), `${attr} on ${s}`).toContain(attr)
      }
    }
  })

  it('each attribute a plain line carries reads on one of its states at least', () => {
    for (const x of extras) expect(plainLines.some((l) => l.includes(`state="`) && l.endsWith(`${x}/>`)), x || 'no attribute').toBe(true)
    expect(PLAIN_STATES.every((s) => plainLines.includes(tag(`thread="${A}" state="${s}"`)))).toBe(true)
  })

  for (const first of plainLines) {
    it(`first ${first}: read beside every later plain line, the later refused alone`, () => {
      const alone = readCardTags(`${WORDS}\n\n${first}\n${tag(`thread="${C}" state="answered"`)}`, REPLY_READ)
      for (const later of plainLines) {
        const read = readCardTags(`${WORDS}\n\n${first}\n${later}\n${tag(`thread="${C}" state="answered"`)}`, REPLY_READ)
        expect(read.cards, later).toEqual(alone.cards)
        expect(read.errors, later).toEqual([once(2)])
        expect(read.unread, later).toEqual([])
        expect(read.text).toBe(WORDS)
      }
    })
  }

  // Review dupline r1, M1: a line written ahead of the answer, with no words above it, never takes the answer's place.
  for (const first of plainLines) {
    it(`first ${first} with no words above it: every later plain line with words is read in its place`, () => {
      for (const later of plainLines) {
        const alone = readCardTags(`${WORDS}\n\n${later}\n\nThe hose is rolled up.\n${tag(`thread="${C}" state="answered"`)}`, REPLY_READ)
        const read = readCardTags(`${first}\n\n${WORDS}\n\n${later}\n\nThe hose is rolled up.\n${tag(`thread="${C}" state="answered"`)}`, REPLY_READ)
        expect(read.cards, later).toEqual(alone.cards)
        expect(read.errors, later).toEqual([worded])
        expect(read.unread, later).toEqual([])
      }
    })
  }

  // Review dupline r2, R1: a line with no words of its own right after another thread's line (with or without blank
  // lines between) shares that line's part, never its words: it still never takes the answer's place.
  const other = tag(`thread="${C}" state="answered"`)
  for (const first of plainLines) {
    it(`first ${first} right after another thread's line: every later plain line with words is read in its place`, () => {
      for (const later of plainLines) {
        const alone = readCardTags(`${MORE}\n\n${other}\n\n${WORDS}\n\n${later}`, REPLY_READ)
        for (const gap of ['\n', '\n\n']) {
          const read = readCardTags(`${MORE}\n\n${other}${gap}${first}\n\n${WORDS}\n\n${later}`, REPLY_READ)
          const label = `${later}, ${gap.length > 1 ? 'a blank line' : 'no blank line'} between`
          expect(read.cards, label).toEqual(alone.cards)
          expect(read.errors, label).toEqual([worded])
          expect(read.unread, label).toEqual([])
        }
      }
    })
  }

  // Review dupline r1, N1: the chat draws what the store files. The turn's end reads the two lines as two blocks
  // (card-turn-blocks.ts), so each line's own words are its card's. Every line the chat reads alone too (CARD_STREAM_READ).
  const drawn = plainLines.filter((l) => readCardTags(l, CARD_STREAM_READ).cards.length === 1)
  it('the chat draws every line\'s own words in the card of its thread, as the turn\'s end reads them', () => {
    expect(drawn.length).toBeGreaterThan(PLAIN_STATES.length)
    for (const first of drawn) {
      for (const later of drawn) {
        const shapes = [
          `${WORDS}\n\n${first}\n${later}`,
          `${first}\n\n${WORDS}\n\n${later}`,
          `${WORDS}\n\n${first}\n\n${MORE}\n\n${later}`,
          // Review dupline r2, R1: another thread's line right before a line with no words of its own.
          `${MORE}\n\n${other}\n${first}\n\n${WORDS}\n\n${later}`,
          `${MORE}\n\n${other}\n\n${first}\n\n${WORDS}\n\n${later}`,
        ]
        for (const raw of shapes) {
          const { reads } = readTurnBlocks([raw], REPLY_READ), kept = reads.flatMap((r) => r.cards).filter((c) => c.part?.trim())
          expect(reads.flatMap((r) => r.errors), raw).toEqual([])
          const pieces = chatCards(raw)!.pieces
          expect(pieces.flatMap((p) => (p.kind === 'card' ? p.text.split('\n\n').map((x) => [p.thread, x]) : [[p.text]])), raw).toEqual(kept.map((c) => [c.thread, c.part]))
        }
      }
    }
  })

  it('three lines: the first is read, the two later ones are told in one error; a later line with words is told they went on no card', () => {
    const [a, b, c] = [tag(`thread="${A}" state="working"`), tag(`thread="${A}" state="answered" title="Herb bed"`), tag(`thread="${A}" state="waiting"`)]
    const three = readCardTags(`${WORDS}\n\n${a}\n${b}\n${c}`, REPLY_READ)
    expect(three.cards).toEqual([{ thread: A, state: 'working', part: WORDS }])
    expect(three.errors).toEqual([once(3)])
    const lost = readCardTags(`${WORDS}\n\n${a}\n\n${MORE}\n\n${b}`, REPLY_READ)
    expect(lost.cards).toEqual([{ thread: A, state: 'working', part: WORDS }])
    // Only the later line's words went on no card: the read line's are filed, so it is never asked for them again (m1).
    expect(lost.errors).toEqual([`${once(2)}${LATER_WORDS_ON_NO_CARD}`])
    // Lines with no words first, then three more: the first with words is read, the others are told in one error.
    const late = readCardTags(`${a}\n${c}\n\n${WORDS}\n\n${b}\n${c}`, REPLY_READ)
    expect(late.cards).toEqual([{ thread: A, state: 'answered', title: 'Herb bed', part: WORDS }])
    expect(late.errors).toEqual([`4 card lines name ${A}: the first with words above it was read, the others were not`])
  })
})

describe('a merge or a decision among them keeps today\'s rule: every line of the slot is refused', () => {
  const merge = (to: string) => tag(`thread="${A}" merge="${to}"`)
  const needs = tag(`thread="${A}" state="needs" ask="Which bed gets the mint?" options="North (recommended);South" kind="choice" why="Only you know the shade"`)
  const done = tag(`thread="${A}" state="done" needs="nothing"`)
  const plain = tag(`thread="${A}" state="working"`)
  const decisionMerge = tag(`thread="${A}" merge="${B}" state="needs" ask="Wire or wood?" options="Wire (recommended);Wood" kind="choice" why="He picks the fence"`)
  it.each([
    ['two merges to two targets', [merge(B), merge(C)]],
    ['a merge beside two plain lines', [merge(B), plain, tag(`thread="${A}" state="answered"`)]],
    ['two decisions', [needs, needs.replace('North', 'East')]],
    ['a decision and a plain line', [needs, plain]],
    ['a plain line and a decision', [plain, needs]],
    ['a close and a plain line', [done, plain]],
    ['a plain line and a close', [plain, done]],
    ['a plain line and a decision merge line', [plain, decisionMerge]],
  ])('%s: none of them is read', (_name, lines) => {
    const read = readCardTags(`${WORDS}\n\n${lines.join('\n')}\n${tag(`thread="${C}" state="answered"`)}`, REPLY_READ)
    expect(read.cards.map((c) => c.thread)).toEqual([C])
    expect(read.errors).toHaveLength(1)
    expect(read.errors[0]).toMatch(new RegExp(`^\\d card lines name ${A} and only one of them can stand(?!: the first was read)`))
    expect(read.unread.map((u) => u.thread)).toContain(A)
  })
})
