/**
 * Experiment threads_list_hidden (src/lib/thread-list-lines.ts, src/core/sessions/thread-list-stop.ts; the lead,
 * 2026-12-14): an agent's own list of thread ids and states never shows, a line of it that waits on him included;
 * off, today's rule byte for byte. The shapes are in tests/fixtures/internal-lines/list-hidden-cases.json (the
 * shape of cases.json: `shown` with the switch on, `off` with it off), which the phone's port reads too
 * (ios-native/Walnut/Timeline/ThreadListLines.swift, WalnutTests/ThreadListHiddenCasesTests.swift).
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import * as internalLines from '../../src/lib/internal-lines.js'
import { splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines.js'
import * as listLines from '../../src/lib/thread-list-lines.js'
import { listLineSoFar } from '../../src/lib/thread-list-lines.js'
import * as listHide from '../../src/lib/thread-list-hide.js'
import { listPiecesAsShown, threadListSendBack } from '../../src/lib/thread-list-hide.js'
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { chatCardPieces, chatCards } from '../../src/lib/card-chat-pieces.js'
import { CARD_TAG_NAME } from '../../src/lib/card-tag.js'
import { THREAD_STATE } from '../../src/lib/thread-line-patterns.js'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental.js'
import path from 'node:path'
import { quotedStrings } from '../helpers/source-literals.js'

/** `offDrawn`: what the screen draws with the switch off where it is not `off` (stripTurnMarker also takes a kept
 * block's made-up wrapper tag out, kept-wrapper-cases.json). */
interface Case { label: string; text: string; streaming?: boolean; shown: string; off: string; offDrawn?: string }
const cases = JSON.parse(fs.readFileSync('tests/fixtures/internal-lines/list-hidden-cases.json', 'utf8')) as Case[]
/** The Stop hook sends the reply back for a list line the hide takes out (threadListSendBack `list`). */
const sendsList = (text: string) => threadListSendBack(text) === 'list'


describe('threads_list_hidden: the shapes of an agent\'s own thread list', () => {
  for (const c of cases) {
    it(`on: ${c.label}`, () => {
      expect(stripInternalLines(c.text, false, { listHidden: true })).toBe(c.shown)
      expect(stripTurnMarker(c.text, false, true)).toBe(c.shown)
    })
    it(`off, today's rule: ${c.label}`, () => {
      expect(stripInternalLines(c.text, false, { listHidden: false })).toBe(c.off)
      expect(stripInternalLines(c.text)).toBe(c.off)
      if (!c.streaming) expect(stripTurnMarker(c.text)).toBe(c.offDrawn ?? c.off)
    })
  }

  it('a case names what the screen draws off only where it differs from today\'s strip', () => {
    expect(cases.some((c) => c.offDrawn !== undefined)).toBe(true)
    for (const c of cases) if (c.offDrawn !== undefined) expect(c.offDrawn).not.toBe(c.off)
  })

  it('the phone runs the same cases, on and off', () => {
    const swift = fs.readFileSync('ios-native/WalnutTests/ThreadListHiddenCasesTests.swift', 'utf8')
    expect(swift).toContain('tests/fixtures/internal-lines/list-hidden-cases.json')
    expect(swift).toMatch(/listHidden: true\), c\.shown/u)
    expect(swift).toMatch(/listHidden: false\), c\.off/u)
    // Where the phone draws a reply, it draws what the server's stripTurnMarker does.
    expect(swift).toMatch(/TimelineTurnMarker\.strip\(c\.text, listHidden: false\), drawnOff\(c\)/u)
  })

  it('the phone\'s state words are the server\'s, in order (THREAD_STATE, STATE_WORDS)', () => {
    const swift = fs.readFileSync('ios-native/Walnut/Timeline/ThreadListLines.swift', 'utf8')
    const list = /static let stateWords = \[([^\]]*)\]/u.exec(swift)
    expect(list, 'ThreadListLines.stateWords').not.toBeNull()
    const unescape = (t: string) => t.replace(/\\u\{([0-9A-Fa-f]+)\}/gu, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    const phone = [...list![1].matchAll(/"((?:[^"\\]|\\.)*)"/gu)].map((m) => unescape(m[1]))
    const options = /^\^\(\?:([^)]*)\)/u.exec(THREAD_STATE.source)![1].split('|').map((o) => JSON.parse(`"${o}"`) as string)
    expect(phone).toEqual(options)
    const server = fs.readFileSync('src/lib/thread-list-lines.ts', 'utf8')
    const words = /const STATE_WORDS = \[([^\]]*)\]/u.exec(server)![1]
    expect(phone).toEqual(quotedStrings(words))
  })

  it('the phone\'s switch is an experiment of the server\'s (the iOS test package carries no experimental.ts)', () => {
    const swift = fs.readFileSync('ios-native/Walnut/Timeline/ThreadListLines.swift', 'utf8')
    const id = /static let experimentID = "([a-z0-9_]+)"/u.exec(swift)?.[1]
    expect(id).toBe('threads_list_hidden')
    expect(EXPERIMENTAL_FEATURES.map((f) => f.id as string)).toContain(id)
  })

  it('every place the phone draws or reads a reply\'s words passes the switch, never a global', () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])
    const CALL = /\b(?:TimelineTurnMarker\.strip|TimelineTurnMarker\.stripLive|SessionOwedRows\.words|InternalLines\.strip|hiddenLines\(of)\(/u
    const missing = walk('ios-native/Walnut').flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
      .map((l, i) => ({ f, n: i + 1, l: l.trim() }))
      .filter((c) => !c.l.startsWith('//') && CALL.test(c.l) && !/listHidden:/u.test(c.l))
      .map((c) => `${c.f}:${c.n}: ${c.l}`))
    expect(missing).toEqual([])
    expect(walk('ios-native/Walnut').filter((f) => /nonisolated\(unsafe\)[^\n]*listHidden|ThreadListLines\.inForce/u.test(fs.readFileSync(f, 'utf8')))).toEqual([])
  })

  it('no layer of the phone defaults the switch: every caller says it (a chat once drew the raw list by a default)', () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])
    // A parameter or a stored property named listHidden with a default value, whatever the value.
    const DEFAULTED = /\blistHidden\s*:\s*Bool\s*=/u
    const found = walk('ios-native/Walnut').flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
      .map((l, i) => ({ f, n: i + 1, l: l.trim() })).filter((c) => !c.l.startsWith('//') && DEFAULTED.test(c.l)).map((c) => `${c.f}:${c.n}: ${c.l}`))
    expect(found).toEqual([])
    // The guard sees what it looks for: the switch is declared on these layers.
    const declared = walk('ios-native/Walnut').filter((f) => /\blistHidden\s*:\s*Bool\b/u.test(fs.readFileSync(f, 'utf8')))
    expect(declared.length).toBeGreaterThanOrEqual(8)
  })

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

