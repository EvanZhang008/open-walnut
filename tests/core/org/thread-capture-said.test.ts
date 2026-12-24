/**
 * The note on his message with the line's word on its reply in force (experiment threads_reply_said,
 * slice 3d; thread-capture.ts threadHintText, thread-capture-said.ts): his message's number right
 * after where it went (" as #58"; a new thread "filed as new thread th-x (#58)", one "as") and update
 * among the states, in about 15 bytes a message; with it off, today's words to the byte; and the
 * number is the one the store's own step gives, found on a slice of the node's file (review 3d M1).
 * Invented garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-capture-said'))
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { numberingSlice, saidNoteOf } from '../../../src/core/org/thread-capture-said.js'
import { threadOfHintText } from '../../../src/core/org/reply-thread.js'
import { emptyThreads, fileMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { withRequests, FIRST_MARKS } from '../../../src/core/org/thread-requests-write.js'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
const base: ThreadHintState = { threadId: 'th-aaaaaa02', title: 'Bulb depth', created: false, followUp: false, duplicate: false, open: [], closed: [], card: true }

afterEach(() => { setReplySaid(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setThreadsRequests(false); _forgetNumberMarks() })

describe('the note says his number and update only with the contract in force', () => {
  const shapes: Array<[string, ThreadHintState]> = [
    ['filed under', base],
    ['a follow-up', { ...base, followUp: true }],
    ['a follow-up he reopened', { ...base, followUp: true, joined: 'reopened' }],
    ['right after his last', { ...base, joined: 'recent' }],
    ['already filed', { ...base, duplicate: true }],
    ['a new thread', { ...base, created: true }],
    ['a new thread he branched out', { ...base, created: true, branchedOut: { id: 'th-aaaaaa01', title: 'Bulbs' } }],
  ]

  it.each(shapes)('%s: today\'s words with no said; the number right after where it went, and update, with it', (_name, s) => {
    const today = threadHintText(s)
    expect(threadHintText({ ...s, said: undefined })).toBe(today)
    const on = threadHintText({ ...s, said: { req: 58 } })
    // A new thread already reads "filed as": its number in brackets (" (#58)"), never a second "as".
    const said = s.created ? ' (#58)' : ' as #58'
    expect(on.split(said).length).toBe(2)
    expect(on).not.toMatch(/ as [^.]* as #58/)
    expect(on.replace(said, '').replace('working, update, waiting', 'working, waiting')).toBe(today)
    // " as #58" (or " (#58)") and ", update": the per-message cost of the contract.
    expect(bytes(on) - bytes(today)).toBeLessThanOrEqual(15)
  })

  it('a message that is no request (a reaction, a choice): no number, update still among the states', () => {
    const on = threadHintText({ ...base, joined: 'reaction', said: {} })
    expect(on).not.toMatch(/#\d/)
    expect(on).toContain('reply state: working, update, waiting, answered, done')
  })

  it('the place of the number reads as the note reads: right after where it went', () => {
    expect(threadHintText({ ...base, said: { req: 3 } })).toMatch(/^filed under thread th-aaaaaa02 "Bulb depth" as #3\. End your reply with: /)
    expect(threadHintText({ ...base, followUp: true, said: { req: 4 } })).toMatch(/^a follow-up in thread th-aaaaaa02 "Bulb depth", filed there as #4\. /)
    // The for-now hold is gone (2026-12-19): a new thread reads the same with one matter on.
    setOneMatter(true)
    expect(threadHintText({ ...base, created: true, said: { req: 58 } })).toMatch(/^filed as new thread th-aaaaaa02 \(#58\)\. /)
    expect(threadHintText({ ...base, created: true, branchedOut: { id: 'th-aaaaaa01', title: 'Bulbs' }, said: { req: 59 } })).toMatch(/^filed as new thread th-aaaaaa02 \(#59\), a sub-thread he branched out of th-aaaaaa01 /)
    // The reader of a hint's thread knows each head as before (reply-thread.ts).
    for (const s of [{ ...base, said: { req: 3 } }, { ...base, created: true, said: { req: 58 } }, { ...base, created: true, branchedOut: { id: 'th-aaaaaa01', title: 'Bulbs' }, said: { req: 59 } }]) expect(threadOfHintText(threadHintText(s))?.id).toBe('th-aaaaaa02')
  })
})

describe('the number is the one the store\'s own step gives', () => {
  const at = '2026-12-10T09:00:00.000Z'
  const empty = emptyThreads('t-garden')
  const inForce = () => { setOneMatter(true); setReplyTag(true); setReplyIsCard(true); setThreadsRequests(true); setReplySaid(true) }

  it('not in force: no note part', async () => {
    const plan = fileMessage(empty, { text: 'How deep do bulbs go?', via: 'chat', at, newThreadId: 'th-aaaaaa02', messageId: 'tm-1' })
    expect(await saidNoteOf('t-garden', empty, plan.file, plan.message.id, at)).toBeUndefined()
    setReplySaid(true)
    expect(await saidNoteOf('t-garden', empty, plan.file, plan.message.id, at)).toBeUndefined()
  })

  it('in force: his first message is #1, and his next one on that thread takes the number withRequests gives it', async () => {
    inForce()
    const one = fileMessage(empty, { text: 'How deep do bulbs go?', via: 'chat', at, newThreadId: 'th-aaaaaa02', messageId: 'tm-1' })
    expect(await saidNoteOf('t-garden', empty, one.file, one.message.id, at)).toEqual({ req: 1 })
    const stored = withRequests(empty, one.file, { node: 't-garden', marks: FIRST_MARKS, at }).file
    const two = fileMessage(stored, { text: 'And compost first?', via: 'follow-up', threadId: 'th-aaaaaa02', at: '2026-12-10T09:05:00.000Z', newThreadId: 'th-aaaaaa03', messageId: 'tm-2' })
    const note = await saidNoteOf('t-garden', stored, two.file, two.message.id, '2026-12-10T09:05:00.000Z')
    const filed = withRequests(stored, two.file, { node: 't-garden', marks: { req: 2, thread: 2 }, at: '2026-12-10T09:05:00.000Z' }).file
    const req = filed.threads.flatMap((t) => t.messages).find((m) => m.id === two.message.id)?.req
    expect(req).toBeGreaterThanOrEqual(1)
    expect(note).toEqual({ req })
  })
})

describe('the number is found on a slice of the node, the same the whole step gives (review 3d M1)', () => {
  const NODE = 't-garden'
  const T0 = Date.parse('2026-12-01T08:00:00.000Z')
  const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
  const hex = (n: number, w: number) => n.toString(16).padStart(w, '0')
  const plants = ['tulips', 'roses', 'beans', 'mulch', 'hedge', 'compost']
  /** Twelve threads of his, three questions each, an answer on each, as filed before any number. */
  function unnumbered(): ThreadsFile {
    let f = emptyThreads(NODE)
    let n = 0
    for (let t = 0; t < 12; t++) {
      const id = `th-${hex(t + 1, 8)}`
      for (let k = 0; k < 3; k++) {
        const r = fileMessage(f, { text: `When do the ${plants[(t + k) % 6]} want water, round ${k}?`, via: k ? 'follow-up' : 'chat', at: at(t * 10 + k * 3), ...(k ? { threadId: id } : {}), newThreadId: id, messageId: `tm-${hex(++n, 8)}` })
        f = { ...r.file, threads: r.file.threads.map((x) => (x.id !== id ? x : { ...x, messages: x.messages.map((m) => (m.id === r.message.id ? { ...m, answer: { text: `Water the ${plants[k % 6]} at dawn.`, at: at(t * 10 + k * 3 + 1) } } : m)) })) }
      }
    }
    return f
  }
  const full = (cur: ThreadsFile, planned: ThreadsFile, id: string, min: number) =>
    withRequests(cur, planned, { node: NODE, marks: FIRST_MARKS, at: at(min) }).file.threads.flatMap((t) => t.messages).find((m) => m.id === id)?.req
  const sliced = (cur: ThreadsFile, planned: ThreadsFile, id: string, min: number) => {
    const s = numberingSlice(cur, planned, NODE, FIRST_MARKS, id)
    return { req: withRequests(s.cur, s.planned, { node: NODE, marks: s.marks, at: at(min) }).file.threads.flatMap((t) => t.messages).find((m) => m.id === id)?.req, threads: s.planned.threads.length }
  }

  it('a numbered node: only his message\'s thread is read, and the number is the whole step\'s', () => {
    const cur = withRequests(emptyThreads(NODE), unnumbered(), { node: NODE, marks: FIRST_MARKS, at: at(200) }).file
    // A follow-up on an old thread, his question in a row on the newest, and a new thread.
    const plans = [
      fileMessage(cur, { text: 'And the roses, after rain?', via: 'follow-up', threadId: 'th-00000003', at: at(210), newThreadId: 'th-0000aa01', messageId: 'tm-0000aa01' }),
      fileMessage(cur, { text: 'Should the beans get mulch?', via: 'follow-up', threadId: 'th-0000000c', at: at(211), newThreadId: 'th-0000aa02', messageId: 'tm-0000aa02' }),
      fileMessage(cur, { text: 'Is the hedge too tall for the fence?', via: 'chat', at: at(212), newThreadId: 'th-0000aa03', messageId: 'tm-0000aa03' }),
    ]
    for (const p of plans) {
      const want = full(cur, p.file, p.message.id, 213)
      expect(want).toBe(37)
      expect(sliced(cur, p.file, p.message.id, 213)).toEqual({ req: want, threads: 1 })
    }
  })

  it('a node never numbered yet (its first write with the switch on): every thread is read, oldest first, the same number', () => {
    const cur = unnumbered()
    const p = fileMessage(cur, { text: 'And the tulips, after frost?', via: 'follow-up', threadId: 'th-00000002', at: at(220), newThreadId: 'th-0000aa04', messageId: 'tm-0000aa04' })
    const want = full(cur, p.file, p.message.id, 221)
    expect(want).toBe(37)
    expect(sliced(cur, p.file, p.message.id, 221)).toEqual({ req: want, threads: 12 })
  })

  it('a number another node gave and a malformed one leave the marks as the store reads them', () => {
    const base = withRequests(emptyThreads(NODE), unnumbered(), { node: NODE, marks: FIRST_MARKS, at: at(200) }).file
    const cur: ThreadsFile = { ...base, threads: base.threads.map((t, i) => (i !== 0 ? t : { ...t, messages: t.messages.map((m, k) => (k === 0 ? { ...m, req: 90, reqNode: 't-orchard' } : k === 1 ? { ...m, req: -4 as number } : m)) })) }
    const p = fileMessage(cur, { text: 'When should the compost be turned?', via: 'chat', at: at(230), newThreadId: 'th-0000aa05', messageId: 'tm-0000aa05' })
    const want = full(cur, p.file, p.message.id, 231)
    expect(sliced(cur, p.file, p.message.id, 231).req).toBe(want)
  })
})
