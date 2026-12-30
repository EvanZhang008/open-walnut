/**
 * Every producer of a phone transcript row gives the same reply text: the reply as a person reads
 * it, the way the leader's history parse gives it.
 *
 * 2026-12-12, found on a phone: while the leader machine was away, the companion answered a
 * transcript read from the tail of the session's stream file, and that parser put the reply on its
 * row as the model wrote it (715 characters against 571 on every other read: two thread card
 * lines). The phone draws the streamed reply without Walnut's lines, did not recognise the saved
 * row as that reply, kept its temporary row, and the person's next message was drawn above it and
 * went off the screen ("my message showed for a second and disappeared").
 *
 * ONE synthetic conversation, one turn per reply, written as both files a host keeps of it
 * (tests/helpers/busy-session-files.ts writeRepliesSession):
 *   the lines Walnut takes out   every finished case of the module's own file of them
 *                                (tests/fixtures/internal-lines/cases.json, which
 *                                tests/lib/internal-lines.test.ts runs through stripInternalLines),
 *                                so a new kind of line added there is a reply here
 *   written out here             a thread card line before and after the words (the lines of
 *                                tests/lib/hidden-lines.test.ts), a status report, an old version
 *                                tag, an about line, an about line before the turn's end marker, a
 *                                reply of card lines only, one of an about line only, card lines
 *                                only before a tool call, and lines inside a code fence that stay
 * read by both parsers:
 *   the leader's   buildSessionTranscript over the CLI's own transcript, as
 *                  GET /api/v1/sessions/:id/transcript calls it (and as a host builds its page:
 *                  sessions/host-lifecycle.ts readTranscriptPage runs the same builder)
 *   the tail's     the stream file through tailReadOf (transcript-tail-window.ts), the one door
 *                  to transcript-from-jsonl.ts
 * and the tail's assistant text rows equal the leader's, text for text, with the same `about`.
 *
 * Then a second conversation of replies whose API message holds several blocks (the CLI writes each
 * block on a line of its own, all carrying the message's id): the leader joins the text blocks of
 * one message into one row before it takes Walnut's lines out, so the tail parser must too. Its
 * rows are held to the leader's row for row (text, tasks, kind, order, and the text row's time), and
 * the two differences a window cannot avoid are written out: a tool row keeps its own line's time,
 * and a window cut between two text blocks has only the later ones.
 *
 * Then what else the tail parser keeps right when a block gives no row (the turn start it would have
 * carried, a reply-language note's rows, the times of rows on lines without one).
 *
 * Beside it, a ratchet over `src/`: every file that writes a row with `role: 'assistant'` is listed
 * with what it builds, and one that builds a session's transcript row from a model's text names the
 * internal-lines functions it goes through.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'
import { writeRepliesSession, type WrittenMessage, type WrittenReply } from '../../helpers/busy-session-files.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-as-read'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME, CLAUDE_HOME } from '../../../src/constants.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../../src/core/session-history.js'
import { buildSessionTranscript } from '../../../src/core/session-projection.js'
import { tailReadOf, TAIL_WINDOW_STEPS } from '../../../src/core/sessions/transcript-tail-window.js'
import { replyAsRead } from '../../../src/core/sessions/reply-as-read.js'
import type { ReplyCardPlace } from '../../../src/lib/reply-card-places.js'
import { transcriptRowsFromJsonl } from '../../../src/core/sessions/transcript-from-jsonl.js'
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_LANGUAGE } from '../../../src/lib/hidden-from-chat.js'
import { shownAcpMessages } from '../../../src/providers/acp-journal-projector.js'
import { cardOpenLine, cardTagLine } from '../../../src/lib/card-tag.js'
import { NO_ACTION_TAG } from '../../../src/lib/turn-end-marker.js'

const ROOT = path.resolve(__dirname, '../../..')
const SID = 'abababab-1212-4212-8212-121212121212'
const CWD = '/home/dev/marina'
const streamFile = path.join(WALNUT_HOME, 'host-streams', `${SID}.jsonl`)
const cliFile = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)

// ── The conversation ──

const THREAD = 'th-0a1b2c3d4e5f'
const OPEN = cardOpenLine(THREAD)
const END = cardTagLine(THREAD, 'answered')
const ABOUT = '<walnut-about tasks="marina01-a1b2,acme0002-c3d4"/>'
const ABOUT_IDS = ['marina01-a1b2', 'acme0002-c3d4']

/** A reply written out here: as the session wrote it, and as a person reads it (null: no text row). */
interface Known extends WrittenReply { kind: string; reads: string | null; about?: string[] }

