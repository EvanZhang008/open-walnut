/**
 * Experiment threads_list_hidden (src/lib/thread-list-lines.ts, src/core/sessions/thread-list-stop.ts; the lead,
 * 2026-12-14): an agent's own list of thread ids and states never shows, a line of it that waits on him included;
 * off, today's rule byte for byte. The shapes are in tests/fixtures/internal-lines/list-hidden-cases.json (the
 * shape of cases.json: `shown` with the switch on, `off` with it off), a fixture the phone does not read yet.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import * as internalLines from '../../src/lib/internal-lines.js'
import { splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines.js'
import * as listLines from '../../src/lib/thread-list-lines.js'
import { listLineSoFar } from '../../src/lib/thread-list-lines.js'
import * as listHide from '../../src/lib/thread-list-hide.js'
import { holdsThreadList, onlyThreadList, threadListPart } from '../../src/lib/thread-list-hide.js'
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { chatCardPieces } from '../../src/lib/card-chat-pieces.js'
import { CARD_TAG_NAME } from '../../src/lib/card-tag.js'

interface Case { label: string; text: string; shown: string; off: string }
const cases = JSON.parse(fs.readFileSync('tests/fixtures/internal-lines/list-hidden-cases.json', 'utf8')) as Case[]


describe('threads_list_hidden: the shapes of an agent\'s own thread list', () => {
  for (const c of cases) {
    it(`on: ${c.label}`, () => {
      expect(stripInternalLines(c.text, false, { listHidden: true })).toBe(c.shown)
      expect(stripTurnMarker(c.text, false, true)).toBe(c.shown)
    })
    it(`off, today's rule: ${c.label}`, () => {
      expect(stripInternalLines(c.text, false, { listHidden: false })).toBe(c.off)
      expect(stripInternalLines(c.text)).toBe(c.off)
    })
  }

  it('the switch is an argument: the module holds no reader of it', () => {
    for (const mod of [internalLines, listLines, listHide]) expect(Object.keys(mod).filter((k) => /reader|listhidden/iu.test(k))).toEqual([])
  })

  it('on, never a reply into nothing: every shape keeps words', () => {
    for (const c of cases) if (c.text.trim()) expect(c.shown.trim(), c.label).not.toBe('')
  })

  it('on, no line he reads starts with a raw thread id and its list fields', () => {
    for (const c of cases) {
      if (c.label.includes('code block')) continue
      for (const line of c.shown.split('\n')) expect(listLines.isThreadListLine(line), `${c.label}: ${line}`).toBe(false)
    }
  })

  it('on, what it hides is folded for a developer like any hidden line (splitInternalLines)', () => {
    const c = cases.find((x) => x.label.includes('with a line that waits on him'))!
    const split = splitInternalLines(c.text, true)
    expect(split.text).toBe(c.shown)
    expect(split.hidden).toContain('th-00000000aa01: needs')
  })
})

describe('holdsThreadList: what the Stop hook sends back, the hide\'s own rule', () => {
  it('exactly when the hide takes a list line out of what he reads', () => {
    for (const c of cases) {
      const takesOut = stripInternalLines(c.text, false, { listHidden: true }) !== stripInternalLines(c.text, false, { listHidden: false })
        && c.shown.split('\n').length < c.off.split('\n').length
      expect(holdsThreadList(c.text), c.label).toBe(takesOut)
    }
    expect(holdsThreadList(cases.find((x) => x.label.startsWith('wrapped'))!.text)).toBe(true)
  })

  it('never a list that is the whole answer (kept without ids), nor a line today already hides', () => {
    expect(holdsThreadList(cases[0].text)).toBe(false)
    expect(holdsThreadList(cases.find((x) => x.label.startsWith('a list he asked for'))!.text)).toBe(false)
    expect(holdsThreadList('Done.\n<walnut-about thread="th-00000000aa01"/>')).toBe(false)
    expect(holdsThreadList('Done.\n<walnut-status thread="th-00000000aa01" state="working">beds</walnut-status>')).toBe(false)
    expect(holdsThreadList(cases.find((x) => x.label.startsWith('after an answer, no line'))!.text)).toBe(false)
  })

  it('never prose: a title-first sentence or one status-shaped sentence', () => {
    expect(holdsThreadList('Garden lights (th-00000000aa04): working on the wiring now, half done.')).toBe(false)
    expect(holdsThreadList('th-00000000aa02: answered, the seeds are ordered and arrive Friday.')).toBe(false)
    expect(holdsThreadList('th-00000000aa02: needs your pick between wire and wood, see the card.')).toBe(false)
  })

  it('never code, prose naming a thread, or a card line', () => {
    expect(holdsThreadList(cases.find((x) => x.label.includes('code block'))!.text)).toBe(false)
    expect(holdsThreadList(cases.find((x) => x.label.startsWith('prose'))!.text)).toBe(false)
    expect(holdsThreadList(`The beds are dug.\n<${CARD_TAG_NAME} thread="th-00000000aa01" state="answered"/>`)).toBe(false)
    expect(holdsThreadList('')).toBe(false)
  })
})

describe('threads_list_hidden: a card part that is only the list draws no card (card-chat-pieces.ts)', () => {
  const BEDS = 'th-00000000ee01'
  const SEEDS = 'th-00000000ee03'
  const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
  const LIST = `th-00000000ee02: needs | wire or wood | unknown\n${SEEDS}: answered | title Seed order | seeds ordered | unknown`
  const REPLY = ['The tomato beds are dug.', '', tag(`thread="${BEDS}" state="answered" title="Tomato beds"`), LIST, tag(`thread="${BEDS}" merge="${SEEDS}"`)].join('\n')

  it('on: one card, the body\'s', () => {
    expect(onlyThreadList(LIST, false, true)).toBe(true)
    expect(onlyThreadList(LIST, false, false)).toBe(false)
    expect(chatCardPieces(REPLY, false, true)?.map((p) => (p.kind === 'card' ? `card:${p.thread}` : 'words'))).toEqual([`card:${BEDS}`])
  })

  it('off: the merge line\'s card holds the list, as today', () => {
    const pieces = chatCardPieces(REPLY)
    expect(pieces?.map((p) => (p.kind === 'card' ? `card:${p.thread}` : 'words'))).toEqual([`card:${BEDS}`, `card:${BEDS}`])
    expect(pieces?.[1]?.text).toContain('th-00000000ee02: needs')
  })
})

describe('threads_list_hidden: no raw id flashes while a reply streams in (review r2, 2026-12-14)', () => {
  const RAW_ID = /th-[0-9a-f]/u
  const STREAMED = [
    'The beds are dug.\n\n- th-1a2b3c4d: needs | wire or wood | unknown\n- th-5e6f7a8b: answered | title Seeds | ordered | unknown\n',
    'I finished both.\n\n- th-1a2b3c4d: done | merged https://example.com/pr/1 | unknown\n- th-5e6f7a8b: done | report at /home/u/r.html | unknown\n\nNext I clean up.',
    'Here is where your threads stand:\n\n- th-1a2b3c4d: working | login fix\n- th-5e6f7a8b: needs | pick the database',
    'Done.\n\n- Garden lights (th-1a2b3c4d): working | wiring | unknown\n- **th-5e6f7a8b**: needs | pick | unknown',
    // Review r3: a backtick or `Thread ` before the id let part of it flash.
    'Done.\n\n- **th-1a2b3c4d**: needs | pick | unknown\n- `th-5e6f7a8b`: working | x | unknown',
    'Done.\n\n- Thread th-1a2b3c4d: needs | pick | unknown',
    'Done.\n\n1. th-1a2b3c4d: needs | pick | unknown\n2. th-5e6f7a8b: working | x | unknown',
  ]
  for (const text of STREAMED) {
    it(`no prefix shows an id: ${text.slice(0, 32)}`, () => {
      for (let n = 1; n <= text.length; n++) {
        const shown = stripTurnMarker(text.slice(0, n), true, true)
        expect(RAW_ID.test(shown), `prefix ${n}: ${JSON.stringify(shown)}`).toBe(false)
      }
      expect(stripTurnMarker(text, true, true)).toBe(stripTurnMarker(text, false, true))
    })
  }

  it('words shown are never taken back: a list before the prose, a sentence ending `(` (review r3)', () => {
    for (const text of [
      '- th-1a2b3c4d: needs | wire or wood | unknown\n- th-5e6f7a8b: working | login | unknown\n\nThe beds are dug, and I water them next.',
      'I merged it into the login thread (th-1a2b3c4d), done.',
    ]) {
      let prev = ''
      for (let n = 1; n <= text.length; n++) {
        const shown = stripTurnMarker(text.slice(0, n), true, true)
        expect(shown.startsWith(prev.trimEnd()), `prefix ${n}: ${JSON.stringify(prev)} -> ${JSON.stringify(shown)}`).toBe(true)
        prev = shown
      }
      expect(prev).toBe(stripTurnMarker(text, false, true))
    }
  })

  it('a wrapper tag pair the hide leaves empty goes with the list; one empty before stays', () => {
    const text = 'The beds are dug.\n\n<walnut-turn-status>\n- th-1a2b3c4d \u00b7 waiting \u00b7 the trellis wood is on order\n- th-5e6f7a8b \u00b7 waiting \u00b7 pick the seed mix\n</walnut-turn-status>'
    expect(stripInternalLines(text, false, { listHidden: true })).toBe('The beds are dug.')
    const mid = 'The beds are dug.\n\n<walnut-turn-status>\n- th-1a2b3c4d \u00b7 waiting \u00b7 the trellis wood\n</walnut-turn-status>\n\nNext I water them.'
    expect(stripInternalLines(mid, false, { listHidden: true })).toBe('The beds are dug.\n\nNext I water them.')
    const empty = 'The beds are dug.\n\n<walnut-note>\n</walnut-note>\n\n- th-1a2b3c4d: needs | pick | unknown\n\nNext I water them.'
    expect(stripInternalLines(empty, false, { listHidden: true })).toBe('The beds are dug.\n\n<walnut-note>\n</walnut-note>\n\nNext I water them.')
    // Off: today's rule, the pair and its lines as they are.
    expect(stripInternalLines(mid, false, { listHidden: false })).toBe(stripInternalLines(mid))
  })

  it('a line waits only while it may still become a list line', () => {
    for (const line of ['- ', '- t', '- th-1a', '- th-1a2b3c4d', '- th-1a2b3c4d: ', '- th-1a2b3c4d: nee', '- th-1a2b3c4d: needs ', '- **th-1a2b3c4d**: done', 'Garden lights (th-1a2b3c4d', 'Garden lights (th-1a2b3c4d): working',
      '1', '12', '- Thr', '- Thread', '- Thread th-1a', '- `th-5e', '- **`th-5e']) {
      expect(listLineSoFar(line), line).toBe(true)
    }
    for (const line of ['- the beds', '- th-1a2b3c4d: needs, pick wire', '- th-1a2b3c4d: the login thread', 'Garden lights (th-1a2b3c4d): working on the wiring', '| th-1a2b3c4d | needs', '> th-1a2b3c4d: needs']) {
      expect(listLineSoFar(line), line).toBe(false)
    }
  })

  it('off, streaming is today\'s rule: an id streams out as written', () => {
    expect(stripTurnMarker('The beds are dug.\n\n- th-1a2b3c4d: nee', true, false)).toBe(stripTurnMarker('The beds are dug.\n\n- th-1a2b3c4d: nee', true))
  })
})

describe('threads_list_hidden: a card part that is only the list keeps its proof and the reply\'s only words', () => {
  const A = 'th-00000000aa01'
  const B = 'th-00000000aa02'
  const end = (id: string, state = 'answered') => `<${CARD_TAG_NAME} thread="${id}" state="${state}" latest="Seeds are in"/>`

  it('a part whose list line holds a link the reply keeps nowhere else: its card keeps the line, without its id', () => {
    const reply = `The seeds are in, ordered from the shop.\n${end(A)}\n- th-1a2b3c4d: done | merged https://example.com/pr/1 | unknown\n${end(B, 'done')}`
    const pieces = chatCardPieces(reply, false, true)
    expect(pieces?.map((p) => (p.kind === 'card' ? `${p.thread}:${p.text}` : 'words'))).toEqual([
      `${A}:The seeds are in, ordered from the shop.`, `${B}:- done | merged https://example.com/pr/1`,
    ])
    expect(stripInternalLines(reply, false, { listHidden: true })).toContain('https://example.com/pr/1')
  })

  it('a reply that is only list parts: each card keeps its list, without ids', () => {
    const reply = `- th-1a2b3c4d: done | x | unknown\n${end(A)}\n- th-5e6f7a8b: needs | y | unknown\n${end(B, 'done')}`
    expect(chatCardPieces(reply, false, true)?.map((p) => (p.kind === 'card' ? `${p.thread}:${p.text}` : 'words'))).toEqual([`${A}:- done | x`, `${B}:- needs | y`])
  })

  it('threadListPart: null for a part with words of its own or with the switch off', () => {
    expect(threadListPart('The beds are dug.\n- th-1a2b3c4d: done | x | unknown', 'The beds are dug.', false, true)).toBeNull()
    expect(threadListPart('- th-1a2b3c4d: done | x | unknown', 'Done.\n- th-1a2b3c4d: done | x | unknown', false, false)).toBeNull()
    expect(threadListPart('- th-1a2b3c4d: done | x | unknown', 'Done.\n- th-1a2b3c4d: done | x | unknown', false, true)).toBe('')
  })
})
