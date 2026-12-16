/**
 * The strip of Walnut's lines is idempotent in ONE pass: strip(strip(x)) === strip(x) (2026-12-16, the phone's fuzz:
 * 166 of 40,000 replies changed on a second pass). The server strips a reply once when it parses history and a client
 * strips the saved text again, so a line a second pass takes out showed while the reply streamed and went when the
 * turn ended. Each cause is fixed in the rule that had it (internal-lines.ts, message-about.ts, turn-end-marker.ts):
 * a kept block judged by the report's fields that go anyway; the Brief cut after the block search; a rule line between
 * parts of the report; wrapper pairs that go read as lines; a tasks line or a wrapper between a field and the list
 * under it; a tag kept in code whose fence went; every tasks line and a run of markers taken in one read; report
 * fields the thread list rule leaves at the end. No loop: a second pass would hide a new cause (the owner, 2026-12-16).
 *
 * The guard over the class: generated replies (two seeds, the same every run) of every line shape the strip reads,
 * through every entry point a screen uses, each option of it; and no word a first pass shows is taken by a second.
 * With the thread list hidden (experiment threads_list_hidden) a residue of the list rule's own keep choice remains
 * (stage3/hidefix-port.md, "Known residue"): it is a ratchet, never more. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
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
function replies(seed: number, count: number, shapes: readonly string[] = SHAPES): string[] {
  let s = seed
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return Array.from({ length: count }, () => Array.from({ length: 2 + Math.floor(rnd() * 8) }, () => shapes[Math.floor(rnd() * shapes.length)]).join('\n'))
}

const STRIPS: Array<[string, boolean, (x: string) => string]> = [
  ['stripInternalLines', false, (x) => stripInternalLines(x)],
  ['stripInternalLines, kept wrappers dropped', false, (x) => stripInternalLines(x, false, { keptBlockWrappers: 'drop' })],
  ['stripInternalLines, list hidden', true, (x) => stripInternalLines(x, false, { listHidden: true, keptBlockWrappers: 'drop' })],
  ['stripTurnMarker', false, (x) => stripTurnMarker(x, false, false)],
  ['stripTurnMarker, list hidden', true, (x) => stripTurnMarker(x, false, true)],
  ['splitInternalLines', false, (x) => splitInternalLines(x).text],
  ['splitInternalLines, list hidden', true, (x) => splitInternalLines(x, true).text],
]
/** The list rule's own residue with the thread list hidden, over REPLIES: only ever lower (a ratchet). */
const LIST_RESIDUE_MAX = 34
const REPLIES = [ASK, NOW, BRIEF, ...replies(1216, 10000), ...replies(7, 10000)]
/**
 * The same shapes with the tasks tag written over three lines (2026-12-16, the phone's review: a field's value carried
 * on under such a tag stayed on the first pass and went on the second; REPLIES holds only the one-line tag). Its own
 * set, so REPLIES (the phone runs the same seeds) stays as it is.
 */
const SPAN_TAG = '<walnut-about\ntasks="mvm0n3bu-6910"\n/>'
const SPAN_REPLIES = [...replies(1216, 5000, SHAPES.map((x) => (x.startsWith('<walnut-about') ? SPAN_TAG : x))), ...replies(7, 5000, [...SHAPES, SPAN_TAG])]
/** The list rule's own residue with the thread list hidden, over SPAN_REPLIES: only ever lower (a ratchet). */
const SPAN_LIST_RESIDUE_MAX = 19
/** A line of the session's own words among the shapes: what no strip may take on a second pass. */
const WORDS_LINE = /^(?:Watered|The hedge|Mulch|See \/home|Here is|Two things|All good|- compost|1\. dig)/

describe('the strip is idempotent in one pass (finding 4 of the phone review, 2026-12-16)', () => {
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

  it('every tasks line and a run of markers go in one read', () => {
    expect(stripTurnMarker(`${WORDS}\n<walnut-about tasks="mvm0n3bu-6910"/>\nMulch next.\n<walnut-about tasks="mvm0n3bu-6910"/>`)).toBe(`${WORDS}\nMulch next.`)
    expect(stripTurnMarker(`${WORDS}\n<walnut-turn status="agent-ack"/>\n\n<walnut-turn status="agent-ack"/>`)).toBe(WORDS)
  })

  it.each(STRIPS)('%s: one pass, and a second changes nothing, over generated replies', (_name, listHidden, strip) => {
    const changed = REPLIES.filter((x) => { const once = strip(x); return strip(once) !== once })
    if (listHidden) expect(changed.length).toBeLessThanOrEqual(LIST_RESIDUE_MAX)
    else expect(changed.slice(0, 3)).toEqual([])
  })

  it('a field\'s value carried on under a tasks tag of three lines: one pass, as under the one-line tag', () => {
    const x = 'Words.\nFOR_USER_NEXT: mulch\n<walnut-about\ntasks="mvm0n3bu-6910"\n/>\n  carried on value'
    const once = stripTurnMarker(x)
    expect(once).toBe('Words.')
    expect(stripTurnMarker(once)).toBe(once)
  })

  it.each(STRIPS)('%s: one pass over generated replies with the tasks tag over three lines', (_name, listHidden, strip) => {
    const changed = SPAN_REPLIES.filter((x) => { const once = strip(x); return strip(once) !== once })
    if (listHidden) expect(changed.length).toBeLessThanOrEqual(SPAN_LIST_RESIDUE_MAX)
    else expect(changed.slice(0, 3)).toEqual([])
  })

  it.each(STRIPS)('%s: no word a first pass shows is taken by a second', (_name, _listHidden, strip) => {
    const taken: string[] = []
    for (const x of REPLIES) {
      const once = strip(x)
      const words = once.split('\n').filter((l) => WORDS_LINE.test(l.trim()))
      const twice = strip(once).split('\n')
      if (words.some((w) => !twice.includes(w))) taken.push(x)
    }
    expect(taken.slice(0, 3)).toEqual([])
  })

  it('the saved row as a client draws it is the client\'s strip of the reply as written (the server strips first)', () => {
    const differ: string[] = []
    for (const x of REPLIES.slice(0, 8000)) {
      if (stripTurnMarker(splitInternalLines(x).text, false) !== stripTurnMarker(x, false)) differ.push(x)
    }
    expect(differ.slice(0, 3)).toEqual([])
  })
})

describe('the phone runs the same guard', () => {
  it('its test uses the same generator, seeds and residue ratchet (ios-native/WalnutTests/InternalLinesIdempotentTests.swift)', () => {
    const swift = fs.readFileSync(path.join(import.meta.dirname, '../../ios-native/WalnutTests/InternalLinesIdempotentTests.swift'), 'utf8')
    expect(swift).toContain('Replies.replies(seed: 1216, count: 10000) + Replies.replies(seed: 7, count: 10000)')
    expect(swift).toContain(`listResidueMax = ${LIST_RESIDUE_MAX}`)
    expect(swift).toContain(`spanListResidueMax = ${SPAN_LIST_RESIDUE_MAX}`)
    expect(swift).toContain(JSON.stringify(SPAN_TAG))
    for (const shape of SHAPES) if (shape) expect(swift, shape).toContain(JSON.stringify(shape).replaceAll('\u00b7', '\\u{00B7}'))
  })
})