const KNOWN: Known[] = [
  { kind: 'plain words', written: 'The marina records are tidy.', reads: 'The marina records are tidy.' },
  {
    kind: 'a card line before and after the words',
    written: [OPEN, 'The fix is live.', '', '- one', '- two', END].join('\n'),
    reads: ['The fix is live.', '', '- one', '- two'].join('\n'),
  },
  {
    kind: 'a status report after the words',
    written: ['Done, the fix is live.', '', 'FOR_USER_STATE: working', 'FOR_USER_NOW: tests run'].join('\n'),
    reads: 'Done, the fix is live.',
  },
  { kind: 'an old version tag before each line', written: '[v16908844] The import ran.\n[v16908844] Nothing was lost.', reads: 'The import ran.\nNothing was lost.' },
  { kind: 'an about line', written: `The acme import is done.\n\n${ABOUT}`, reads: 'The acme import is done.', about: ABOUT_IDS },
  {
    kind: 'an about line before the turn\'s end marker, a card line above both',
    written: ['Nothing for you to do.', END, ABOUT, NO_ACTION_TAG].join('\n'),
    // The end marker stays on the row: a client folds the turn by it (lib/turn-end-marker.ts).
    reads: `Nothing for you to do.\n${NO_ACTION_TAG}`,
    about: ABOUT_IDS,
  },
  { kind: 'card lines only', written: `${OPEN}\n${END}`, reads: null },
  { kind: 'an about line only', written: ABOUT, reads: null },
  { kind: 'card lines only, then a tool call', written: END, command: 'ls marina', reads: null },
  {
    kind: 'lines inside a code fence stay',
    written: ['The format is:', '', '```', 'FOR_USER_STATE: working', END, ABOUT, '```', '', 'That is all of it.'].join('\n'),
    reads: ['The format is:', '', '```', 'FOR_USER_STATE: working', END, ABOUT, '```', '', 'That is all of it.'].join('\n'),
  },
]

/** The module's own cases of the lines it takes out, finished replies only (a streaming case is a reply half written). */
const CASES = (JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/internal-lines/cases.json'), 'utf8')) as Array<{ label: string; text: string; shown: string; streaming?: boolean }>)
  .filter((c) => !c.streaming && c.text.trim() !== '')

const REPLIES: WrittenReply[] = [...KNOWN, ...CASES.map((c) => ({ written: c.text }))]

type Row = { role: string; text: string; kind?: string; cliError?: true; about?: string[]; aboutTagged?: true; cards?: ReplyCardPlace[] }
/** The rows that are a reply's words. */
const replyRows = (rows: readonly Row[]): Row[] => rows.filter((r) => r.role === 'assistant' && !r.kind && !r.cliError)

let leader: Row[] = []
let tail: Row[] = []

beforeAll(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  await createSessionRecord(SID, '', '', CWD, { title: 'Replies with Walnut\'s own lines', initialProcessStatus: 'stopped' })
  writeRepliesSession({ sid: SID, streamFile, cliFile, replies: REPLIES })
  // Both read the whole conversation: `full` on the leader (no tail slice), a window that holds the whole file on the tail.
  leader = (await buildSessionTranscript(SID, { full: true })).messages as Row[]
  const main = fs.readFileSync(streamFile, 'utf8')
  expect(Buffer.byteLength(main)).toBeLessThan(TAIL_WINDOW_STEPS[0])
  tail = (await tailReadOf({ main, cut: false }, TAIL_WINDOW_STEPS[0]))!.rows as Row[]
})

afterAll(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.rmSync(CLAUDE_HOME, { recursive: true, force: true })
})

