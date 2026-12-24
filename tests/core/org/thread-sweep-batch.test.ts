/**
 * One "Acknowledge all before <day>" as the server files it and takes it back
 * (src/core/org/thread-sweep-batch.ts, experiment threads_sweep): the change to a node's threads file
 * is decided again from the file as it is under the lock, it only marks words read, its Undo puts
 * back only what still stands as the batch left it, and a batch is kept 15 minutes, taken back once.
 * Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../../src/core/org/reply-card-switch'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model'
import { requestsOf, type ThreadReply } from '../../../src/core/org/thread-requests'
import { FIRST_MARKS, pressActsOn, withRequests } from '../../../src/core/org/thread-requests-write'
import { sweepUnseen } from '../../../src/core/org/thread-sweep'
import { completeClosedThread } from '../../../src/core/org/thread-complete-close'
import { settledThread } from '../../../src/core/org/thread-settle'
import { SWEEP_BATCHES_MAX, SWEEP_BATCH_MS, numbersDueIn, readOlderIn, undoOlderIn } from '../../../src/core/org/thread-sweep-batch'
import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../../src/constants'
import { GITIGNORE_CONTENT } from '../../../src/integrations/git-sync'
import { classifyHomePath, homePathClass } from '../../../src/core/home-manifest/index'
import { log } from '../../../src/logging/index'
import { withFileLock } from '../../../src/utils/file-lock'
import { findSweepBatch, forgetSweepBatches, keepSweepBatch, leaveSweepBatch, oneSweepUndo, sweepBatchesFile } from '../../../src/core/org/thread-sweep-batch-store'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const SINCE = '2026-12-14T08:00:00.000Z'
const AT = '2026-12-14T12:00:00.000Z'
const OLD_Q = '2026-12-10T09:00:00.000Z'
const OLD_A = '2026-12-10T09:05:00.000Z'
const NEW_Q = '2026-12-14T09:00:00.000Z'
const NEW_A = '2026-12-14T09:05:00.000Z'
const NODE = 'task-allotment'

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); return forgetSweepBatches() })
beforeEach(() => forgetSweepBatches())

type Msg = OrgThread['messages'][number]
const ask = (id: string, at: string, text: string, answer?: { text: string; at: string }, more: Partial<Msg> = {}): Msg =>
  ({ id, at, text, via: 'chat', readsNothing: true, ...(answer ? { answer: { ...answer, part: true } } : {}), ...more }) as Msg
const thread = (id: string, state: string, messages: Msg[], more: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title: 'The compost heap', titled: true, state, createdAt: OLD_Q, updatedAt: OLD_A, by: 'task:lead', messages, ...more }) as OrgThread
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const all = (f: ThreadsFile): Map<string, boolean> => new Map(f.threads.map((t) => [t.id, true]))
const byId = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const marks = (t: OrgThread) => t.messages.map((m) => m.readAt)

const OLD = 'th-0000000d0001'
const TWO = 'th-0000000d0002'
const NEWER = 'th-0000000d0003'
const older = () => thread(OLD, 'answered', [ask('tm-0000000d0011', OLD_Q, 'Is the compost ready to spread?', { text: 'Not yet: two more weeks.', at: OLD_A })])
const withUpdate = () => thread(TWO, 'answered', [ask('tm-0000000d0021', OLD_Q, 'Did the bean seeds arrive?', { text: 'Yes, three packets.', at: OLD_A })],
  { reply: 'The seed order is in but for the chard.', replyAt: '2026-12-11T09:00:00.000Z' })
const newer = () => thread(NEWER, 'answered', [
  ask('tm-0000000d0031', OLD_Q, 'Is the water butt full?', { text: 'Half full.', at: OLD_A }),
  ask('tm-0000000d0032', NEW_Q, 'Does the tap drip?', { text: 'It does.', at: NEW_A }),
])

describe('readOlderIn', () => {
  it('marks the older words read and nothing else: no close, no state, no time of the thread', () => {
    const f = file(older(), withUpdate(), newer())
    const out = readOlderIn(f, all(f), SINCE, AT, NOW)
    expect(out.read.map((r) => r.thread)).toEqual([OLD, TWO])
    // One answer; one answer and the node's update, each with its own read mark.
    expect(out.answers).toBe(3)
    expect(marks(byId(out.file, OLD))).toEqual([AT])
    expect(marks(byId(out.file, TWO))).toEqual([AT])
    expect(byId(out.file, TWO).entriesRead).toEqual({ description: '2026-12-11T09:00:00.000Z' })
    for (const id of [OLD, TWO]) {
      const { messages: _m, entriesRead: _e, ...was } = byId(f, id)
      const { messages: _n, entriesRead: _r, ...now } = byId(out.file, id)
      expect(now, id).toEqual(was)
      expect(sweepUnseen(byId(out.file, id), NOW)).toEqual([])
    }
    // A card with unseen words from the moment on is the same object: not written at all.
    expect(byId(out.file, NEWER)).toBe(byId(f, NEWER))
  })

  it('decides again from the file as it is: a card that got newer words since it was found is left alone', () => {
    const found = file(older())
    const wanted = all(found)
    // Between the read that found it and the write, the node answered a new question on it.
    const grown = { ...older(), messages: [...older().messages, ask('tm-0000000d0012', NEW_Q, 'And the leaf mould?', { text: 'Ready now.', at: NEW_A })] }
    const now = file(grown)
    const out = readOlderIn(now, wanted, SINCE, AT, NOW)
    expect(out.read).toEqual([])
    expect(out.file).toBe(now)
  })

  it('leaves a thread that closed, moved or merged away since, one not named, and one with nothing unseen', () => {
    const closed = { ...older(), closed: { how: 'acked', at: AT, by: 'human' } } as OrgThread
    const f = file(closed, withUpdate())
    expect(readOlderIn(f, new Map([[OLD, true]]), SINCE, AT, NOW).file).toBe(f)
    const read = readOlderIn(file(older()), new Map([[OLD, true]]), SINCE, AT, NOW).file
    expect(readOlderIn(read, new Map([[OLD, true]]), SINCE, AT, NOW)).toMatchObject({ read: [], answers: 0 })
  })
})

describe('undoOlderIn', () => {
  it('puts every mark of the batch back, and a second undo changes nothing', () => {
    const f = file(older(), withUpdate(), newer())
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    const back = undoOlderIn(made.file, made.read)
    expect(back).toMatchObject({ cards: 2, answers: 3 })
    expect(back.file.threads).toEqual(f.threads)
    const again = undoOlderIn(back.file, made.read)
    expect(again).toMatchObject({ cards: 0, answers: 0 })
    expect(again.file).toBe(back.file)
  })

  it('leaves a mark that was written again since as he left it, and words the node filed since', () => {
    const f = file(older(), withUpdate())
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    // Since the batch: he read the compost answer again by himself (another time), and the node
    // answered a new question on the seed order.
    const later = '2026-12-14T12:05:00.000Z'
    const since = {
      ...made.file,
      threads: made.file.threads.map((t) => (t.id === OLD
        ? { ...t, messages: t.messages.map((m) => ({ ...m, readAt: later })) }
        : { ...t, messages: [...t.messages, ask('tm-0000000d0022', NEW_Q, 'And the chard?', { text: 'In spring.', at: NEW_A })] })),
    }
    const back = undoOlderIn(since, made.read)
    expect(back).toMatchObject({ cards: 1, answers: 2 })
    expect(marks(byId(back.file, OLD))).toEqual([later])
    expect(marks(byId(back.file, TWO))).toEqual([undefined, undefined])
    expect(byId(back.file, TWO).entriesRead).toBeUndefined()
    expect(byId(back.file, TWO).messages).toHaveLength(2)
  })

  it('skips a thread that closed, moved or merged away since, leaves it as it is, and says how many (gone)', () => {
    const f = file(older(), withUpdate())
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    const later = '2026-12-14T12:03:00.000Z'
    const aways: Array<Partial<OrgThread>> = [
      { closed: { how: 'acked', at: later, by: 'human' } } as Partial<OrgThread>,
      { closed: { how: 'dropped', at: later, by: 'agent' }, movedTo: { task: 'task-orchard', title: 'Orchard', at: later, by: 'agent' } } as Partial<OrgThread>,
      { closed: { how: 'dropped', at: later, by: 'agent' }, mergedInto: { id: TWO, title: 'The seed order', at: later } } as unknown as Partial<OrgThread>,
    ]
    for (const away of aways) {
      const since = { ...made.file, threads: made.file.threads.map((t) => (t.id === OLD ? { ...t, ...away } as OrgThread : t)) }
      const back = undoOlderIn(since, made.read)
      expect(back, JSON.stringify(away)).toMatchObject({ cards: 1, answers: 2, gone: 1 })
      // The closed card keeps its close and its read mark; the other one is unread again.
      expect(byId(back.file, OLD)).toBe(byId(since, OLD))
      expect(marks(byId(back.file, TWO))).toEqual([undefined])
    }
    // No longer in the file at all (a closed thread past its week): gone too.
    const dropped = { ...made.file, threads: made.file.threads.filter((t) => t.id !== OLD) }
    expect(undoOlderIn(dropped, made.read)).toMatchObject({ cards: 1, answers: 2, gone: 1 })
    // Every card of the batch gone: nothing is written, and the answer still counts them.
    const allGone = { ...made.file, threads: made.file.threads.map((t) => ({ ...t, ...aways[0] }) as OrgThread) }
    const none = undoOlderIn(allGone, made.read)
    expect(none).toMatchObject({ cards: 0, answers: 0, gone: 2 })
    expect(none.file).toBe(allGone)
  })

  it('opens again a thread Walnut closed as settled since, and takes its marks back with the rest (reopened)', () => {
    const f = file(older(), withUpdate())
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    const closedAt = '2026-12-14T12:04:00.000Z'
    // The node's next turn end: every answer on the compost card is seen now, so Walnut closes it as
    // settled (thread-settle.ts settledThread), in each way that close dates what he saw: at the
    // close's own time (every read mark of the batch written over), and at the batch's (left as they are).
    for (const seenAt of [closedAt, AT]) {
      const since = { ...made.file, threads: made.file.threads.map((t) => (t.id === OLD ? settledThread(t, seenAt, closedAt) : t)) }
      expect(byId(since, OLD)).toMatchObject({ closed: { by: 'agent', settled: 'chat' }, known: { by: 'agent', at: closedAt } })
      expect(marks(byId(since, OLD))).toEqual([seenAt])
      const back = undoOlderIn(since, made.read, '2026-12-14T12:06:00.000Z', 'human')
      expect(back, seenAt).toMatchObject({ cards: 2, answers: 3, gone: 0, reopened: 1 })
      // Both cards are as they were before the batch: open, unread, the close and its seen mark gone, their time and writer as they stood.
      expect(back.file.threads, seenAt).toEqual(f.threads)
      expect(sweepUnseen(byId(back.file, OLD), NOW).map((u) => u.id)).toEqual(['tm-0000000d0011'])
      // Taken back once: a second undo finds an open card with nothing of the batch on it.
      expect(undoOlderIn(back.file, made.read)).toMatchObject({ cards: 0, answers: 0, gone: 0, reopened: 0 })
    }
  })

  it('opens again a thread Walnut closed for its completed task or its day since, the seen mark it had before kept', () => {
    const known = { through: 'tm-0000000d0010', by: 'task:lead', at: '2026-12-09T09:00:00.000Z' } as OrgThread['known']
    const f = file({ ...older(), known }, withUpdate())
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    const closedAt = '2026-12-14T12:04:00.000Z'
    const closes: Array<(t: OrgThread) => OrgThread> = [
      (t) => completeClosedThread(t, '2026-12-13T09:00:00.000Z', closedAt),
      (t) => settledThread(t, closedAt, closedAt, 'day'),
    ]
    for (const close of closes) {
      const since = { ...made.file, threads: made.file.threads.map((t) => (t.id === OLD ? close(t) : t)) }
      const back = undoOlderIn(since, made.read, '2026-12-14T12:06:00.000Z', 'human')
      expect(back).toMatchObject({ cards: 2, gone: 0, reopened: 1 })
      const { completeClosed: _c, ...open } = byId(back.file, OLD)
      expect(open).toEqual(byId(f, OLD))
    }
  })

  it('a thread written on since Walnut closed it comes back at the Undo\'s time, by its caller', () => {
    const f = file(older())
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    const closedAt = '2026-12-14T12:04:00.000Z'
    const later = '2026-12-14T12:05:00.000Z'
    const since = { ...made.file, threads: made.file.threads.map((t) => ({ ...settledThread(t, closedAt, closedAt), latest: 'Turning the heap.', updatedAt: later }) as OrgThread) }
    const undoAt = '2026-12-14T12:06:00.000Z'
    const back = undoOlderIn(since, made.read, undoAt, 'task:task-allotment')
    expect(back).toMatchObject({ cards: 1, answers: 1, gone: 0, reopened: 1 })
    expect(byId(back.file, OLD)).toMatchObject({ updatedAt: undoAt, by: 'task:task-allotment', latest: 'Turning the heap.' })
    expect(byId(back.file, OLD).closed).toBeUndefined()
    expect(marks(byId(back.file, OLD))).toEqual([undefined])
  })

  it('never opens a thread he closed himself, one a node closed, or one Walnut closed for another reason: each stays closed and read (gone)', () => {
    const f = file(older(), withUpdate())
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    const later = '2026-12-14T12:03:00.000Z'
    const closes: Array<OrgThread['closed']> = [
      { how: 'acked', at: later, by: 'human' },
      { how: 'dropped', at: later, by: 'human' },
      { how: 'acked', at: later, by: 'task:task-allotment' },
      { how: 'dropped', at: later, by: 'task:task-allotment' },
      { how: 'acked', at: later, by: 'task:task-allotment', why: 'The heap was spread.' },
      // Walnut's own close that is not its settled one: plain, and the one written for his reaction elsewhere.
      { how: 'acked', at: later, by: 'agent' },
      { how: 'acked', at: later, by: 'agent', reacted: true },
    ] as Array<OrgThread['closed']>
    for (const closed of closes) {
      const since = { ...made.file, threads: made.file.threads.map((t) => (t.id === OLD ? { ...t, closed } as OrgThread : t)) }
      const back = undoOlderIn(since, made.read, '2026-12-14T12:06:00.000Z', 'human')
      expect(back, JSON.stringify(closed)).toMatchObject({ cards: 1, answers: 2, gone: 1, reopened: 0 })
      expect(byId(back.file, OLD), JSON.stringify(closed)).toBe(byId(since, OLD))
    }
  })

  it('keeps the thread\'s own records of his presses as they were', () => {
    const press = { at: AT, boxes: ['tm-0000000d0099'], fields: { state: { was: 'working', now: 'answered' } } }
    const f = file({ ...older(), ackUndo: [press] } as OrgThread)
    const made = readOlderIn(f, all(f), SINCE, AT, NOW)
    expect(byId(made.file, OLD).ackUndo).toEqual([press])
    const back = undoOlderIn(made.file, made.read)
    expect(byId(back.file, OLD).ackUndo).toEqual([press])
    expect(byId(back.file, OLD).state).toBe('answered')
    expect(marks(byId(back.file, OLD))).toEqual([undefined])
  })
})

describe('with threads_requests in force', () => {
  /** `f` as its node's first write under the switch leaves it: every thread numbered, its answers its replies. */
  const numbered = (f: ThreadsFile): ThreadsFile => withRequests({ ...f, threads: [] }, f, { node: NODE, marks: FIRST_MARKS, at: OLD_A }).file
  const statuses = (t: OrgThread): string[] => requestsOf(t).map((r) => r.status)
  const repliesOf = (t: OrgThread): ThreadReply[] => t.messages.flatMap((m) => (m as { replies?: ThreadReply[] }).replies ?? [])

  it('marks the replies the batch read as his Acknowledge marks them, so the request reads done; undo takes exactly that back', () => {
    const f = numbered(file(older(), withUpdate(), newer()))
    expect(numbersDueIn(f, all(f), SINCE, NOW)).toBe(false)
    expect(statuses(byId(f, OLD))).toEqual(['fyi'])
    const made = readOlderIn(f, all(f), SINCE, AT, NOW, { requests: true })
    expect(made.read.map((r) => r.thread)).toEqual([OLD, TWO])
    expect(made.answers).toBe(3)
    expect(repliesOf(byId(made.file, OLD)).map((r) => r.acted)).toEqual([{ at: AT, how: 'ack' }])
    expect(statuses(byId(made.file, OLD))).toEqual(['done'])
    expect(repliesOf(byId(made.file, TWO)).every((r) => r.acted?.how === 'ack')).toBe(true)
    // Still only marks: no close, no state, and the card with newer words is not written at all.
    for (const id of [OLD, TWO]) expect({ state: byId(made.file, id).state, closed: byId(made.file, id).closed }).toEqual({ state: 'answered', closed: undefined })
    expect(byId(made.file, NEWER)).toBe(byId(f, NEWER))
    // Without the layer the same batch leaves the replies as they were: the request still reads unseen.
    const plain = readOlderIn(f, all(f), SINCE, AT, NOW)
    expect(statuses(byId(plain.file, OLD))).toEqual(['fyi'])
    expect(marks(byId(plain.file, OLD))).toEqual([AT])

    const back = undoOlderIn(made.file, made.read)
    expect(back).toMatchObject({ cards: 2, answers: 3, gone: 0 })
    expect(back.file.threads).toEqual(f.threads)
    expect(statuses(byId(back.file, OLD))).toEqual(['fyi'])
  })

  it('undo keeps a reply the node filed under the same request since, and a mark he made again himself', () => {
    const f = numbered(file(older()))
    const made = readOlderIn(f, all(f), SINCE, AT, NOW, { requests: true })
    const later = '2026-12-14T12:05:00.000Z'
    const first = repliesOf(byId(f, OLD))[0]!.name
    const more: ThreadReply = { name: `${first}-later`, at: later, filedAt: later, kind: 'update', text: 'The heap is turned.', from: 'answer' }
    const since = { ...made.file, threads: made.file.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, replies: [...(m as { replies?: ThreadReply[] }).replies ?? [], more] })) }) as OrgThread) }
    const back = undoOlderIn(since, made.read)
    expect(back).toMatchObject({ cards: 1, answers: 1, gone: 0 })
    expect(repliesOf(byId(back.file, OLD)).map((r) => [r.name, r.acted])).toEqual([[first, undefined], [`${first}-later`, undefined]])
  })

  it('is the store\'s own rule for a press: the same marks its write makes for the answers an Acknowledge names', () => {
    const f = numbered(file(older()))
    const t = byId(f, OLD)
    const seen = [{ id: 'tm-0000000d0011', at: OLD_A }]
    const read = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: AT })) } as OrgThread
    const viaStore = withRequests(f, { ...f, threads: [read] }, { node: NODE, marks: { req: 50, thread: 50 }, at: AT, acts: { thread: OLD, seen } }).file.threads[0]
    expect(pressActsOn(t, read, seen, AT, false, () => new Set())).toEqual(viaStore)
    expect(repliesOf(viaStore!).map((r) => r.acted)).toEqual([{ at: AT, how: 'ack' }])
    // A press that moved no read mark marks no reply.
    expect(pressActsOn(t, t, seen, AT, false, () => new Set())).toBe(t)
  })

  it('a thread no write numbered yet is due its numbers before the batch reads it', () => {
    const f = file(older(), newer())
    expect(numbersDueIn(f, all(f), SINCE, NOW)).toBe(true)
    // Only a thread the batch would read: one with newer words, or one not named, waits for nothing.
    expect(numbersDueIn(f, new Map([[NEWER, true]]), SINCE, NOW)).toBe(false)
    expect(numbersDueIn(f, new Map(), SINCE, NOW)).toBe(false)
    expect(numbersDueIn(numbered(f), all(f), SINCE, NOW)).toBe(false)
  })
})

