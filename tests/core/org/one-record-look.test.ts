/**
 * The look at the coming conversion to one record per message (src/core/org/one-record-look.ts):
 * what it counts on made-up threads as they are stored today, that it changes nothing, and that no
 * word of a thread is in its report or its log.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-record-look'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { converting, lookAtThread, notable, wordsLostAndExtra, type LookRow } from '../../../src/core/org/one-record-look.js'
import { lookAnswer, LOOK_RULES, readLook, runLook, startLook } from '../../../src/core/org/one-record-look-run.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { sharedAnswers } from '../../../src/core/org/thread-view.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'

const NODE = 'node-look'
const NOW = Date.now()
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

const POST = 'The frost is over, so the tomatoes can go out this week.'
const PICK = 'Which bed do the tomatoes go in? The north bed gets full sun and the south bed is nearer the tap.'
const SPROUT = 'Eleven of the twelve beans came up and the last pot was dry.'
const WORDS = ['frost', 'tomatoes', 'north', 'beans', 'sprout', 'gate', 'hinge', 'fence', 'Marigold']

const threads = (): OrgThread[] => [
  // A first post and a decision one write stored: drawn as two today.
  { id: 'th-00000000000a', title: 'Marigold bed', state: 'needs', by: 'agent', createdAt: ago(60), updatedAt: ago(60), needsAt: ago(60), ask: 'Which bed?', options: [{ id: 'north', label: 'North' }, { id: 'south', label: 'South' }], reply: PICK, replyAt: ago(60), opener: { from: 'node', text: POST, at: ago(60), by: 'agent' }, messages: [] },
  // An answer only the summary holds.
  { id: 'th-00000000000b', title: 'Beans', state: 'answered', by: 'human', createdAt: ago(50), updatedAt: ago(40), messages: [{ id: 'tm-00000000000b', at: ago(50), text: 'Did the beans sprout?' }], reply: SPROUT, replyAt: ago(40), replyBy: 'agent' },
  // Read in the old marks.
  { id: 'th-00000000000c', title: 'The gate', state: 'answered', by: 'human', createdAt: ago(30), updatedAt: ago(5), messages: [{ id: 'tm-00000000000c', at: ago(30), text: 'Is the gate mended?', readAt: ago(5), answer: { text: 'The hinge is new and the gate shuts.', at: ago(20) } }] },
] as unknown as OrgThread[]
const by = <T extends { thread: string }>(rows: readonly T[], id: string) => rows.find((r) => r.thread === id)!
const looked = (t: OrgThread, convert?: typeof converting): LookRow => lookAtThread(t, { node: NODE, marks: { req: 1, tno: 1 } as never, at: ago(0), shared: sharedAnswers([t]) }, convert)

describe('what it counts', () => {
  it('a post and a decision of one write are one message, the decision; the post\'s words are kept', () => {
    const r = looked(threads()[0]!)
    expect(r).toMatchObject({ messages: [2, 1], decisions: [1, 1], twice: [0, 0], joined: 1, joinedUnread: 1, unread: [1, 0], lost: 0, extra: 0 })
    expect(notable(r)).toBe(false)
  })
  it('an answer only the summary holds is one message, unread before and after', () => {
    expect(looked(threads()[1]!)).toMatchObject({ messages: [1, 2], unread: [1, 1], added: 1, twice: [0, 0], lost: 0, extra: 0 })
  })
  it('what he read stays read', () => {
    expect(looked(threads()[2]!)).toMatchObject({ messages: [2, 2], unread: [0, 0], gone: 0, back: 0, lost: 0, extra: 0 })
  })
  it('today\'s card is the judge of unread: a reply an older rule marked read, that the card still counts, is unread after', () => {
    const t = threads()[2]!
    const m = t.messages[0]!
    const numbered = { ...t, messages: [{ ...m, readAt: undefined, req: 1, round: 'A', n: 1, replies: [{ name: 'A1', at: m.answer!.at, filedAt: m.answer!.at, kind: 'answer', from: 'answer', text: m.answer!.text, acted: { at: ago(4), how: 'legacy' } }] }] } as unknown as OrgThread
    expect(looked(numbered)).toMatchObject({ unread: [1, 1], gone: 0, back: 0 })
  })
  it('a conversion that marks an unread one read, or a read one unread, is told', () => {
    const flip = (acted: unknown): typeof converting => (x, o) => {
      const c = converting(x, o)
      return { ...c, thread: { ...c.thread, messages: c.thread.messages.map((m) => ({ ...m, replies: m.replies?.map((r) => ({ ...r, acted })) })) } as OrgThread }
    }
    const gone = looked(threads()[1]!, flip({ at: ago(1), how: 'legacy' }))
    expect([gone.gone, gone.back, notable(gone)]).toEqual([1, 0, true])
    const back = looked(threads()[2]!, flip(undefined))
    expect([back.gone, back.back, notable(back)]).toEqual([0, 1, true])
  })
  it('a conversion that loses one text and adds another is told as one and one, though the count is the same', () => {
    const broken: typeof converting = (t, o) => {
      const c = converting(t, o)
      const messages = c.thread.messages.map((m) => ({ ...m, replies: m.replies?.map((r) => ({ ...r, text: 'A sentence nobody wrote about the garden shed.' })) }))
      return { ...c, thread: { ...c.thread, messages } as OrgThread }
    }
    const r = looked(threads()[2]!, broken)
    expect(r).toMatchObject({ messages: [2, 2], lost: 1, extra: 1 })
    expect(notable(r)).toBe(true)
  })
  it('words are kept inside longer ones, by a message or beside them; new words nobody said are told', () => {
    const said = [{ text: 'The gate shuts.' }, { text: 'The hinge is new.' }]
    expect(wordsLostAndExtra(said, { messages: [{ text: 'The gate shuts. The latch too.' }], beside: ['The hinge is new.'] })).toEqual({ lost: [], extra: [{ text: 'The gate shuts. The latch too.' }] })
    expect(wordsLostAndExtra(said, { messages: [{ text: 'The gate shuts.' }], beside: [] })).toEqual({ lost: [said[1]], extra: [] })
  })
})

/** The node's messages of the list after: kind, source, words, unread. */
const listAfter = (t: OrgThread) => {
  const o = { node: NODE, marks: { req: 1, tno: 1 }, at: ago(0), shared: sharedAnswers([t]) }
  const made = converting(t, o as never).thread
  const all = [...((made.opener as { replies?: ThreadReply[] } | undefined)?.replies ?? []), ...made.messages.flatMap((m) => (m as { replies?: ThreadReply[] }).replies ?? [])]
  return { made, list: all.map((x) => [x.kind, x.from, x.text, x.acted ? 'acknowledged' : 'read']) }
}
const base = { state: 'working', by: 'agent', createdAt: ago(90), updatedAt: ago(10) }
const his = (n: string, min: number, text: string, more: object = {}) => ({ id: `tm-0000000000${n}`, at: ago(min), text, ...more })
const rp = (name: string, min: number, text: string, more: object = {}) => ({ name, id: `rp-0000000000${name.toLowerCase()}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', text, ...more })
const HINGE = 'The hinge is new and the gate shuts without a push from the inside.'
const FENCE = 'The fence posts are in, and the wire goes up when the weather is dry.'
const LATCH = 'The latch sticks in the rain, so it gets a drop of oil in the spring.'

/** What older releases stored: each is a real shape of the store the counts found, in made-up words. */
const SHAPES: Array<{ name: string; t: object; want: Partial<LookRow>; list: unknown[]; description?: string }> = [
  {
    name: 'one answer under two of his lines is one message',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, HINGE)] }), his('02', 59, 'And the hinge?', { req: 1, answer: { text: HINGE, at: ago(50) } })] },
    want: { added: 0, joined: 0 }, list: [['answer', 'answer', HINGE, 'read']],
  },
  {
    name: 'a first post whose copy the reply of the same write took the place of: its words go to the Description',
    t: { ...base, opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent', req: 1, round: 'A', replies: [rp('A1', 90, HINGE, { from: 'summary', kind: 'update' })] }, reply: HINGE, replyAt: ago(90), messages: [] },
    want: { added: 0, joined: 0 }, list: [['update', 'summary', HINGE, 'read']], description: FENCE,
  },
  {
    name: 'a first post beside the reply of the same write is that reply',
    t: { ...base, opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent', req: 1, round: 'A', replies: [rp('A1', 90, FENCE, { from: 'opener', kind: 'update' }), rp('A2', 90, HINGE, { from: 'summary', kind: 'update' })] }, reply: HINGE, replyAt: ago(90), messages: [] },
    want: { added: 0, joined: 1 }, list: [['update', 'summary', HINGE, 'read']], description: FENCE,
  },
  {
    name: 'an answer whose reply a later write of the turn took the place of is a message again',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, answerFiled: `${ago(50)}#x`, replies: [rp('A1', 50, FENCE)] })], reply: FENCE, replyAt: ago(49) },
    want: { added: 1, joined: 0 }, list: [['answer', 'answer', FENCE, 'read'], ['answer', 'answer', HINGE, 'read']],
  },
  {
    name: 'an answer and the summary of the same turn, filed under two of his messages, are one message in the fuller words',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, replies: [rp('A1', 50, HINGE, { sid: 'sid-a' })] }), his('02', 55, 'Can you look at the latch too?', { req: 2, round: 'B', replies: [rp('B1', 49, `${HINGE} ${LATCH}`, { from: 'summary', kind: 'update', sid: 'sid-a' })] })], reply: `${HINGE} ${LATCH}`, replyAt: ago(49) },
    want: { twice: [1, 0], joined: 1, added: 0 }, list: [['answer', 'answer', `${HINGE} ${LATCH}`, 'read']],
  },
  {
    name: 'the same words said again another day under another question are two messages, told apart',
    t: { ...base, messages: [his('01', 6000, 'Is the gate mended?', { req: 1, round: 'A', readAt: ago(5900), answer: { text: HINGE, at: ago(5950) }, replies: [rp('A1', 5950, HINGE)] }), his('02', 55, 'And now?', { req: 2, round: 'B', answer: { text: HINGE, at: ago(50) }, replies: [rp('B1', 50, HINGE)] })] },
    want: { twice: [0, 0], again: 1, joined: 0, added: 0 }, list: [['answer', 'answer', HINGE, 'read'], ['answer', 'answer', HINGE, 'read']],
  },
  {
    name: 'an older note at a summary\'s end is a message of its own, read, and never filed again with the summary',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A' })], reply: `${HINGE}\n\n**Earlier on this card:** ${FENCE}`, replyAt: ago(40) },
    want: { extra: 0 }, list: [['update', 'summary', FENCE, 'acknowledged'], ['update', 'summary', HINGE, 'read']],
  },
  {
    name: 'words he has not read whose only record is a question that ended are words to read',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', replies: [rp('A1', 50, HINGE, { kind: 'ask', from: 'ask', ask: 'Oil it now?' })] })], reply: HINGE, replyAt: ago(50) },
    want: { decisions: [0, 0], added: 0 }, list: [['update', 'ask', HINGE, 'read']],
  },
]