describe('a reply row is the reply as a person reads it, whichever parser built it', () => {
  it('the conversation holds the kinds of line Walnut takes out: the module\'s own cases, and the ones written out here', () => {
    expect(CASES.length).toBeGreaterThan(100)
    // Cases that really take something out, not only ones that stay whole.
    expect(CASES.filter((c) => c.shown !== c.text).length).toBeGreaterThan(40)
    expect(leader.filter((r) => r.role === 'user')).toHaveLength(REPLIES.length)
  })

  it('the leader\'s rows of the replies written out here read as a person reads them', () => {
    const want = KNOWN.filter((r) => r.reads !== null)
    const got = replyRows(leader).slice(0, want.length)
    expect(got.map((r) => r.text)).toEqual(want.map((r) => r.reads))
    for (const [i, r] of want.entries()) {
      expect(got[i].about, r.kind).toEqual(r.about)
      expect(got[i].aboutTagged, r.kind).toBe(r.about ? true : undefined)
    }
  })

  it('the tail parser\'s assistant text rows equal the leader\'s, text for text', () => {
    expect(replyRows(tail).map((r) => r.text)).toEqual(replyRows(leader).map((r) => r.text))
    // Nothing else moved: the same rows of every kind, in the same order.
    const shape = (rows: readonly Row[]) => rows.map((r) => `${r.role}${r.kind ? `:${r.kind}` : ''}`)
    expect(shape(tail)).toEqual(shape(leader))
  })

  it('a reply with card lines says the same cards on both, each a run of its own row\'s text (lib/reply-card-places.ts)', () => {
    const cards = (rows: readonly Row[]) => replyRows(rows).map((r) => r.cards)
    expect(cards(leader).some((c) => c?.length)).toBe(true)
    expect(cards(tail)).toEqual(cards(leader))
    for (const r of replyRows(leader)) for (const c of r.cards ?? []) expect(r.text.slice(c.from, c.to).trim()).not.toBe('')
    // A reply with none has no such field at all.
    expect(replyRows(leader).some((r) => !('cards' in r))).toBe(true)
  })

  it('a tagged reply names the same tasks on both, and the about line is on neither row', () => {
    const tagged = replyRows(leader).filter((r) => r.aboutTagged)
    expect(tagged.length).toBeGreaterThanOrEqual(2)
    const about = (rows: readonly Row[]) => replyRows(rows).map((r) => (r.aboutTagged ? r.about : undefined))
    expect(about(tail)).toEqual(about(leader))
    // Outside a code fence no row of either holds the line.
    const outside = (text: string) => text.replace(/```[\s\S]*?```/g, '')
    for (const r of [...replyRows(leader), ...replyRows(tail)]) expect(outside(r.text)).not.toMatch(/^\s{0,3}<walnut-about\s/m)
  })

  it('a reply of nothing but Walnut\'s lines is no row, and its tool call stays', () => {
    const none = KNOWN.filter((r) => r.reads === null)
    expect(none.length).toBeGreaterThanOrEqual(3)
    for (const rows of [leader, tail]) {
      for (const r of none) expect(replyRows(rows).some((row) => row.text === r.written.trim()), r.kind).toBe(false)
      expect(rows.filter((r) => r.kind === 'tool')).toHaveLength(1)
    }
  })

  it('the function the tail parser calls gives the leader\'s text for every reply (reply-as-read.ts)', () => {
    const read = REPLIES.map((r) => replyAsRead(r.written)).filter((r) => r.text !== '')
    expect(read.map((r) => r.text)).toEqual(replyRows(leader).map((r) => r.text))
  })

  it('an ACP engine\'s history gives the same text, and the tasks a tagged reply named', () => {
    const rows = shownAcpMessages(REPLIES.map((r) => ({ role: 'assistant' as const, text: r.written.trim(), timestamp: '2026-12-11T16:00:00.000Z' })))
      .filter((m) => m.text.trim() !== '')
    expect(rows.map((m) => m.text.trim())).toEqual(replyRows(leader).map((r) => r.text))
    expect(rows.map((m) => (m.aboutTagged ? m.about : undefined))).toEqual(replyRows(leader).map((r) => (r.aboutTagged ? r.about : undefined)))
  })
})

// ── A reply whose API message holds several blocks ──