describe('a session\'s batch', () => {
  const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking the compost.'
  const HELD_Q = 'tm-0000000d0041'
  const REAL_Q = 'tm-0000000d0042'
  const beds = () => thread('th-0000000d0004', 'working', [
    ask(HELD_Q, OLD_Q, 'Where do the tomatoes go?', { text: LONG, at: OLD_A }),
    ask(REAL_Q, '2026-12-10T09:10:00.000Z', 'And the compost?', { text: 'Two bags are set aside at the farm shop.', at: '2026-12-10T09:15:00.000Z' }),
  ].map((m) => (m.id === HELD_Q ? { ...m, answer: { ...m.answer!, interim: true } } as Msg : m)))

  it('reads no holding words with real words, which are his own to read; his own batch reads them', () => {
    setHoldingAckRead(() => '2026-12-01T00:00:00.000Z')
    try {
      const f = file(beds())
      const his = readOlderIn(f, all(f), SINCE, AT, NOW, { by: 'human' })
      // Both read (the holding words by their own time, as their box's Acknowledge marks them).
      expect(marks(his.file.threads[0]!).every(Boolean)).toBe(true)
      expect(his.read[0]!.acks.map((a) => a.id).sort()).toEqual([HELD_Q, REAL_Q])
      for (const by of ['agent', 'task:task-allotment'] as const) {
        const made = readOlderIn(f, all(f), SINCE, AT, NOW, { by })
        expect(marks(made.file.threads[0]!), by).toEqual([undefined, AT])
        expect(made.read[0]!.acks.map((a) => a.id), by).toEqual([REAL_Q])
        expect(made.answers, by).toBe(1)
      }
    } finally { setHoldingAckRead(() => undefined) }
  })
})

