/**
 * One reply left to read on a thread, on his own word (src/core/org/thread-keep-one.ts): every other
 * reply is read on both records (the read marks and each reply's own act), told apart from his own
 * press, nothing deleted; a thread that waits on his decision is not touched. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../../src/core/org/reply-card-switch'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model'
import { requestsOf, validReplies, type ThreadReply } from '../../../src/core/org/thread-requests'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write'
import { sweepUnseen } from '../../../src/core/org/thread-sweep'
import { undoOlderIn } from '../../../src/core/org/thread-sweep-batch'
import { withCovered } from '../../../src/core/org/thread-covered'
import { withQuietRead } from '../../../src/core/org/thread-done-marks'
import { coversRefusal, keepOneIn, parseKeepOne } from '../../../src/core/org/thread-keep-one'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const AT = '2026-12-14T12:00:00.000Z'
const day = (d: number, m = 0) => `2026-12-${String(d).padStart(2, '0')}T09:${String(m).padStart(2, '0')}:00.000Z`
const WORD = { at: '2026-12-14T11:58:00.000Z', text: 'clean it up, so each thread only has one message' }
const NODE = 'task-allotment'
const T = 'th-0000000e0001'
const M1 = 'tm-0000000e0011', M2 = 'tm-0000000e0012', M3 = 'tm-0000000e0013'

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => true) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => false) })

type Msg = OrgThread['messages'][number]
const ask = (id: string, at: string, text: string, answer?: { text: string; at: string }): Msg =>
  ({ id, at, text, via: 'chat', readsNothing: true, ...(answer ? { answer: { ...answer, part: true } } : {}) }) as Msg
const thread = (messages: Msg[], more: Partial<OrgThread> = {}): OrgThread =>
  ({ id: T, title: 'The compost heap', titled: true, state: 'answered', createdAt: day(1), updatedAt: day(12), by: `task:${NODE}`, messages, ...more }) as OrgThread
/** The file as a write leaves it: every reply filed under its request. */
const filed = (...threads: OrgThread[]): ThreadsFile => {
  const file = { version: 1, taskId: NODE, threads } as ThreadsFile
  return withRequests({ ...file, threads: [] }, file, { node: NODE, marks: FIRST_MARKS, at: day(1) }).file
}
const three = (more: Partial<OrgThread> = {}) => thread([
  ask(M1, day(2), 'Is the compost ready?', { text: 'Not yet, two more weeks.', at: day(2, 5) }),
  ask(M2, day(3), 'Did you turn it?', { text: 'Turned on Monday.', at: day(3, 5) }),
  ask(M3, day(4), 'So where does it stand?', { text: 'The whole story: turned, and ready on Friday.', at: day(4, 5) }),
], more)
const replies = (t: OrgThread): ThreadReply[] => requestsOf(t).flatMap((v) => [...v.replies])
const unread = (t: OrgThread): string[] => replies(t).filter((r) => !r.acted && r.kind !== 'ask' && r.kind !== 'working').map((r) => r.text)
const unseen = (t: OrgThread): string[] => sweepUnseen(t, NOW).map((u) => u.id)

describe('coversRefusal', () => {
  const t = () => filed(three()).threads[0]!
  const no = (covers: string, reply = 'All of it.', of = t()) => coversRefusal(of, new Set(), NOW, covers, reply)
  it('lets a reply cover what is unread up to the time it names, and refuses when a result came after', () => {
    expect(no(day(4, 5))).toBeNull()
    expect(no(day(3, 5))).toMatchObject({ stale: true, message: expect.stringContaining(`"covers": "${day(4, 5)}"`) })
    // The very words that came after, sent again or held whole, are held.
    expect(no(day(3, 5), 'The whole story: turned, and ready on Friday.')).toBeNull()
    expect(no(day(3, 5), 'The whole story: turned, and ready on Friday.\n\nThe bin is full too.')).toBeNull()
  })
  it('refuses a reply that is only a piece of the result that came after', () => {
    const of = filed(thread([ask(M1, day(2), 'Are the poles up?', { text: 'Half of them.', at: day(2, 5) }), ask(M2, day(3), 'And now?', { text: 'Every pole is up. But two of them snapped and must be replaced.', at: day(3, 5) })])).threads[0]!
    expect(no(day(2, 5), 'Every pole is up.', of)).toMatchObject({ stale: true })
  })
  it('refuses a time that is no reply here: later than the newest, or no full time', () => {
    for (const bad of ['yes', '2030', '2099-01-01T00:00:00.000Z', AT]) expect(no(bad), bad).toMatchObject({ stale: false })
  })
})