const SID_MULTI = 'cdcdcdcd-1212-4212-8212-121212121212'
const multiStream = path.join(WALNUT_HOME, 'host-streams', `${SID_MULTI}.jsonl`)
const multiCli = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${SID_MULTI}.jsonl`)
const REPORT = 'FOR_USER_STATE: working\nFOR_USER_NOW: tests run'

/** One API message of several blocks, and the text row a person reads of it (null: none; absent: only the leader's answer is asked for). */
interface Multi extends WrittenMessage { kind: string; reads?: string | null; about?: string[]; tools?: number; callFirst?: true }

/** Each kind as the CLI writes it (a line per block), and with all its blocks on one line. */
const bothWays = (m: Omit<Multi, 'lines'>): Multi[] => [{ ...m, lines: 'each' }, { ...m, kind: `${m.kind} (one line)`, lines: 'one' }]

const MULTI: Multi[] = [
  // The review's case A: read alone, the second block is "text that begins with a report", which stays.
  ...bothWays({ kind: 'words, then a block of only a status report', blocks: [{ text: 'Words one.' }, { text: REPORT }], reads: 'Words one.' }),
  // The review's case B: the leader looks for the about line among the joined text's last three lines; one higher up
  // names no tasks but leaves the text all the same (2026-12-16: every tasks line goes in one read).
  ...bothWays({ kind: 'an about line ends the first block, three lines follow in the second', blocks: [{ text: `Answer.\n${ABOUT}` }, { text: 'Line 1\nLine 2\nLine 3' }], reads: 'Answer.\nLine 1\nLine 2\nLine 3' }),
  ...bothWays({ kind: 'an about line ends the first block, one line follows in the second', blocks: [{ text: `Answer.\n${ABOUT}` }, { text: 'Line 1' }], reads: 'Answer.\nLine 1', about: ABOUT_IDS }),
  // The review's case N: the words around a tool call are one row, above the call.
  ...bothWays({ kind: 'words, a tool call, words', blocks: [{ text: 'Before the call.' }, { command: 'ls marina' }, { text: `After the call.\n${END}` }], reads: 'Before the call.\nAfter the call.', tools: 1 }),
  ...bothWays({ kind: 'a block of only card lines between two blocks of words', blocks: [{ text: 'First part.' }, { text: `${OPEN}\n${END}` }, { text: 'Second part.' }], reads: 'First part.\nSecond part.' }),
  // A report is Walnut's line only at the end of the reply: in the middle of the joined text it stays, on both.
  ...bothWays({ kind: 'a block of only a status report between two blocks of words', blocks: [{ text: 'First part.' }, { text: REPORT }, { text: 'Second part.' }] }),
  ...bothWays({ kind: 'a block of only a card line, then words', blocks: [{ text: END }, { text: 'Real words.' }], reads: 'Real words.' }),
  ...bothWays({ kind: 'a block of only a card line, then a tool call', blocks: [{ text: END }, { command: 'ls acme' }], reads: null, tools: 1 }),
  ...bothWays({ kind: 'words, then two tool calls', blocks: [{ text: 'Two checks.' }, { command: 'ls marina' }, { command: 'ls acme' }], reads: 'Two checks.', tools: 2 }),
  ...bothWays({ kind: 'a block of only an about line after the words', blocks: [{ text: 'The acme import is done.' }, { text: ABOUT }], reads: 'The acme import is done.', about: ABOUT_IDS }),
  // The one order that differs: the leader puts a message's words above its calls wherever they were written; a tail row keeps its line's place.
  { kind: 'a tool call on a line before the message\'s first words', blocks: [{ command: 'ls build-box' }, { text: 'Words after the call.' }], lines: 'each', reads: 'Words after the call.', tools: 1, callFirst: true },
  { kind: 'a tool call before the words, on one line', blocks: [{ command: 'ls build-box' }, { text: 'Words after the call.' }], lines: 'one', reads: 'Words after the call.', tools: 1 },
  { kind: 'every line written twice (a stream replayed)', blocks: [{ text: 'Said once.' }, { command: 'ls build-box' }, { text: 'And this once.' }], lines: 'each', replayed: true, reads: 'Said once.\nAnd this once.', tools: 1 },
  // The last turn, for the cut window below: its first block is the line before the cut.
  { kind: 'two blocks of words, a window cut between them', blocks: [{ text: 'Part before the window.' }, { text: `Part inside the window.\n${END}` }], lines: 'each', reads: 'Part before the window.\nPart inside the window.' },
]

describe('a reply whose API message holds several blocks is one row, the leader\'s, from a stream file\'s tail too', () => {
  type Timed = Row & { timestamp: string }
  let leaderRows: Timed[] = []
  let tailRows: Timed[] = []
  let main = ''
  /** The rows after each message of the person: one entry per turn. */
  const turns = (rows: readonly Timed[]): Timed[][] => {
    const out: Timed[][] = []
    for (const r of rows) {
      if (r.role === 'user') out.push([])
      else out[out.length - 1]?.push(r)
    }
    return out
  }
  /** What a reader has of a row: its words (a tool row's name), its kind and its tasks. */
  const seen = (r: Timed) => ({ text: r.text, kind: r.kind, about: r.about, aboutTagged: r.aboutTagged })

  beforeAll(async () => {
    await createSessionRecord(SID_MULTI, '', '', CWD, { title: 'Replies of several blocks', initialProcessStatus: 'stopped' })
    writeRepliesSession({ sid: SID_MULTI, streamFile: multiStream, cliFile: multiCli, replies: MULTI })
    leaderRows = (await buildSessionTranscript(SID_MULTI, { full: true })).messages as Timed[]
    main = fs.readFileSync(multiStream, 'utf8')
    expect(Buffer.byteLength(main)).toBeLessThan(TAIL_WINDOW_STEPS[0])
    tailRows = (await tailReadOf({ main, cut: false }, TAIL_WINDOW_STEPS[0]))!.rows as Timed[]
  })

  it('the leader gives one text row for the message, its text blocks joined, above the message\'s tool calls', () => {
    const got = turns(leaderRows)
    expect(got).toHaveLength(MULTI.length)
    for (const [i, m] of MULTI.entries()) {
      const words = replyRows(got[i])
      if (m.reads !== undefined) expect(words.map((r) => r.text), m.kind).toEqual(m.reads === null ? [] : [m.reads])
      expect(words.length, m.kind).toBeLessThanOrEqual(1)
      if (m.reads !== undefined) expect(words[0]?.about, m.kind).toEqual(m.about)
      expect(got[i].map((r) => r.kind ?? 'words'), m.kind).toEqual([...words.map(() => 'words'), ...Array.from({ length: m.tools ?? 0 }, () => 'tool')])
    }
  })

  it('the tail parser gives the leader\'s rows of every such message: the same text, tasks, kind and order, and the text row\'s time', () => {
    const [want, got] = [turns(leaderRows), turns(tailRows)]
    expect(got).toHaveLength(MULTI.length)
    for (const [i, m] of MULTI.entries()) {
      // A call written on a line before the words stays above them on the tail (reply-messages.ts): the same rows, the leader's words first.
      const inLeaderOrder = m.callFirst ? [...replyRows(got[i]), ...got[i].filter((r) => r.kind)] : got[i]
      if (m.callFirst) expect(got[i].map((r) => r.kind ?? 'words'), m.kind).toEqual(['tool', 'words'])
      expect(inLeaderOrder.map(seen), m.kind).toEqual(want[i].map(seen))
      // The text row's time is the leader's when the message begins with its words; the call-first message's is its words' line.
      if (!m.callFirst) expect(replyRows(got[i]).map((r) => r.timestamp), m.kind).toEqual(replyRows(want[i]).map((r) => r.timestamp))
    }
    // The person's rows too, so nothing moved between turns.
    expect(tailRows.filter((r) => r.role === 'user').map((r) => r.timestamp)).toEqual(leaderRows.filter((r) => r.role === 'user').map((r) => r.timestamp))
  })

  it('a tail row\'s time is its own line\'s: a tool row has the time of the line that called it, and the rows of a window are in time order', () => {
    const stamps = new Map<string, string>()
    for (const line of main.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; timestamp: string; message: { content: Array<{ type: string; id?: string }> | string } })) {
      if (line.type !== 'assistant' || typeof line.message.content === 'string') continue
      for (const b of line.message.content) if (b.type === 'tool_use' && b.id && !stamps.has(b.id)) stamps.set(b.id, line.timestamp)
    }
    const calls = tailRows.filter((r) => r.kind === 'tool')
    expect(calls.map((r) => r.timestamp)).toEqual([...stamps.values()])
    expect(calls.length).toBe(MULTI.reduce((n, m) => n + (m.tools ?? 0), 0))
    expect(tailRows.map((r) => r.timestamp)).toEqual([...tailRows.map((r) => r.timestamp)].sort())
  })

  it('no row of either holds a line the leader takes out of the joined text', () => {
    for (const [i, m] of MULTI.entries()) {
      if (m.reads === undefined) continue
      for (const rows of [turns(leaderRows)[i], turns(tailRows)[i]]) {
        expect(replyRows(rows).some((r) => r.text.includes('FOR_USER_STATE') || r.text.includes(END) || r.text.includes(OPEN)), m.kind).toBe(false)
      }
    }
  })

  it('a cut window that begins between two text blocks of a message holds only the later ones: its row is those, not the leader\'s, until a window holds the message whole', () => {
    const from = main.lastIndexOf('\n', main.indexOf('Part inside the window.')) + 1
    expect(main.slice(0, from)).toContain('Part before the window.')
    const window = main.slice(from)
    const inside = transcriptRowsFromJsonl(window, { cut: true }) as Timed[]
    // The line the window begins at is the message's second: its words alone, at that line's time.
    const stamp = (JSON.parse(window.split('\n')[0]) as { timestamp: string }).timestamp
    expect(inside.map((r) => ({ ...seen(r), timestamp: r.timestamp }))).toEqual([{ text: 'Part inside the window.', kind: undefined, about: undefined, aboutTagged: undefined, timestamp: stamp }])
    // The whole file gives the leader's row: both blocks, at the time of the message's first line.
    const whole = turns(leaderRows)[MULTI.length - 1]
    expect(whole.map((r) => r.text)).toEqual(['Part before the window.\nPart inside the window.'])
    expect(whole[0].timestamp < stamp).toBe(true)
    expect(turns(tailRows)[MULTI.length - 1].map((r) => [r.text, r.timestamp])).toEqual(whole.map((r) => [r.text, r.timestamp]))
  })

  it('a cut window that begins after a message\'s words gives its tool rows as every other window does: the same rows at the same times', () => {
    const at = MULTI.findIndex((m) => m.kind === 'words, then two tool calls')
    const whole = turns(tailRows)[at]
    expect(whole.map((r) => r.kind ?? 'words')).toEqual(['words', 'tool', 'tool'])
    // The window begins at the line of the first call: the message's words are above it.
    const from = main.lastIndexOf('\n', main.indexOf(`"tu-reply-${at}-1"`)) + 1
    expect(main.slice(0, from)).toContain('Two checks.')
    const inside = turns([{ role: 'user', text: '', timestamp: '' }, ...transcriptRowsFromJsonl(main.slice(from), { cut: true }) as Timed[]])[0]
    expect(inside.slice(0, 2)).toEqual(whole.slice(1))
  })
})

// ── What else the tail parser keeps right when a block gives no row ──

describe('a text block of nothing but Walnut\'s lines gives no row and changes nothing around it (the tail parser)', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 11, 18, 0, s)).toISOString()
  const said = (id: string, text: string, timestamp?: string) => ({ type: 'assistant', parent_tool_use_id: null, ...(timestamp ? { timestamp } : {}), message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
  const person = (text: string, timestamp: string) => ({ type: 'user', subtype: 'walnut-injected', walnutMessageId: `qm-${timestamp}`, timestamp, message: { role: 'user', content: text } })
  const rows = (lines: unknown[]) => transcriptRowsFromJsonl(lines.map((l) => JSON.stringify(l)).join('\n') + '\n') as Array<Row & { timestamp: string; opensTurn?: true }>

  it('a turn the CLI began on a hidden line opens on the first row the turn does give', () => {
    const wake = { type: 'user', origin: { kind: 'task-notification' }, timestamp: at(2), message: { role: 'user', content: '<task-notification>\n<task-id>agent-1</task-id>\n<status>completed</status>\n</task-notification>' } }
    const got = rows([person('Run the checks.', at(0)), said('m1', 'On it.', at(1)), wake, said('m2', END, at(3)), said('m3', 'The agent is done.', at(4))])
    expect(got.map((r) => [r.text, r.opensTurn])).toEqual([['Run the checks.', undefined], ['On it.', undefined], ['The agent is done.', true]])
  })

  it('a reply-language note still drops the rows its reply gave, and only them, when the reply\'s first block gave none', () => {
    const note = { type: 'user', isMeta: true, timestamp: at(4), message: { role: 'user', content: `Stop hook feedback: - ${HIDDEN_FROM_CHAT_MARK} Write your last reply again ${SENT_BACK_FOR_LANGUAGE}.` } }
    const got = rows([person('Tidy the marina records.', at(0)), said('m1', 'First words.', at(1)), said('m2', OPEN, at(2)), said('m2', 'Words in the wrong language.', at(3)), note, said('m3', 'The rewrite.', at(5))])
    expect(got.map((r) => r.text)).toEqual(['Tidy the marina records.', 'First words.', 'The rewrite.'])
  })

  it('it takes no time of the window: the rows after it on lines without a time count from the stamped line as if it were not there, the same on every read', () => {
    const lines = [person('Tidy the marina records.', at(0)), said('m1', `${OPEN}\n${END}`), said('m2', 'Done.'), said('m3', ABOUT), said('m4', 'And checked.')]
    const got = rows(lines)
    expect(got.map((r) => [r.text, r.timestamp])).toEqual([
      ['Tidy the marina records.', at(0)],
      ['Done.', new Date(Date.parse(at(0)) + 1).toISOString()],
      ['And checked.', new Date(Date.parse(at(0)) + 2).toISOString()],
    ])
    expect(rows(lines)).toEqual(got)
  })

  // A message written as several lines (one per block, one message id): its words are one row.
  const called = (id: string, command: string, timestamp?: string) => ({ type: 'assistant', parent_tool_use_id: null, ...(timestamp ? { timestamp } : {}), message: { id, role: 'assistant', content: [{ type: 'tool_use', id: `tu-${id}-${command}`, name: 'Bash', input: { command } }] } })

  it('a reply-language note drops the one text row of a message written as words, a tool call, words, and keeps its tool row', () => {
    const note = { type: 'user', isMeta: true, timestamp: at(5), message: { role: 'user', content: `Stop hook feedback: - ${HIDDEN_FROM_CHAT_MARK} Write your last reply again ${SENT_BACK_FOR_LANGUAGE}.` } }
    const got = rows([person('Tidy the marina records.', at(0)), said('m1', 'First words.', at(1)), said('m2', 'Wrong language, part one.', at(2)), called('m2', 'ls marina', at(3)), said('m2', 'Wrong language, part two.', at(4)), note, said('m3', 'The rewrite.', at(6))])
    expect(got.map((r) => [r.text, r.kind])).toEqual([['Tidy the marina records.', undefined], ['First words.', undefined], ['Bash', 'tool'], ['The rewrite.', undefined]])
  })

  it('a turn the CLI began on a hidden line opens on the tool row of a message whose words were only a card line', () => {
    const wake = { type: 'user', origin: { kind: 'task-notification' }, timestamp: at(2), message: { role: 'user', content: '<task-notification>\n<task-id>agent-1</task-id>\n<status>completed</status>\n</task-notification>' } }
    const got = rows([person('Run the checks.', at(0)), said('m1', 'On it.', at(1)), wake, said('m2', END, at(3)), called('m2', 'ls acme', at(4)), said('m3', 'The agent is done.', at(5))])
    expect(got.map((r) => [r.text, r.kind, r.opensTurn])).toEqual([['Run the checks.', undefined, undefined], ['On it.', undefined, undefined], ['Bash', 'tool', true], ['The agent is done.', undefined, undefined]])
  })

  it('a message of two text lines without a time is one row and takes one time of the window, the same on every read', () => {
    const lines = [person('Tidy the marina records.', at(0)), said('m1', 'Part one.'), said('m1', `Part two.\n${END}`), said('m2', 'And checked.')]
    const got = rows(lines)
    expect(got.map((r) => [r.text, r.timestamp])).toEqual([
      ['Tidy the marina records.', at(0)],
      ['Part one.\nPart two.', new Date(Date.parse(at(0)) + 1).toISOString()],
      ['And checked.', new Date(Date.parse(at(0)) + 2).toISOString()],
    ])
    expect(rows(lines)).toEqual(got)
  })
})

// ── The class: every place in src that writes a row with `role: 'assistant'` ──

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx|mjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** A row (or message) written with the assistant's role, in either quote. */
const ASSISTANT_ROW = /\brole:\s*(['"])assistant\1/
/** The function that takes Walnut's lines out of a stored reply and keeps them beside it (lib/internal-lines.ts), and the one that wraps it for a row. */
const THROUGH = /\b(?:replyAsRead|splitInternalLines)\s*\(/

/**
 * The files that build a row of a session's transcript (the phone's rows, or the history rows the
 * leader's builder turns into them) from text a model wrote, and how each takes Walnut's lines out.
 * Each must call one of the THROUGH functions itself.
 */
const REPLY_ROW_PRODUCERS: Record<string, string> = {
  'src/core/sessions/transcript-from-jsonl.ts': 'the tail of a stream file: every reply row\'s text is replyAsRead of its API message\'s joined text (checked line by line below)',
  'src/providers/acp-journal-projector.ts': 'an ACP engine\'s history rows, which the leader\'s builder turns into the phone\'s: shownAcpMessages, splitInternalLines for the text and readAboutTag for the about line',
}

/**
 * Every other file of `src/` that writes `role: 'assistant'`, and why its text is no model's reply
 * put on a session's transcript row as written. A new file fails this until it is listed here, or
 * above with the function it goes through.
 */
const NOT_A_REPLY_ROW: Record<string, string> = {
  'src/core/session-projection.ts': 'the leader\'s builder: text rows take `role` and `text` from the history parse\'s rows (history-parse.ts, checked below); its literal rows are thinking and tool rows',
  'src/web/routes/api-v1.ts': 'the Main chat\'s rows for the phone (conversation entries, not a session transcript), and the lane read\'s mapping of rows the leader\'s builder already made',
  'src/core/companion-conversation-rows.ts': 'turns transcript rows the leader\'s builder made into the Main chat\'s entries: no model text is read here',
  'src/core/replication/kinds/conversation-bodies.ts': 'the companion\'s copy of a chat\'s finished messages: a row said aloud beside a step (role aside) becomes a message of the assistant\'s there; its words are the leader\'s row\'s, not read here',
  'src/web/routes/cloud-chat-fallback.ts': 'the Main chat\'s kept answers on the companion: conversation entries',
  'src/core/chat-history.ts': 'the Main chat\'s own stored entries',
  'src/web/routes/chat.ts': 'the Main chat\'s own stored entries',
  'src/web/routes/lane-turn-late.ts': 'the Main chat\'s own stored entries',
  'src/web/server.ts': 'the Main chat\'s own stored entries (notices, triage)',
  'src/web/background-compaction.ts': 'the Main chat\'s compaction summary entry',
  'src/core/ai/ai-run.ts': 'messages sent to a model, not rows for a person',
  'src/core/drawings/diagram.ts': 'messages sent to a model, not rows for a person',
  'src/core/stt/engine-llama.ts': 'a message sent to the speech model (the start of its own answer, which names the language to write in), not a row for a person',
  'src/model/micro-agent.ts': 'messages sent to a model, not rows for a person',
  'src/model/providers/adapter-ollama.ts': 'messages sent to a model, not rows for a person',
  'src/model/providers/adapter-openai.ts': 'messages sent to a model, not rows for a person',
  'src/providers/claude-code-session.ts': 'a type of the CLI\'s own stream lines',
}

describe('the class: a transcript row built from a model\'s text goes through the internal-lines functions', () => {
  const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')
  const text = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  /** The code lines of a file, comments left out. */
  const code = (f: string) => text(f).split('\n').map((l) => l.trim()).filter((l) => !l.startsWith('*') && !l.startsWith('/*') && !l.startsWith('//'))

  it('every file of src that writes an assistant row is listed with what it builds', () => {
    const writing = sources(path.join(ROOT, 'src')).filter((f) => ASSISTANT_ROW.test(fs.readFileSync(f, 'utf8'))).map(rel).sort()
    expect(writing).toEqual([...Object.keys(REPLY_ROW_PRODUCERS), ...Object.keys(NOT_A_REPLY_ROW)].sort())
  })

  it('each listed producer calls a function that takes Walnut\'s lines out, and so does the history parse the leader\'s builder reads', () => {
    for (const f of Object.keys(REPLY_ROW_PRODUCERS)) expect(code(f).some((l) => THROUGH.test(l)), f).toBe(true)
    const parse = code('src/core/history-parse.ts')
    expect(parse.some((l) => /const reply = msg\.role === 'assistant' \? splitInternalLines\(text\) : null/.test(l))).toBe(true)
    expect(parse.some((l) => /^markMessageAbout\(result, resultParentIds\)/.test(l))).toBe(true)
    // The leader's builder writes a text row only from such a row: its role and text are the row's own.
    const builder = code('src/core/session-projection.ts')
    expect(builder.some((l) => l === 'role: m.role,')).toBe(true)
    expect(builder.filter((l) => ASSISTANT_ROW.test(l)).every((l) => /kind: '(?:thinking|tool)'/.test(l) || /\? \{ \.\.\.row, role: 'assistant' as const \}/.test(l))).toBe(true)
  })

  it('the tail parser writes an assistant row in three places only: Claude Code\'s own error, a tool call, and a reply as a person reads it', () => {
    const rows = code('src/core/sessions/transcript-from-jsonl.ts').filter((l) => ASSISTANT_ROW.test(l))
    const allowed = [
      /^messages\.push\(\{ role: 'assistant', text: clip\(cliError\), timestamp: times\.of\(i\), cliError: true \}\)$/,
      /^role: 'assistant', text: b\.name \?\? 'tool', timestamp: times\.of\(i\), kind: 'tool',$/,
      /^const said: TranscriptRow = \{ role: 'assistant', text: clip\(reply\.text\), timestamp: times\.of\(i\), \.\.\.\(reply\.about \? \{ about: reply\.about, aboutTagged: true as const \} : \{\}\) \}$/,
    ]
    expect(rows.filter((l) => !allowed.some((a) => a.test(l))), 'a reply row\'s text is replyAsRead(...).text (core/sessions/reply-as-read.ts)').toEqual([])
    expect(rows).toHaveLength(allowed.length)
    // And `reply` is what the one function read off the API message's joined text, nothing else:
    // the text blocks are joined before Walnut's lines are looked for, as the leader joins them.
    expect(code('src/core/sessions/transcript-from-jsonl.ts').filter((l) => /\breply = /.test(l))).toEqual(['const reply = message.textAt === i ? replyAsRead(writtenTextOf(message)) : undefined'])
    expect(code('src/core/sessions/transcript-from-jsonl.ts').filter((l) => /\breplyAsRead\(/.test(l))).toHaveLength(1)
    // The join is the leader's: a newline between the text blocks, then a trim.
    expect(code('src/core/history-parse.ts').some((l) => l === 'let text = textParts.join(\'\\n\').trim();')).toBe(true)
    expect(code('src/core/sessions/reply-messages.ts').some((l) => l.endsWith('.join(\'\\n\').trim()'))).toBe(true)
  })

  it('the check sees a reply put on a row as written', () => {
    expect(ASSISTANT_ROW.test('messages.push({ role: \'assistant\', text: clip(b.text.trim()), timestamp: times.of(i) })')).toBe(true)
    expect(ASSISTANT_ROW.test('rows.push({ role: "assistant", text })')).toBe(true)
    expect(THROUGH.test('messages.push({ role: \'assistant\', text: clip(b.text.trim()), timestamp: times.of(i) })')).toBe(false)
    expect(THROUGH.test('const reply = replyAsRead(b.text)')).toBe(true)
  })
})