describe('the batches kept for their Undo', () => {
  /** A whole Undo as the route runs it with every node written: found, then nothing left of it. */
  const take = async (id: string, now: number) => {
    const found = await findSweepBatch(id, now)
    if ('batch' in found) await leaveSweepBatch(id, [])
    return found
  }
  const row = (task: string) => ({ task, thread: 'th-0000000d0009', acks: [], record: { at: AT, boxes: [], fields: {} }, stood: { updatedAt: AT } })
  it('a batch found for its Undo stays kept until its last node is written: what is left is what a server started since reads', async () => {
    await keepSweepBatch({ ...batch('sb-part', NOW), read: [row('task-a'), row('task-b'), row('task-c')] }, NOW)
    const kept = async () => (JSON.parse(await fs.readFile(sweepBatchesFile(), 'utf8')) as { batches: Array<{ id: string; read: Array<{ task: string }> }> }).batches.find((b) => b.id === 'sb-part')?.read.map((r) => r.task)
    // Found, nothing written yet: a process that dies here loses nothing.
    expect(await findSweepBatch('sb-part', NOW + 1000)).toMatchObject({ batch: { id: 'sb-part' } })
    expect(await kept()).toEqual(['task-a', 'task-b', 'task-c'])
    // One node written: the file holds the two still to write, and the next try (the file is all it has) reads them.
    await leaveSweepBatch('sb-part', [row('task-b'), row('task-c')])
    expect(await kept()).toEqual(['task-b', 'task-c'])
    const again = await findSweepBatch('sb-part', NOW + 2000)
    expect('batch' in again && again.batch.read.map((r) => r.task)).toEqual(['task-b', 'task-c'])
    await leaveSweepBatch('sb-part', [])
    expect(await findSweepBatch('sb-part', NOW + 3000)).toEqual({ gone: 'unknown' })
    await expect(fs.stat(sweepBatchesFile())).rejects.toMatchObject({ code: 'ENOENT' })
    // What is left of a batch no longer kept keeps nothing.
    await leaveSweepBatch('sb-part', [row('task-c')])
    expect(await findSweepBatch('sb-part', NOW + 3000)).toEqual({ gone: 'unknown' })
  })
  it('two presses of one Undo run one after the other: the second finds the batch taken back', async () => {
    await keepSweepBatch(batch('sb-twice', NOW), NOW)
    const order: string[] = []
    const press = (name: string) => oneSweepUndo('sb-twice', async () => {
      order.push(`${name} in`)
      const found = await findSweepBatch('sb-twice', NOW)
      await new Promise((r) => setTimeout(r, 20))
      if ('batch' in found) await leaveSweepBatch('sb-twice', [])
      order.push(`${name} out`)
      return found
    })
    const [first, second] = await Promise.all([press('first'), press('second')])
    expect(order).toEqual(['first in', 'first out', 'second in', 'second out'])
    expect(first).toMatchObject({ batch: { id: 'sb-twice' } })
    expect(second).toEqual({ gone: 'unknown' })
  })
  const batch = (id: string, at: number) => ({ id, at, by: 'human', read: [] })
  const onDisk = async (): Promise<string[]> => {
    const text = await fs.readFile(sweepBatchesFile(), 'utf8').catch(() => null)
    return text === null ? [] : (JSON.parse(text) as { batches: Array<{ id: string }> }).batches.map((b) => b.id)
  }
  it('a batch is taken back once, and the file goes with the last batch', async () => {
    await keepSweepBatch(batch('sb-1', NOW), NOW)
    expect(await onDisk()).toEqual(['sb-1'])
    expect(await take('sb-1', NOW + 1000)).toMatchObject({ batch: { id: 'sb-1' } })
    expect(await take('sb-1', NOW + 2000)).toEqual({ gone: 'unknown' })
    expect(await take('sb-none', NOW)).toEqual({ gone: 'unknown' })
    await expect(fs.stat(sweepBatchesFile())).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('is in reach for 15 minutes; after, it says expired and is cleaned from the file', async () => {
    expect(SWEEP_BATCH_MS).toBe(15 * 60_000)
    await keepSweepBatch(batch('sb-2', NOW), NOW)
    await keepSweepBatch(batch('sb-3', NOW), NOW)
    await keepSweepBatch(batch('sb-4', NOW), NOW)
    expect(await take('sb-2', NOW + SWEEP_BATCH_MS)).toMatchObject({ batch: { id: 'sb-2' } })
    expect(await take('sb-3', NOW + SWEEP_BATCH_MS + 1)).toEqual({ gone: 'expired' })
    // The expired ones left with that call: sb-4 was never asked for and is gone too.
    expect(await onDisk()).toEqual([])
    expect(await take('sb-3', NOW + SWEEP_BATCH_MS + 2)).toEqual({ gone: 'unknown' })
  })
  it('keeps at most SWEEP_BATCHES_MAX, the oldest going first', async () => {
    for (let i = 0; i <= SWEEP_BATCHES_MAX; i++) await keepSweepBatch(batch(`sb-m${i}`, NOW), NOW)
    expect(await take('sb-m0', NOW)).toEqual({ gone: 'unknown' })
    expect(await take(`sb-m${SWEEP_BATCHES_MAX}`, NOW)).toMatchObject({ batch: { id: `sb-m${SWEEP_BATCHES_MAX}` } })
  })
  it('the file is this machine\'s own state: under local/, which git-sync never commits and the home manifest classes machine', () => {
    const rel = path.relative(WALNUT_HOME, sweepBatchesFile()).split(path.sep).join('/')
    expect(rel).toBe('local/sweep-batches.json')
    expect(GITIGNORE_CONTENT.split('\n')).toContain('/local/')
    expect(classifyHomePath(rel)).toMatchObject({ id: 'local.sweep-batches', path: rel })
    expect(homePathClass(rel)).toBe('machine')
    expect(homePathClass('org/sweep-batches.json')).not.toBe('machine')
  })
  it('no file reads as no batch; text that is not JSON reads as none, is said once and is replaced by the next batch', async () => {
    expect(await take('sb-x', NOW)).toEqual({ gone: 'unknown' })
    const warn = vi.spyOn(log.task, 'warn')
    try {
      await fs.writeFile(sweepBatchesFile(), '{ not json')
      expect(await take('sb-new', NOW)).toEqual({ gone: 'unknown' })
      expect(await take('sb-new', NOW)).toEqual({ gone: 'unknown' })
      expect(await fs.readFile(sweepBatchesFile(), 'utf8')).toBe('{ not json')
      await keepSweepBatch(batch('sb-5', NOW), NOW)
      expect(await onDisk()).toEqual(['sb-5'])
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('not JSON'))).toHaveLength(1)
    } finally { warn.mockRestore() }
  })
  it.each([
    ['a newer release\'s file', JSON.stringify({ v: 99, batches: [{ id: 'sb-new', at: NOW, by: 'human', read: [], later: true }] })],
    ['JSON of another shape', JSON.stringify([1, 2])],
  ])('%s is never written over: this run\'s batches are kept in memory, their Undo works, and the file is byte for byte as it was', async (_name, text) => {
    await fs.writeFile(sweepBatchesFile(), text)
    const same = async () => expect(await fs.readFile(sweepBatchesFile(), 'utf8')).toBe(text)
    try {
      // Its own batch is not this release's to read.
      expect(await findSweepBatch('sb-new', NOW)).toEqual({ gone: 'unknown' })
      await keepSweepBatch({ ...batch('sb-mine', NOW), read: [row('task-a'), row('task-b')] }, NOW)
      await same()
      expect(await findSweepBatch('sb-mine', NOW + 1000)).toMatchObject({ batch: { id: 'sb-mine' } })
      await leaveSweepBatch('sb-mine', [row('task-b')])
      const left = await findSweepBatch('sb-mine', NOW + 2000)
      expect('batch' in left && left.batch.read.map((r) => r.task)).toEqual(['task-b'])
      await leaveSweepBatch('sb-mine', [])
      expect(await findSweepBatch('sb-mine', NOW + 3000)).toEqual({ gone: 'unknown' })
      await same()
    } finally { await fs.rm(sweepBatchesFile(), { force: true }) }
  })
  it.each([
    ['a row with no press record', { task: 'task-vines' }],
    ['a press record with no fields', { task: 'task-vines', thread: 'th-0000000d0009', acks: [], record: { at: AT, boxes: [] }, stood: { updatedAt: AT } }],
    ['a press record with no time', { task: 'task-vines', thread: 'th-0000000d0009', acks: [], record: { boxes: [], fields: {} }, stood: { updatedAt: AT } }],
  ])('a batch under our version with %s makes the file a newer release\'s: no Undo runs on it, and no write drops it', async (_name, bad) => {
    const good = row('task-vines')
    const text = JSON.stringify({ v: 1, batches: [{ ...batch('sb-bad', NOW), read: [bad] }, { ...batch('sb-good', NOW), read: [good] }] })
    await fs.writeFile(sweepBatchesFile(), text)
    try {
      expect(await findSweepBatch('sb-bad', NOW)).toEqual({ gone: 'unknown' })
      // The batch beside it is not read either: the file is not this release's to judge row by row.
      expect(await findSweepBatch('sb-good', NOW)).toEqual({ gone: 'unknown' })
      // A batch kept now, and its Undo, never write the file back without the one it could not read.
      await keepSweepBatch(batch('sb-own', NOW), NOW)
      expect(await take('sb-own', NOW + 1000)).toMatchObject({ batch: { id: 'sb-own' } })
      expect(await fs.readFile(sweepBatchesFile(), 'utf8')).toBe(text)
    } finally { await fs.rm(sweepBatchesFile(), { force: true }) }
  })
  it('a lock held on the file is no answer about a batch: the Undo throws, the batch is still there for the next try', async () => {
    await keepSweepBatch({ ...batch('sb-busy', NOW), read: [row('task-a')] }, NOW)
    let free!: () => void
    let got!: () => void
    const has = new Promise<void>((r) => { got = r })
    const held = withFileLock(sweepBatchesFile(), () => { got(); return new Promise<void>((done) => { free = done }) })
    try {
      // Once the holder has its lock, ask with a short wait.
      await has
      await expect(findSweepBatch('sb-busy', NOW + 1000, 60)).rejects.toThrow()
    } finally { free(); await held }
    expect(await take('sb-busy', NOW + 2000)).toMatchObject({ batch: { id: 'sb-busy' } })
  })
  it('an Undo reads and writes the file once however many nodes it has: the batch is whole until it is taken out', async () => {
    await keepSweepBatch({ ...batch('sb-whole', NOW), read: [row('task-a'), row('task-b'), row('task-c')] }, NOW)
    const before = await fs.readFile(sweepBatchesFile(), 'utf8')
    const found = await findSweepBatch('sb-whole', NOW + 1000)
    expect('batch' in found && found.batch.read.map((r) => r.task)).toEqual(['task-a', 'task-b', 'task-c'])
    // Nodes are written here by the route; the file is as it was until the last one is done.
    expect(await fs.readFile(sweepBatchesFile(), 'utf8')).toBe(before)
    await leaveSweepBatch('sb-whole', [])
    expect(await findSweepBatch('sb-whole', NOW + 2000)).toEqual({ gone: 'unknown' })
  })
  it('an expired batch that cannot be dropped from the file (a full disk) does not fail the Undo of a live one', async () => {
    await keepSweepBatch(batch('sb-old', NOW), NOW)
    const later = NOW + SWEEP_BATCH_MS - 1000
    await keepSweepBatch({ ...batch('sb-live', later), read: [row('task-a')] }, later)
    // Only the store's own file cannot be replaced: the file's lock renames too.
    const real = fs.rename.bind(fs)
    const rename = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === sweepBatchesFile()) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      return real(from, to)
    })
    try {
      // sb-old ran out: finding sb-live would write the file without it, and that write fails.
      expect(await findSweepBatch('sb-live', NOW + SWEEP_BATCH_MS + 1000)).toMatchObject({ batch: { id: 'sb-live' } })
      expect(rename.mock.calls.some(([, to]) => String(to) === sweepBatchesFile()), 'the write was tried').toBe(true)
      expect(await findSweepBatch('sb-old', NOW + SWEEP_BATCH_MS + 1000)).toEqual({ gone: 'expired' })
    } finally { rename.mockRestore() }
    expect(await take('sb-live', NOW + SWEEP_BATCH_MS + 2000)).toMatchObject({ batch: { id: 'sb-live' } })
  })
  it('a batch that read no card is taken out by its Undo like any other', async () => {
    await keepSweepBatch(batch('sb-empty', NOW), NOW)
    expect(await take('sb-empty', NOW + 1000)).toMatchObject({ batch: { id: 'sb-empty', read: [] } })
    expect(await take('sb-empty', NOW + 2000)).toEqual({ gone: 'unknown' })
  })
  it('a batch the disk would not take is still in reach of its Undo, once, until its 15 minutes run out', async () => {
    // The file's place is a folder: no read or write of it can succeed.
    await fs.rm(sweepBatchesFile(), { force: true })
    await fs.mkdir(sweepBatchesFile(), { recursive: true })
    try {
      await keepSweepBatch(batch('sb-6', NOW), NOW)
      await keepSweepBatch(batch('sb-7', NOW), NOW)
      // A read error is never an Undo's failure: no batch by that id, in words.
      expect(await findSweepBatch('sb-none', NOW)).toEqual({ gone: 'unknown' })
      expect(await take('sb-6', NOW + 1000)).toMatchObject({ batch: { id: 'sb-6' } })
      expect(await take('sb-7', NOW + SWEEP_BATCH_MS + 1)).toEqual({ gone: 'expired' })
    } finally { await fs.rm(sweepBatchesFile(), { recursive: true, force: true }) }
    expect(await take('sb-6', NOW + 2000)).toEqual({ gone: 'unknown' })
  })
})