describe('withCovered', () => {
  const ALL = 'All of it: turned on Monday, and ready on Friday.'
  const over = (more: Partial<OrgThread> = {}) => filed(three({ reply: ALL, replyAt: day(5), ...more }))
  const cover = (f: ThreadsFile, upTo = day(4, 5)) => withQuietRead(f, withCovered(f, { thread: T, upTo }, AT), AT).threads[0]!
  const edit = (f: ThreadsFile, fn: (r: ThreadReply, m: Msg) => ThreadReply): ThreadsFile =>
    ({ ...f, threads: f.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, replies: validReplies((m as { replies?: unknown }).replies).map((r) => fn(r, m)) }) as Msg) })) })

  it('leaves the reply that holds the others as the one thing to read, on both records, every word kept', () => {
    const f = over()
    expect(unread(f.threads[0]!)).toHaveLength(4)
    const t = cover(f)
    expect(unread(t)).toEqual([ALL])
    expect(unseen(t)).toEqual(['description'])
    expect(replies(t).map((r) => r.text)).toEqual(replies(f.threads[0]!).map((r) => r.text))
    expect(replies(t).filter((r) => r.text !== ALL).map((r) => r.acted)).toEqual([1, 2, 3].map(() => ({ at: AT, how: 'done', in: day(5) })))
    expect(t.updatedAt).toBe(f.threads[0]!.updatedAt)
  })
  it('never marks the reply that holds them, filed into an older one with its time, while an "on it" line came later', () => {
    const f = edit(over(), (r, m) => (r.text === ALL ? { ...r, at: day(3, 6) } : m.id === M3 ? { ...r, kind: 'update', told: true, acted: { at: day(4, 6), how: 'told' }, at: day(4, 6) } as ThreadReply : r))
    expect(unread(cover(f, day(3, 6)))).toEqual([ALL])
  })
  it('reads the first post of a thread the node opened', () => {
    const f = filed(thread([], { opener: { text: 'The bin is full.', at: day(2), from: 'node', by: `task:${NODE}` } as never, reply: 'The bin is full, and a second one is on its way.', replyAt: day(5) }))
    expect(unseen(f.threads[0]!)).toContain('opener')
    expect(unseen(cover(f, day(2)))).toEqual(['description'])
  })
  it('leaves one he put aside until later, his decisions, what came after, and a closed thread', () => {
    const aside = edit(over(), (r, m) => (m.id === M1 ? { ...r, snoozed: { until: day(20), at: day(6) } } as ThreadReply : r))
    expect(unread(cover(aside))).toEqual(['Not yet, two more weeks.', ALL])
    expect(unread(cover(over(), day(3, 5)))).toEqual(['The whole story: turned, and ready on Friday.', ALL])
    const shut = over({ closed: { how: 'dropped', at: day(6), by: `task:${NODE}` } } as never)
    expect(withCovered(shut, { thread: T, upTo: day(4, 5) }, AT)).toBe(shut)
  })
})