describe('what older releases stored', () => {
  it.each(SHAPES)('$name', ({ t: made, want, list, description }) => {
    const t = { id: 'th-00000000000d', title: 'Marigold bed', ...made } as unknown as OrgThread
    const r = looked(t)
    expect(r).toMatchObject({ gone: 0, back: 0, lost: 0, extra: 0, ...want })
    expect(notable(r), JSON.stringify(r)).toBe(false)
    const after = listAfter(t)
    expect(after.list).toEqual(list)
    expect(after.made.description).toBe(description)
    // Done once: nothing is left to do, and no reason tells a word.
    const again = looked(after.made)
    expect(again).toMatchObject({ gone: 0, back: 0, lost: 0, extra: 0, added: 0, joined: 0 })
    for (const w of WORDS) expect(JSON.stringify(r).toLowerCase()).not.toContain(w.toLowerCase())
  })
})

describe('the run', () => {
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _forgetNumberMarks()
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: threads() }))
  })
  afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('changes no thread, and keeps counts with no word of one, in the report or the log', async () => {
    const before = await store.readThreads(NODE)
    const lines: unknown[] = []
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((l) => vi.spyOn(log.task, l).mockImplementation((...a: unknown[]) => { lines.push(a) }))
    // One thread cannot be read, and its error quotes its words.
    const report = await runLook((t, o) => { if (t.id.endsWith('c')) throw new TypeError(`cannot read ${t.messages[0]!.text}`); return lookAtThread(t, o) })
    spies.forEach((s) => s.mockRestore())
    expect(await store.readThreads(NODE)).toEqual(before)
    expect(report!.rows).toHaveLength(2)
    expect(report!.failed).toEqual([{ thread: 'th-00000000000c', node: NODE, error: 'TypeError' }])
    expect(by(report!.rows, 'th-00000000000a').joined).toBe(1)

    const kept = await fsp.readFile(path.join(WALNUT_HOME, 'org', 'one-record-look.json'), 'utf8')
    expect(lines.length).toBeGreaterThan(0)
    const all = [kept, JSON.stringify(lines), JSON.stringify(lookAnswer(report!, notable, true))].join('\n').toLowerCase()
    for (const w of WORDS) expect(all, w).not.toContain(w.toLowerCase())
  })

  it('answers its sums, and only the threads worth a look unless all are asked', async () => {
    const report = (await runLook())!
    const a = lookAnswer(report, notable) as { totals: Record<string, unknown>; rows: LookRow[]; threads: number; notable: number }
    expect(a).toMatchObject({ threads: 3, notable: 0, rows: [], totals: { messages: [5, 5], unread: [2, 1], gone: 0, back: 0, decisions: [1, 1], threadsTwice: [0, 0], joined: 1, joinedUnread: 1, added: 1, lost: 0, extra: 0 } })
    expect((lookAnswer(report, notable, true) as typeof a).rows).toHaveLength(3)
  })

  it('is made once: a later start finds the counts and makes none, and an ephemeral server never does', async () => {
    startLook({ ephemeral: true, afterMs: 0 })
    startLook({ afterMs: 0 })
    await vi.waitFor(async () => expect((await readLook())?.rules).toBe(LOOK_RULES), 10_000)
    // The next start asks for the counts, finds them and is done: no node is read.
    const nodes = vi.spyOn(store, 'listThreadNodes')
    const asked = vi.fn(readLook)
    startLook({ afterMs: 0, read: asked })
    await vi.waitFor(() => expect(asked).toHaveResolved())
    expect(nodes).not.toHaveBeenCalled()
    nodes.mockRestore()
  })
})