describe('threadListSendBack: what the Stop hook sends back, the hide\'s own rule', () => {
  const ASKED_FOR_WORDLESS_GO = [
    'a kept line with only its id and state goes, the rest stays as words',
    'a list of only ids and states, under a heading: the heading goes with it',
  ]
  it('the cases a list he asked for drops a line of only an id and a state from are in the fixture', () => {
    for (const label of ASKED_FOR_WORDLESS_GO) expect(cases.map((c) => c.label)).toContain(label)
  })
  it('exactly when the hide takes a list line out of what he reads', () => {
    for (const c of cases) {
      const takesOut = stripInternalLines(c.text, false, { listHidden: true }) !== stripInternalLines(c.text, false, { listHidden: false })
        && c.shown.split('\n').length < c.off.split('\n').length
      // A list he asked for keeps its lines, and one with no words beyond its id and state goes from it
      // too (the owner, 2026-12-15), but nothing he asked for was taken out: the Stop sends nothing back.
      if (ASKED_FOR_WORDLESS_GO.includes(c.label)) {
        expect(takesOut, c.label).toBe(true)
        expect(sendsList(c.text), c.label).toBe(false)
        continue
      }
      expect(sendsList(c.text), c.label).toBe(takesOut)
    }
    expect(sendsList(cases.find((x) => x.label.startsWith('wrapped'))!.text)).toBe(true)
  })

  it('never a list that is the whole answer (kept without ids), nor a line today already hides', () => {
    expect(sendsList(cases[0].text)).toBe(false)
    expect(sendsList(cases.find((x) => x.label.startsWith('a list he asked for'))!.text)).toBe(false)
    expect(sendsList('Done.\n<walnut-about thread="th-00000000aa01"/>')).toBe(false)
    expect(sendsList('Done.\n<walnut-status thread="th-00000000aa01" state="working">beds</walnut-status>')).toBe(false)
    expect(sendsList(cases.find((x) => x.label.startsWith('after an answer, no line'))!.text)).toBe(false)
  })

  // The lead, 2026-12-15 (review listkept r1 M2): a reply whose every line is only an id and a state would read as
  // nothing, so it goes back once to say in words what each thread is.
  it('threadListSendBack: a list line taken out is `list`; a reply left with nothing of its own by lines of only an id and a state is `bare`', () => {
    const A = 'th-00000000ab01', B = 'th-00000000ab02'
    expect(threadListSendBack(`${A}: done | known\n${B}: working | unknown`)).toBe('bare')
    expect(stripInternalLines(`${A}: done | known\n${B}: working | unknown`, false, { listHidden: true })).toBe('')
    expect(threadListSendBack(cases.find((x) => x.label === ASKED_FOR_WORDLESS_GO[1])!.text)).toBe('bare')
    expect(threadListSendBack(`Here is where they stand:\n- ${A}: done | known\n- ${B}: working | unknown`)).toBe('bare')
    // One line with words is something to read: nothing goes back.
    expect(threadListSendBack(cases.find((x) => x.label === ASKED_FOR_WORDLESS_GO[0])!.text)).toBeNull()
    expect(threadListSendBack(`Here is where they stand:\n- ${A}: done | the lid is on | known\n- ${B}: working | unknown`)).toBeNull()
    // Review listkept r2 H1 (the owner, 2026-12-15): words of the reply's own before a list he asked for whose every
    // kept line is only an id and a state: the list reads as nothing under its lead-in, so it goes back too.
    const OWN = `I fixed the hose.\n\nHere is where they stand:\n- ${A}: waiting | known\n- ${B}: done | unknown`
    expect(stripInternalLines(OWN, false, { listHidden: true })).toBe('I fixed the hose.\n\nHere is where they stand:')
    expect(threadListSendBack(OWN)).toBe('bare')
    expect(threadListSendBack(`I fixed the hose.\n\nHere is where they stand:\n- ${A}: waiting | the lid is on | known\n- ${B}: done | unknown`)).toBeNull()
    // Words of the reply's own over the list: the list is taken out, as before.
    expect(threadListSendBack(`The beds are dug.\n\n${A}: done | known`)).toBe('list')
    expect(threadListSendBack(cases.find((x) => x.label.startsWith('wrapped'))!.text)).toBe('list')
    expect(threadListSendBack('')).toBeNull()
    expect(threadListSendBack('The beds are dug.')).toBeNull()
  })

  it('never prose: a title-first sentence or one status-shaped sentence', () => {
    expect(sendsList('Garden lights (th-00000000aa04): working on the wiring now, half done.')).toBe(false)
    expect(sendsList('th-00000000aa02: answered, the seeds are ordered and arrive Friday.')).toBe(false)
    expect(sendsList('th-00000000aa02: needs your pick between wire and wood, see the card.')).toBe(false)
  })

  it('never code, prose naming a thread, or a card line', () => {
    expect(sendsList(cases.find((x) => x.label.includes('code block'))!.text)).toBe(false)
    expect(sendsList(cases.find((x) => x.label.startsWith('prose'))!.text)).toBe(false)
    expect(sendsList(`The beds are dug.\n<${CARD_TAG_NAME} thread="th-00000000aa01" state="answered"/>`)).toBe(false)
    expect(sendsList('')).toBe(false)
  })
})