describe('keepOneIn', () => {
  it('leaves the newest reply unread and reads the rest on both records, on his word, changing nothing else', () => {
    const f = filed(three())
    expect(unseen(f.threads[0]!)).toHaveLength(3)
    const out = keepOneIn(f, [{ thread: T }], AT, NOW, WORD)
    expect(out.skipped).toEqual([])
    expect(out.kept).toEqual([{ thread: T, kept: M3, keptAt: day(4, 5), read: 2 }])
    const t = out.file.threads[0]!
    expect(unseen(t)).toEqual([M3])
    expect(unread(t)).toEqual(['The whole story: turned, and ready on Friday.'])
    // Told apart from his own press, with the message it rests on; and kept whole by the reader.
    const acted = replies(t).filter((r) => r.acted)
    expect(acted).toHaveLength(2)
    for (const r of acted) expect(r.acted).toEqual({ at: AT, how: 'ack', word: WORD })
    expect(validReplies(acted)).toEqual(acted)
    // Nothing deleted; no state, no close, no time a list sorts by.
    expect(t.messages.map((m) => m.answer?.text)).toEqual(f.threads[0]!.messages.map((m) => m.answer?.text))
    expect({ state: t.state, closed: t.closed, updatedAt: t.updatedAt, by: t.by }).toEqual({ state: 'answered', closed: undefined, updatedAt: day(12), by: `task:${NODE}` })
  })

  it('keeps the summary when it is the newest, and reads its own mark with none of the answers', () => {
    const f = filed(three({ reply: 'In short: it is ready and spread.', replyAt: day(6) } as Partial<OrgThread>))
    const out = keepOneIn(f, [{ thread: T }], AT, NOW, WORD)
    expect(out.kept).toMatchObject([{ kept: 'description', keptAt: day(6) }])
    expect(unseen(out.file.threads[0]!)).toEqual(['description'])
    expect(unread(out.file.threads[0]!)).toEqual(['In short: it is ready and spread.'])
  })

  it('keeps the box named, and the later one goes with the rest', () => {
    const f = filed(three({ reply: 'One more thing about Monday.', replyAt: day(6) } as Partial<OrgThread>))
    const out = keepOneIn(f, [{ thread: T, keep: M3 }], AT, NOW, WORD)
    expect(out.kept).toMatchObject([{ kept: M3 }])
    expect(unseen(out.file.threads[0]!)).toEqual([M3])
    expect(unread(out.file.threads[0]!)).toEqual(['The whole story: turned, and ready on Friday.'])
    expect(out.file.threads[0]!.entriesRead?.description).toBe(day(6))
    expect(keepOneIn(f, [{ thread: T, keep: 'tm-0000000e0099' }], AT, NOW, WORD)).toMatchObject({ kept: [], skipped: [{ thread: T, why: 'no_keep' }] })
  })

  it('reads the older replies no box draws any more', () => {
    const f = filed(three())
    // An earlier update of the same request, still unread on the reply's own record.
    const old = { name: 'A9', at: day(2, 1), filedAt: day(2, 1), kind: 'update', text: 'I will look at it.', from: 'summary' } as ThreadReply
    const m = f.threads[0]!.messages[0] as Msg & { replies?: ThreadReply[] }
    f.threads[0]!.messages[0] = { ...m, replies: [...(m.replies ?? []), old] } as Msg
    expect(unread(f.threads[0]!)).toHaveLength(4)
    expect(unread(keepOneIn(f, [{ thread: T }], AT, NOW, WORD).file.threads[0]!)).toHaveLength(1)
  })

  it('leaves one of two copies of the same words', () => {
    const words = 'The whole story: turned, and ready on Friday.'
    const f = filed(thread([
      ask(M1, day(2), 'Is the compost ready?', { text: 'Not yet, two more weeks.', at: day(2, 5) }),
      ask(M3, day(4), 'So where does it stand?', { text: words, at: day(4, 5) }),
    ], { reply: words, replyAt: day(4, 5) } as Partial<OrgThread>))
    const out = keepOneIn(f, [{ thread: T }], AT, NOW, WORD)
    expect(out.skipped).toEqual([])
    expect(unseen(out.file.threads[0]!)).toHaveLength(1)
    expect(unread(out.file.threads[0]!)).toEqual([words])
  })

  it('never touches a thread that waits on his decision, a closed one, or one with one reply left', () => {
    const waits = filed(three({ state: 'needs', ask: 'Spread it now or in spring?', reply: 'Spread it now?', replyAt: day(6), needsAt: day(6), options: [{ id: 'o1', label: 'Now' }, { id: 'o2', label: 'Spring' }] } as unknown as Partial<OrgThread>))
    const closed = filed(three({ closed: { how: 'acked', at: AT, by: 'human' } } as Partial<OrgThread>))
    const once = keepOneIn(filed(three()), [{ thread: T }], AT, NOW, WORD).file
    // The task's own question, put on the card by its report: a decision that waits there too.
    const taskAsks = filed(three({ reportAsk: { id: 'ask-mulch1', at: day(9), ask: 'Spread it now or in spring?', options: ['Now', 'Spring'] } } as unknown as Partial<OrgThread>))
    for (const [f, why] of [[waits, 'decides'], [taskAsks, 'decides'], [closed, 'closed'], [once, 'one']] as const) {
      const out = keepOneIn(f, [{ thread: T }], AT, NOW, WORD)
      expect(out.skipped, why).toEqual([{ thread: T, why }])
      expect(out.file, why).toBe(f)
    }
    expect(keepOneIn(once, [{ thread: 'th-0000000e00ff' }], AT, NOW, WORD).skipped).toEqual([{ thread: 'th-0000000e00ff', why: 'no_thread' }])
  })

  it('never reads a result said after his message; an "on it" line since goes with the rest', () => {
    const early = { at: day(3, 30), text: WORD.text }
    // Asked on day 3, the third answer came on day 4: keeping an older box would read it unseen.
    const f = filed(three())
    expect(keepOneIn(f, [{ thread: T, keep: M1 }], AT, NOW, early)).toMatchObject({ kept: [], skipped: [{ thread: T, why: 'newer' }] })
    expect(keepOneIn(f, [{ thread: T }], AT, NOW, early).kept).toMatchObject([{ kept: M3 }])
    const on = filed(three({ reply: 'On it: weighing the heap now.', replyAt: day(6) } as Partial<OrgThread>))
    for (const m of on.threads[0]!.messages as Array<Msg & { replies?: ThreadReply[] }>) for (const r of m.replies ?? []) if (r.from === 'summary') r.kind = 'working'
    const out = keepOneIn(on, [{ thread: T }], AT, NOW, { at: day(5), text: WORD.text })
    expect(out.kept).toMatchObject([{ kept: M3 }])
    expect(unread(out.file.threads[0]!)).toEqual(['The whole story: turned, and ready on Friday.'])
  })

  it('reads a result said after his message only when the later reply kept covers it, and again on a thread it cleared before', () => {
    const early = { at: day(3, 1), text: WORD.text }
    const once = keepOneIn(filed(three()), [{ thread: T, covers: day(4, 5) }], AT, NOW, early)
    expect(once.kept).toMatchObject([{ kept: M3 }])
    // The node writes one more whole reply on the thread already cleared.
    const again = { ...once.file, threads: once.file.threads.map((t) => ({ ...t, messages: [...t.messages, ask('tm-0000000e0014', day(7), 'And now?', { text: 'All of it again, with the bean bed.', at: day(7, 5) })] })) }
    const f = withRequests(once.file, again as ThreadsFile, { node: NODE, marks: { req: 50, thread: 50 }, at: AT }).file
    expect(keepOneIn(f, [{ thread: T }], AT, NOW, early).skipped).toEqual([{ thread: T, why: 'newer' }])
    // Named by the reply he had in mind: when another came since, it covers nothing.
    expect(keepOneIn(f, [{ thread: T, covers: day(4, 5) }], AT, NOW, early).skipped).toEqual([{ thread: T, why: 'newer' }])
    const out = keepOneIn(f, [{ thread: T, covers: day(7, 5) }], AT, NOW, early)
    expect(out.kept).toMatchObject([{ kept: 'tm-0000000e0014' }])
    expect(unread(out.file.threads[0]!)).toEqual(['All of it again, with the bean bed.'])
    // One that came after what its writer had read is not held, though it is older than the reply kept.
    expect(keepOneIn(f, [{ thread: T, covers: day(7, 5), up_to: day(3, 5) }], AT, NOW, early).skipped).toEqual([{ thread: T, why: 'newer' }])
    // Never the other way round: an older reply kept covers nothing later.
    expect(keepOneIn(f, [{ thread: T, keep: M3, covers: day(4, 5) }], AT, NOW, early).skipped).toEqual([{ thread: T, why: 'newer' }])
  })

  it('takes the kept reply\'s own copy, which carries an earlier note, for the same reply', () => {
    const words = 'The whole story: the heap was turned on Monday and it is ready to spread on Friday.'
    const f = filed(thread([
      ask(M1, day(2), 'Is the compost ready?', { text: 'Not yet, two more weeks.', at: day(2, 5) }),
      ask(M3, day(4), 'So where does it stand?', { text: `${words}\n\nEarlier: two more weeks.`, at: day(6) }),
    ], { reply: words, replyAt: day(6) } as Partial<OrgThread>))
    const out = keepOneIn(f, [{ thread: T }], AT, NOW, { at: day(5), text: WORD.text })
    expect(out.skipped).toEqual([])
    expect(unseen(out.file.threads[0]!)).toHaveLength(1)
    expect(unread(out.file.threads[0]!)).toHaveLength(1)
  })

  it('leaves a thread with a reply he snoozed', () => {
    const f = filed(three())
    ;(f.threads[0]!.messages[0] as Msg & { replies: ThreadReply[] }).replies[0]!.snoozed = { until: '2026-12-20T09:00:00.000Z', at: AT, by: 'human' } as never
    expect(keepOneIn(f, [{ thread: T }], AT, NOW, WORD).skipped).toEqual([{ thread: T, why: 'snoozed' }])
  })

  it('is taken back whole by the batch Undo', () => {
    const f = filed(three({ reply: 'In short: it is ready and spread.', replyAt: day(6) } as Partial<OrgThread>))
    const out = keepOneIn(f, [{ thread: T }], AT, NOW, WORD)
    const back = undoOlderIn(out.file, out.read, AT, `task:${NODE}`)
    expect(back.cards).toBe(1)
    expect(back.file.threads).toEqual(f.threads)
  })

  it('his own press says it is his', () => {
    const out = keepOneIn(filed(three()), [{ thread: T }], AT, NOW)
    expect(replies(out.file.threads[0]!).filter((r) => r.acted).map((r) => r.acted)).toEqual([{ at: AT, how: 'ack' }, { at: AT, how: 'ack' }])
  })
})

it('parseKeepOne takes only named threads', () => {
  expect(parseKeepOne([{ thread: T }, { thread: T, keep: 'description' }])).toHaveLength(2)
  for (const bad of [undefined, [], [T], [{ thread: 'x' }], [{ thread: T, keep: 'all' }], [{ thread: T, covers: true }]]) expect(parseKeepOne(bad)).toBeNull()
})
