/**
 * The strip of Walnut's lines is idempotent: strip(strip(x)) === strip(x) for every input (2026-12-16, the phone's
 * fuzz: 166 of 40,000 replies changed on a second pass). The server strips a reply once when it parses history and
 * a client strips the saved text again, so a line a second pass takes out showed while the reply streamed and went
 * when the turn ended. Two root causes are fixed in the rule itself (a kept block judged by the report's fields that
 * go anyway; the Brief cut after the block search), and the whole class by internal-lines.ts untilSettled: a whole
 * text is stripped until it settles, so what the user reads is decided by the lines he reads.
 *
 * The guard over the class: generated replies (seeded, the same every run) of every line shape the strip reads, through
 * every entry point a screen uses, each option of it. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines'
import { stripTurnMarker } from '../../src/lib/turn-end-marker'

const ASK = 'Watered the beds. The hedge is cut.\n\nth-1b2c3d4e5f60: working | the beds\nFOR_USER_ASK: wire or wood?'
const NOW = 'Watered the beds. The hedge is cut.\n\nth-1b2c3d4e5f60: working | the beds\nFOR_USER_NOW: /home/garden/plan.md'
const BRIEF = 'Watered the beds. The hedge is cut.\n\nth-1b2c3d4e5f60: done | the beds\n\nFOR_USER_BRIEF: the beds\nAll good.'
const WORDS = 'Watered the beds. The hedge is cut.'

/** Every shape of line the strip reads: words, thread lines and items, headings, report fields, tags, wrappers, code. */
const SHAPES = [
  'Watered the beds.', 'The hedge is cut.', 'Mulch goes on next week?', 'See /home/garden/beds.md for the plan.',
  'Here is where they stand:', 'Two things. Both done.', WORDS, 'All good.', '', '', '',
  'th-1b2c3d4e5f60: working | the beds', 'th-2c3d4e5f6071: done · the hedge', '- th-1b2c3d4e5f60: answered',
  '- th-3d4e5f607182 (compost): waits for your review', 'th-1b2c3d4e5f60: needs | oak or pine?',
  'th-2c3d4e5f6071: done | see /home/garden/hedge.md', 'Threads:', '## Thread status', '**Open threads**',
  'FOR_USER_STATE: working', 'FOR_USER_ASK: wire or wood?', 'FOR_USER_NOW: /home/garden/plan.md', 'FOR_USER_BRIEF: the beds',
  'FOR_USER_NEXT: mulch', '  carried on value', 'FOR_USER_STATE:', '<walnut-turn status="agent-ack"/>', '<walnut-turn-status>',
  '</walnut-turn-status>', '<garden-status>', '</garden-status>', '<walnut-card thread="th-00000000be01" state="done" summary="x"/>',
  '<walnut-about tasks="mvm0n3bu-6910"/>', '[v16908844] Watered.', '```', '    indented code', '- compost the leaves', '1. dig', '---',
]

/** A seeded generator (mulberry32): the same replies every run. */
function replies(seed: number, count: number): string[] {
  let s = seed
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return Array.from({ length: count }, () => Array.from({ length: 2 + Math.floor(rnd() * 8) }, () => SHAPES[Math.floor(rnd() * SHAPES.length)]).join('\n'))
}

const STRIPS: Array<[string, (x: string) => string]> = [
  ['stripInternalLines', (x) => stripInternalLines(x)],
  ['stripInternalLines, kept wrappers dropped', (x) => stripInternalLines(x, false, { keptBlockWrappers: 'drop' })],
  ['stripInternalLines, list hidden', (x) => stripInternalLines(x, false, { listHidden: true, keptBlockWrappers: 'drop' })],
  ['stripTurnMarker', (x) => stripTurnMarker(x, false, false)],
  ['stripTurnMarker, list hidden', (x) => stripTurnMarker(x, false, true)],
  ['splitInternalLines', (x) => splitInternalLines(x).text],
  ['splitInternalLines, list hidden', (x) => splitInternalLines(x, true).text],
]

describe('the strip is idempotent (finding 4 of the phone review, 2026-12-16)', () => {
  it('a thread block is not kept for a question or a path in the report\'s fields, which go anyway: hidden in both passes', () => {
    expect(stripInternalLines(ASK)).toBe(WORDS)
    expect(stripInternalLines(NOW)).toBe(WORDS)
  })

  it('the Brief is the report\'s end before a block is looked for: the block above it goes in the first pass', () => {
    expect(stripInternalLines(BRIEF)).toBe(WORDS)
  })

  it('a block that waits on him in its own lines still stays (the keep rule reads the block, not the fields)', () => {
    const asks = 'Watered the beds. The hedge is cut.\n\nth-1b2c3d4e5f60: needs | oak or pine?\nFOR_USER_STATE: working'
    expect(stripInternalLines(asks)).toBe('Watered the beds. The hedge is cut.\n\nth-1b2c3d4e5f60: needs | oak or pine?')
  })

  it.each(STRIPS)('%s: a second pass changes nothing, over generated replies', (_name, strip) => {
    const changed: string[] = []
    for (const x of [ASK, NOW, BRIEF, ...replies(1216, 4000)]) {
      const once = strip(x)
      if (strip(once) !== once) changed.push(x)
    }
    expect(changed.slice(0, 3)).toEqual([])
  })

  it('the saved row as a client draws it is the client\'s strip of the reply as written (the server strips first)', () => {
    const differ: string[] = []
    for (const listHidden of [false, true]) {
      for (const x of [ASK, NOW, BRIEF, ...replies(2026, 3000)]) {
        if (stripTurnMarker(splitInternalLines(x, listHidden).text, false, listHidden) !== stripTurnMarker(x, false, listHidden)) differ.push(x)
      }
    }
    expect(differ.slice(0, 3)).toEqual([])
  })
})
