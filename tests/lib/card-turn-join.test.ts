/**
 * One turn, one thread, its words from several messages (src/lib/card-turn.ts joinTurnWords;
 * threads_reply_is_card). 2026-12-06, real use: in 24 of 976 turns with card lines a second message
 * of the turn (after a Stop hook that is not Walnut's sent it on) added a few sentences under the
 * thread's line again, and the card kept only those. The rule: over a result, later words are added
 * below; they replace only holding words or words they rewrite (REWRITE_SHARE).
 *
 * The cases are shared (tests/fixtures/internal-lines/turn-join-cases.json, ASCII with escapes, for
 * the phone's twin): each through the turn-end write's reading (readCardTurn, then turnWordsOf and
 * withTurnParts) and, for a turn with opening lines, through the live card (cardStreamParts), which
 * must end on the same words. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag.js'
import { joinTurnWords, readCardTurn, REWRITE_SHARE, rewriteShare, turnWordsOf, withTurnParts, type TurnJoin } from '../../src/lib/card-turn.js'
import { cardStreamParts } from '../../src/lib/card-stream.js'

interface Case { label: string; messages: string[]; words: Record<string, string>; joins: Record<string, TurnJoin[]> }
const RAW = fs.readFileSync(path.join(import.meta.dirname, '../fixtures/internal-lines/turn-join-cases.json'), 'utf8')
const CASES = JSON.parse(RAW) as Case[]

describe('the shared cases', () => {
  it('cover every way a later message joins, and every case is ASCII', () => {
    const joins = new Set(CASES.flatMap((c) => Object.values(c.joins).flat()))
    expect([...joins].sort()).toEqual(['added', 'first', 'replaced_holding', 'rewrite'])
    // The file is ASCII: its Chinese words are escapes (the phone's twin reads the same bytes).
    expect(RAW).toMatch(/^[\x20-\x7e\n]*$/)
    expect(CASES.some((c) => /[\u4e00-\u9fff]/u.test(c.messages.join('')))).toBe(true)
  })

  for (const c of CASES) {
    it(c.label, () => {
      const reads = readCardTurn(c.messages, { reply: true })
      for (const [thread, words] of Object.entries(c.words)) {
        expect(turnWordsOf(reads, thread), thread).toEqual({ words, joins: c.joins[thread] })
        // The turn-end write: the newest line's card carries the turn's words for its thread.
        const newest = [...reads].reverse().flatMap((r) => r.cards).find((x) => x.thread === thread)!
        expect(withTurnParts([newest], reads)[0]!.part?.trim() || words, thread).toBe(words)
      }
      // The live card ends on the words the card keeps (a turn with opening lines streams).
      const live = cardStreamParts(c.messages)
      for (const p of live) if (p.closed && c.words[p.thread] !== undefined) expect(p.words, `live ${p.thread}`).toBe(c.words[p.thread])
    })
  }
})

describe('the rewrite measure', () => {
  const ANS = 'The raised bed takes 40 cm of soil: two parts topsoil to one part compost, over a layer of cardboard. Water it in well after filling and let it settle for a week before planting.'
  it('the share of the earlier words found again in the later ones, white space aside', () => {
    expect(rewriteShare(ANS, ANS)).toBe(1)
    expect(rewriteShare(ANS, ANS.replace(/ /g, '  '))).toBe(1)
    expect(rewriteShare(ANS, 'Something else entirely, about the hose by the shed.')).toBe(0)
    expect(rewriteShare('short', 'short')).toBe(0)
    expect(rewriteShare(ANS, ANS.replace('a week', 'ten days'))).toBeGreaterThanOrEqual(REWRITE_SHARE)
  })
  it('a later text that holds the earlier one whole and more rewrites it (it says it all again)', () => {
    expect(joinTurnWords([{ words: ANS, held: false }, { words: `${ANS} Cover it with fleece if frost comes.`, held: false }])).toEqual({ words: `${ANS} Cover it with fleece if frost comes.`, joins: ['first', 'rewrite'] })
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
  it('over holding words the new words take their place once they come', () => {
    const hold = [cardOpenLine(A), 'Checking the chart.', cardTagLine(A, 'working')].join('\n')
    expect(cardStreamParts([hold, cardOpenLine(A)])[0]!.words).toBe('Checking the chart.')
    expect(cardStreamParts([hold, `${cardOpenLine(A)}\n${ANS}`])[0]!.words).toBe(ANS)
  })
})