describe('threads_list_hidden: a card part that is only the list draws no card (card-chat-pieces.ts)', () => {
  const BEDS = 'th-00000000ee01'
  const SEEDS = 'th-00000000ee03'
  const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
  const LIST = `th-00000000ee02: needs | wire or wood | unknown\n${SEEDS}: answered | title Seed order | seeds ordered | unknown`
  const REPLY = ['The tomato beds are dug.', '', tag(`thread="${BEDS}" state="answered" title="Tomato beds"`), LIST, tag(`thread="${BEDS}" merge="${SEEDS}"`)].join('\n')

  it('on: one card, the body\'s', () => {
    expect(listPiecesAsShown([LIST], REPLY, false, true)).toEqual([''])
    expect(listPiecesAsShown([LIST], REPLY, false, false)).toEqual([null])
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

  it('a part whose list line holds a link the reply keeps nowhere else: its card keeps the line, as words', () => {
    const reply = `The seeds are in, ordered from the shop.\n${end(A)}\n- th-1a2b3c4d: done | merged https://example.com/pr/1 | unknown\n${end(B, 'done')}`
    const pieces = chatCardPieces(reply, false, true)
    expect(pieces?.map((p) => (p.kind === 'card' ? `${p.thread}:${p.text}` : 'words'))).toEqual([
      `${A}:The seeds are in, ordered from the shop.`, `${B}:- merged https://example.com/pr/1`,
    ])
    expect(stripInternalLines(reply, false, { listHidden: true })).toContain('https://example.com/pr/1')
  })

  it('a reply that is only list parts: each card keeps its list, as words', () => {
    const reply = `- th-1a2b3c4d: done | x | unknown\n${end(A)}\n- th-5e6f7a8b: needs | y | unknown\n${end(B, 'done')}`
    expect(chatCardPieces(reply, false, true)?.map((p) => (p.kind === 'card' ? `${p.thread}:${p.text}` : 'words'))).toEqual([`${A}:- x`, `${B}:- y`])
  })

  it('listPiecesAsShown: null for a piece of a reply with no list or with the switch off, \'\' for a part whose list goes', () => {
    expect(listPiecesAsShown(['The beds are dug.\n- th-1a2b3c4d: done | x | unknown'], 'The beds are dug.', false, true)).toEqual([null])
    expect(listPiecesAsShown(['- th-1a2b3c4d: done | x | unknown'], 'Done.\n- th-1a2b3c4d: done | x | unknown', false, false)).toEqual([null])
    expect(listPiecesAsShown(['- th-1a2b3c4d: done | x | unknown'], 'Done.\n- th-1a2b3c4d: done | x | unknown', false, true)).toEqual([''])
  })
})

describe('threads_list_hidden: a list line that stays reads as words (listLineWords; the lead, 2026-12-15)', () => {
  const on = (t: string) => stripInternalLines(t, false, { listHidden: true })
  const LEAD = 'Here is where they stand:\n\n'
  // One line of each form, after a lead-in (a list he asked for: it stays).
  const FORMS: Array<[string, string, string]> = [
    ['id first', 'th-00000000ac01: answered | the compost bin is emptied | known', 'the compost bin is emptied'],
    ['a bullet', '- th-00000000ac01: working | the hose is mended | unknown', '- the hose is mended'],
    ['a number', '2. th-00000000ac01: waiting | the lid is on order', '2. the lid is on order'],
    ['bold id', '- **th-00000000ac01**: answered | the beds are raked | known', '- the beds are raked'],
    ['code id', '- `th-00000000ac01`: working | the gate is oiled | unknown', '- the gate is oiled'],
    ['title first', '- Rain barrel (th-00000000ac01): waiting | the lid is on order | known', '- Rain barrel: the lid is on order'],
    ['a title in quotes', '- th-00000000ac01 "Rain barrel": waiting | the lid is on order | known', '- Rain barrel: the lid is on order'],
    ['a title field', '- th-00000000ac01: answered | title Rain barrel | the lid is on | unknown', '- Rain barrel: the lid is on'],
    ['middle dots', '- th-00000000ac01 \u00b7 working \u00b7 the mulch is spread \u00b7 known', '- the mulch is spread'],
    ['two sentences', '- th-00000000ac01: answered | the beds are raked | the edging is cut | known', '- the beds are raked; the edging is cut'],
    ['trailing known twice', '- th-00000000ac01: answered | the beds are raked | known | unknown', '- the beds are raked'],
    ['a Chinese state', '- th-00000000ac01: \u5df2\u56de\u7b54 | the beds are raked | known', '- the beds are raked'],
  ]
  for (const [form, line, words] of FORMS) {
    it(`${form}: after a lead-in, the line reads as its words`, () => {
      expect(listLines.isThreadListLine(line)).toBe(true)
      expect(on(LEAD + line)).toBe(LEAD + words)
      expect(listLines.listLineWords(line)).toBe(words)
    })
    it(`${form}: the whole answer, the line reads as its words`, () => {
      expect(on(line)).toBe(words)
    })
  }

  it('a line with only its id and state goes; a heading over only such lines goes with them', () => {
    expect(on(`${LEAD}- th-00000000ac01: answered | known\n- th-00000000ac02: working | the hose is mended`)).toBe(`${LEAD}- the hose is mended`)
    expect(on(`${LEAD}Thread status:\n- th-00000000ac01: answered | known\n- th-00000000ac02: done | unknown`)).toBe('Here is where they stand:')
    expect(listLines.listLineWords('- th-00000000ac01: answered | known')).toBe('')
    expect(listLines.listLineWords('- th-00000000ac01: answered | title Rain barrel | known')).toBe('- Rain barrel')
  })

  it('a made-up wrapper tag around a kept list never shows, nor counts as a lead-in or words of its own', () => {
    const inner = '- th-00000000ac01: answered | the trellis wood is cut | known\n- th-00000000ac02: working | the seeds soak overnight | unknown'
    // A lead-in over the wrapper: the list he asked for stays, as words, without the tags.
    expect(on(`${LEAD}<thread-status>\n${inner}\n</thread-status>`)).toBe(`${LEAD}- the trellis wood is cut\n- the seeds soak overnight`)
    // The wrapper and the list are the whole reply: the list stays, as words.
    expect(on(`<thread-status>\n${inner}\n</thread-status>`)).toBe('- the trellis wood is cut\n- the seeds soak overnight')
    // After words of the reply's own: the tag is no lead-in ("thread" in its name), so the list goes with it.
    expect(on(`The beds are dug.\n\n<thread-status>\n${inner}\n</thread-status>`)).toBe('The beds are dug.')
    expect(sendsList(`The beds are dug.\n\n<thread-status>\n${inner}\n</thread-status>`)).toBe(true)
    // With attributes, and nested with a blank line.
    expect(on(`<open-threads kind="garden">\n\n${inner}\n\n</open-threads>`)).toBe('- the trellis wood is cut\n- the seeds soak overnight')
    // Review listkept r2 L1: a pair whose opening tag stands over a lead-in stays whole, never its opening tag alone
    // (a lone opening tag starts a raw-HTML block that runs the lines under it into one paragraph). The opening
    // decides, as it shows while the reply streams in: one over the list goes with its closing one.
    expect(on('I checked.\n\n<garden-status>\nHere they are:\n- th-00000000ac01: waiting | needs a pump\n</garden-status>'))
      .toBe('I checked.\n\n<garden-status>\nHere they are:\n- needs a pump\n</garden-status>')
    expect(on('<garden-status>\n- th-00000000ac01: waiting | needs a pump\nThe pump comes Friday.\n</garden-status>')).toBe('The pump comes Friday.')
    // A tag that wraps no list line, or one in code, is the reply's own and stays.
    expect(on('<garden-notes>\nThe beds are dug.\n</garden-notes>')).toBe('<garden-notes>\nThe beds are dug.\n</garden-notes>')
    // Off: today's rule.
    expect(stripInternalLines(`${LEAD}<thread-status>\n${inner}\n</thread-status>`, false, { listHidden: false })).toBe(stripInternalLines(`${LEAD}<thread-status>\n${inner}\n</thread-status>`))
  })

  it('a card part that is only a wrapped list keeps its lines as words, without the tags', () => {
    const part = '<thread-status>\n- th-00000000ac01: answered | the trellis wood is cut | known\n</thread-status>'
    expect(listPiecesAsShown([part], part, false, true)).toEqual(['- the trellis wood is cut'])
  })

  it('guard: no line he reads of any shape holds a state word as a field, a field separator or known/unknown', () => {
    // A state word as a field: at the line's start (past a list mark) or by a separator or colon, never
    // one inside a sentence of the reply's own ("The edging is done too.").
    const STATE = new RegExp(`(?:^\\s*(?:(?:[-*+]|[0-9]+[.)])\\s+)?|[|\u00b7:]\\s*)(?:${listLines.STATE_WORDS.join('|')})\\s*(?:$|[|\u00b7])`, 'iu')
    const shapes = [
      ...cases.filter((c) => !c.label.includes('code') && !c.label.includes('prose') && !c.label.includes('sentence')).map((c) => c.text),
      ...FORMS.flatMap(([, line]) => [line, LEAD + line]),
    ]
    for (const text of shapes) {
      for (const line of on(text).split('\n')) {
        expect(STATE.test(line), `${line}\n  of: ${text}`).toBe(false)
        expect(/[|\u00b7]/u.test(line), `${line}\n  of: ${text}`).toBe(false)
        expect(/(?<![A-Za-z])(?:un)?known(?![A-Za-z])/iu.test(line), `${line}\n  of: ${text}`).toBe(false)
      }
    }
  })

  const RAIN_WHOLE = '- Rain barrel (th-00000000ac01): waiting | the lid is on order | unknown\n- th-00000000ac02 \u00b7 working \u00b7 the mulch is spread \u00b7 known'
  it('while it streams in, a kept line\'s last field waits only while it may grow into a field he never reads, so nothing it shows is taken back or changes at the end', () => {
    for (const text of [
      `${LEAD}- th-00000000ac01: answered | the trellis wood is cut | known\n- th-00000000ac02: working | title Seeds | they soak overnight | unknown`,
      RAIN_WHOLE,
      `${LEAD}${RAIN_WHOLE}`,
      `${LEAD}<thread-status>\n- th-00000000ac01: answered | the trellis wood is cut | known\n</thread-status>`,
      `${LEAD}- th-00000000ac01: needs | pick the trellis wood`,
    ]) {
      const final = stripTurnMarker(text, false, true)
      let prev = ''
      for (let n = 1; n <= text.length; n++) {
        const shown = stripTurnMarker(text.slice(0, n), true, true)
        expect(final.startsWith(shown.trimEnd()), `prefix ${n}: ${JSON.stringify(shown)} is no start of ${JSON.stringify(final)}`).toBe(true)
        expect(shown.startsWith(prev.trimEnd()), `prefix ${n}: ${JSON.stringify(prev)} -> ${JSON.stringify(shown)}`).toBe(true)
        prev = shown
      }
      // A list that is the whole answer, no lead-in over it, waits while it streams (review r3: words of
      // the reply's own may still come and take it out); with a lead-in it is all there before the end.
      // Its title-first line waits whole with it (review listkept r1 H1: its title showed, then went once
      // words of the reply's own came).
      if (text === RAIN_WHOLE) expect(stripTurnMarker(text, true, true)).toBe('')
      else expect(stripTurnMarker(text, true, true)).toBe(final)
    }
  })

  it('a title-first item streaming in never flashes its bracket: it waits from the `(` that may open an id until the line shows what it is', () => {
    for (const mark of ['- ', '1. ', '']) {
      const so = (t: string) => stripTurnMarker(`${LEAD}${mark}${t}`, true, true).trimEnd()
      expect(so('Rain barrel (')).toBe(`${LEAD}${mark}Rain barrel`)
      expect(so('Rain barrel (t')).toBe(`${LEAD}${mark}Rain barrel`)
      expect(so('Rain barrel (th-00000000ac')).toBe(`${LEAD}${mark}Rain barrel`)
      expect(so('Rain barrel (th-00000000ac01):')).toBe(`${LEAD}${mark}Rain barrel`)
      expect(so('Rain barrel (th-00000000ac01): waiting | the lid')).toBe(`${LEAD}${mark}Rain barrel: the lid`)
      // A bracket that opens no id: the line shows once it says so.
      expect(so('Rain barrel (the blue one')).toBe(`${LEAD}${mark}Rain barrel (the blue one`)
      expect(listLineSoFar(`${mark}Rain barrel (`)).toBe(true)
      expect(listLineSoFar(`${mark}Rain barrel (the`)).toBe(false)
    }
  })

  // Review listkept r1 H1: after words of the reply's own, "- Rain barrel" showed while its id came, then went with
  // the list; first in a reply, its title showed while the list waited, then went once words of the reply's own came.
  it('a title-first list item no lead-in introduces waits whole while it streams: none of it shows, then goes', () => {
    const OWN = 'I fixed the pump.\n\n'
    const SO_FAR = ['R', 'Rain barrel', 'Rain barrel (', 'Rain barrel (th-00000000ac', 'Rain barrel (th-00000000ac01):', 'Rain barrel (th-00000000ac01): waiting | the lid']
    for (const mark of ['- ', '1. ', '* ']) {
      const so = (above: string, t: string) => stripTurnMarker(`${above}${mark}${t}`, true, true).trimEnd()
      // After the reply's own words the line can only go: nothing of it shows, from its first letter on.
      for (const t of SO_FAR) expect(so(OWN, t), t).toBe('I fixed the pump.')
      // First in the reply it may open a list that is the whole answer, which waits whole.
      for (const t of SO_FAR) expect(so('', t), t).toBe('')
      // An item that turns out to be words shows once it says so: a sentence mark, or a line after it.
      expect(so(OWN, 'Rain barrel, then the hose')).toBe(`${OWN}${mark}Rain barrel, then the hose`)
      expect(so(OWN, 'Rain barrel (the blue one)\nThe hose')).toBe(`${OWN}${mark}Rain barrel (the blue one)\nThe hose`)
      // Under a lead-in it stays as words: its title shows while its id comes.
      expect(so(LEAD, 'Rain barrel (th-00000000ac')).toBe(`${LEAD}${mark}Rain barrel`)
    }
  })
})

// Review listkept r3 B1, B2: the walk up from a list line to its lead-in stops at a plain list item, streaming and at
// the end alike (the owner's M1 rule), so nothing shown is taken back. A lead-in written as a list item is still one
// (B1); an agent's own list right under the bullets of its work summary is no list he asked for (B2).
const B_A = 'th-00000000aa01'
const B_B = 'th-00000000bb02'
const B_SHAPES: Record<string, { text: string; final: string; sendBack: 'list' | null }> = {
  'B1: a lead-in written as a list item, the list nested under it': {
    text: `I fixed the hose.\n\n- Status:\n  - Rain barrel (${B_A}): waiting | needs a pump`,
    final: 'I fixed the hose.\n\n- Status:\n  - Rain barrel: needs a pump', sendBack: null },
  'B1: a lead-in written as a list item, the list flat under it': {
    text: `Done with the fix.\n\n- Still open:\n- Seeds (${B_A}): waiting | the seed order\n- Barrel (${B_B}): done | rain barrel set`,
    final: 'Done with the fix.\n\n- Still open:\n- Seeds: the seed order\n- Barrel: rain barrel set', sendBack: null },
  'B1: a lead-in written as a numbered item': {
    text: `I fixed the hose.\n\n1. Open threads:\n   - Rain barrel (${B_A}): waiting | needs a pump`,
    final: 'I fixed the hose.\n\n1. Open threads:\n   - Rain barrel: needs a pump', sendBack: null },
  'B2: an agent\'s own title-first line right under its summary\'s bullets': {
    text: `Changes:\n- Fixed the hose\n- Dug the beds\n- Rain barrel (${B_A}): waiting | needs a pump\n\nNext I will mulch.`,
    final: 'Changes:\n- Fixed the hose\n- Dug the beds\n\nNext I will mulch.', sendBack: 'list' },
  'B2: an agent\'s own line with no list mark right under its summary\'s numbered items': {
    text: `Steps I took:\n1. Read the notes\n2. Fixed the hose\n${B_A}: waiting | Rain barrel\nNext I will mulch.`,
    final: 'Steps I took:\n1. Read the notes\n2. Fixed the hose\nNext I will mulch.', sendBack: 'list' },
  'B2: an agent\'s own id-first line right under its summary\'s bullet': {
    text: `What I did:\n- Fixed the hose\n- ${B_A}: waiting | Rain barrel | known`,
    final: 'What I did:\n- Fixed the hose', sendBack: 'list' },
  'M1: a plain bullet under the lead-in, then a title-first list line': {
    text: `I did the beds.\n\nHere is my plan:\n- Buy seeds\n- Rain barrel (${B_B}): waiting | needs a pump`,
    final: 'I did the beds.\n\nHere is my plan:\n- Buy seeds', sendBack: 'list' },
}

describe('threads_list_hidden: a card part and the words between parts keep the whole reply\'s list lines, and nothing drawn is taken back (listkept, 2026-12-15)', () => {
  const A = 'th-00000000ad01'
  const B = 'th-00000000ad02'
  const LIST = `<thread-status>\n- ${A}: answered | the trellis wood is cut | known\n- ${B}: working | the seeds soak overnight | unknown\n- th-00000000ad03: waiting | the lid is on order | known\n</thread-status>`
  const end = (id: string, state = 'answered') => `<${CARD_TAG_NAME} thread="${id}" state="${state}" latest="wood cut"/>`
  const SHAPES: Record<string, string> = {
    'a list he asked for after a card': `The trellis wood is cut and stacked by the shed.\n${end(A)}\n\nHere is where they stand:\n\n${LIST}`,
    'an agent\'s own list after an opened card': `<${CARD_TAG_NAME} open="${A}"/>\nThe trellis wood is cut and stacked by the shed.\n${end(A)}\n\n${LIST}`,
    'a list he asked for inside a card\'s part': `The trellis wood is cut.\n\nHere is where they stand:\n\n${LIST}\n${end(A)}`,
    'a part that is only the list, between two end lines': `The trellis wood is cut.\n${end(A)}\n${LIST}\n${end(B, 'working')}`,
    // QA on production (cards mode, 2026-12-15): an agent's own status list, unwrapped and with no lead-in, after two
    // opened cards went whole into the fold in plain mode but showed under the cards as `answered | ... | known` lines.
    'QA: an unwrapped status list after two opened cards': `<${CARD_TAG_NAME} open="${A}"/>\nWater the tomatoes every two to three days.\n${end(A)}\n<${CARD_TAG_NAME} open="${B}"/>\nThis week: thin the seedlings.\n${end(B)}\n\n${A}: answered | Tomato watering, every two to three days | known\n${B}: answered | Garden notes (three things this week) | known`,
    'QA: an unwrapped bulleted status list after a card with no opening': `Water the tomatoes every two to three days.\n${end(A)}\n\n- ${A}: answered | Tomato watering | known\n- ${B}: working | Garden notes | unknown`,
    // Review listkept r1 H1: a title-first list no lead-in introduces showed its title while streaming, then took it back.
    'H1: a title-first list after the reply\'s own words': `I fixed the pump.\n\n- Rain barrel (${A}): waiting | the lid | unknown\n- Seed order (${B}): done | ordered | known`,
    'H1: a title-first list, then the reply\'s own words': `- Rain barrel (${A}): waiting | the lid | unknown\n- Seed order (${B}): done | ordered | known\n\nAlso, the beds are dug.`,
    'H1: a title-first list after a card': `The beds are dug.\n${end(A)}\n\n- Rain barrel (${A}): waiting | the lid | unknown`,
    // Review listkept r2 M1: a plain bullet under the lead-in, then a title-first list line: while it streamed the bullet
    // let the lead-in reach the line and its title showed; the final read did not, and took it back.
    'M1: a plain bullet under the lead-in, then a title-first list line': `I did the beds.\n\nHere is my plan:\n- Buy seeds\n- Rain barrel (${B}): waiting | needs a pump`,
    'M1: the same in a card\'s part': `I did the beds.\n\nHere is my plan:\n- Buy seeds\n- Rain barrel (${B}): waiting | needs a pump\n${end(A)}`,
    // listkept4 (the row-height spec, mid-stream): under a made-up wrapper with no "thread" in its name, today's
    // trailing-block rule read the wrapper as the words before the block, so a list he asked for went while its
    // items streamed and came back at the end.
    'a list he asked for in a made-up wrapper not named for threads': `The trellis wood is cut.\n\nHere is where they stand:\n\n<garden-status>\n- ${A}: answered | the trellis wood is cut | known\n- Rain barrel (${B}): waiting | the lid is on order | unknown\n</garden-status>\n${end(A)}`,
    // Review listkept r3 B1, B2, each alone and in a card's part.
    ...Object.fromEntries(Object.entries(B_SHAPES).filter(([k]) => k.startsWith('B')).flatMap(([k, v]) => [[k, v.text], [`${k}, in a card's part`, `${v.text}\n${end(A)}`]])),
  }
  /**
   * What the chat draws of a reply in cards mode: each piece's words as it draws them, in order. A piece's kept list
   * lines are already their words, and the chat says so (chat-cards.tsx, chat-thread-card.tsx: keptAsWords).
   */
  const drawn = (raw: string, streaming: boolean, piece = { keptAsWords: true }) => {
    const c = chatCards(raw, streaming, true)
    if (!c) return stripTurnMarker(raw, streaming, true)
    return c.pieces.map((p, i) => stripTurnMarker(p.text, streaming && i === c.tail, true, piece)).filter((t) => t.trim()).join('\n\n')
  }
  for (const [name, raw] of Object.entries(SHAPES)) {
    it(`${name}: the pieces read as the whole reply's hide, with no id, field or wrapper`, () => {
      const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)
      expect(lines(drawn(raw, false))).toEqual(lines(stripTurnMarker(raw, false, true)))
      expect(drawn(raw, false)).not.toMatch(/th-[0-9a-f]|[|·]|known|<\/?(?:thread|garden)-status/u)
    })
    it(`${name}: while it streams in, nothing drawn is taken back, and its end changes nothing`, () => {
      let prev = ''
      for (let n = 1; n <= raw.length; n++) {
        const now = drawn(raw.slice(0, n), true)
        expect(now.startsWith(prev.trimEnd()), `prefix ${n}: ${JSON.stringify(prev)} -> ${JSON.stringify(now)}`).toBe(true)
        prev = now
      }
      expect(drawn(raw, false)).toBe(prev.trimEnd())
    })
  }
  // Review listkept r3: a piece's kept lines are already their words, so only the cards mode's piece read passes over a
  // plain item to the lead-in (keptAsWords). These three took back without it; every other caller keeps the strict walk.
  it('the three shapes the piece read needs keptAsWords for: none taken back with it, each without it', () => {
    const takeBacks = (raw: string, piece: { keptAsWords: boolean }) => {
      let prev = ''
      let n = 0
      for (let k = 1; k <= raw.length; k++) {
        const now = drawn(raw.slice(0, k), true, piece)
        if (!now.startsWith(prev.trimEnd())) n++
        prev = now
      }
      return n
    }
    for (const name of ['a list he asked for after a card', 'a list he asked for inside a card\'s part', 'a list he asked for in a made-up wrapper not named for threads']) {
      expect(takeBacks(SHAPES[name], { keptAsWords: true }), name).toBe(0)
      expect(takeBacks(SHAPES[name], { keptAsWords: false }), name).toBeGreaterThan(0)
    }
  })
})

describe('threads_list_hidden: a plain list item stops the walk to the lead-in, streaming and at the end (review listkept r3 B1, B2)', () => {
  for (const [name, { text, final, sendBack }] of Object.entries(B_SHAPES)) {
    it(`${name}: its final read, its send-back, and nothing shown taken back while it streams`, () => {
      expect(stripTurnMarker(text, false, true)).toBe(final)
      expect(threadListSendBack(text)).toBe(sendBack)
      let prev = ''
      for (let n = 1; n <= text.length; n++) {
        const now = stripTurnMarker(text.slice(0, n), true, true)
        expect(now.startsWith(prev.trimEnd()), `prefix ${n}: ${JSON.stringify(prev)} -> ${JSON.stringify(now)}`).toBe(true)
        prev = now
      }
      expect(final.startsWith(prev.trimEnd())).toBe(true)
    })
  }
  it('after a blank line below the items, the agent\'s own list is no part of it: it goes, and the Stop sends it back', () => {
    const own = 'I did the beds.\n\nHere is my plan:\n- Buy seeds\n\n- th-00000000ae02: waiting | needs a pump | known'
    expect(stripInternalLines(own, false, { listHidden: true })).toBe('I did the beds.\n\nHere is my plan:\n- Buy seeds')
    expect(threadListSendBack(own)).toBe('list')
  })
  it('the pass-over a plain item is the cards mode piece read\'s alone: no other caller gets it', () => {
    const text = B_SHAPES['B2: an agent\'s own title-first line right under its summary\'s bullets'].text
    expect(stripTurnMarker(text, false, true, { keptAsWords: true })).toBe(stripTurnMarker(text, false, true))
    expect(stripTurnMarker(text, false, true, {})).toBe(B_SHAPES['B2: an agent\'s own title-first line right under its summary\'s bullets'].final)
  })
})

describe('threads_list_hidden: cards mode reads code and the list as plain mode does (review listkept r1)', () => {
  const A = 'th-00000000ae01'
  const B = 'th-00000000ae02'
  it('an example list line inside a nested fence stays in the code, in a card\'s piece as in the whole reply (M3)', () => {
    const text = `The format:\n\n\`\`\`\`md\n\`\`\`\n${A}: done | the beds | unknown\n\`\`\`\`\n\nThe beds are dug.`
    expect(stripInternalLines(text, false, { listHidden: true })).toBe(text)
    expect(listPiecesAsShown([text], text, false, true)).toEqual([null])
    const reply = `${text}\n<${CARD_TAG_NAME} thread="${A}" state="done" latest="dug"/>`
    expect(chatCardPieces(reply, false, true)?.map((p) => p.text)).toEqual([text])
  })
  it('an indented code block at a piece\'s start keeps its indent (L5)', () => {
    const first = `    water --beds all\n- ${A}: done | watered | unknown`
    expect(listPiecesAsShown([first, 'The beds are dug.'], `${first}\n\nThe beds are dug.`, false, true)).toEqual(['    water --beds all', null])
  })
  it('a card part still written that is only a list draws no empty card (L1)', () => {
    const raw = `<${CARD_TAG_NAME} open="${A}"/>\n- ${B}: done | seeds | unknown`
    expect((chatCardPieces(raw, true, true) ?? []).filter((p) => p.kind === 'card' && !p.text.trim())).toEqual([])
    expect(chatCardPieces(`${raw}\n\nThe beds are dug.`, true, true)).toEqual([expect.objectContaining({ kind: 'card', thread: A, text: 'The beds are dug.', closed: false })])
  })
  it('a `new?` field never shows, and a middle dot inside a sentence is no separator (L3, L4)', () => {
    const LEAD = 'Here they are:\n'
    expect(stripInternalLines(`${LEAD}- ${A}: working | the lid is on order | new?`, false, { listHidden: true })).toBe(`${LEAD}- the lid is on order`)
    expect(stripInternalLines(`${LEAD}- ${A}: answered | the soil reads pH 6\u00b75`, false, { listHidden: true })).toBe(`${LEAD}- the soil reads pH 6\u00b75`)
    expect(listLines.listLineWords(`- ${A} \u00b7 working \u00b7 the mulch is spread \u00b7 known`)).toBe('- the mulch is spread')
  })
})
