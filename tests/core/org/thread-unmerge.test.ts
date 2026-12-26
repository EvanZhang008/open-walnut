/**
 * A merge taken back (src/core/org/thread-unmerge.ts; Organize's Split back, 2026-12-23 QA): the
 * split gave a NEW thread with another id and no summary, and the merged thread's closed record
 * stayed in Closed, two cards of one title.
 *
 *   - merge then take back: the merged thread is back under its own id, equal to what it was in
 *     title, state, summary fields and messages (ids, order, read marks); the kept thread is what it
 *     was in its messages, `was`, summary and turn marks; no record of the merge is left and the id
 *     names the thread itself again;
 *   - a message of his, or a reply of the node, written on the kept thread after the merge stays on
 *     it, and a summary written to it since stays;
 *   - a merge made before the record kept anything gives back id, title, state and messages;
 *   - two merges into one thread are taken back independently, in either order;
 *   - message numbers: what comes home takes its own number back (the write layer);
 *   - the thread that came back is marked split out; the kept thread's fields go back in groups (a
 *     summary whole, the state only with it); a kept thread that moved away is refused;
 *   - a list the merge added to (tasks, turn marks) gives back only what the merge added; a merged
 *     thread that held only its first post comes back; another thread under its id is never written over;
 *   - Organize's rule 1 on the write (guards.ts guardWrite, the two threads reshaped on purpose):
 *     it goes through; it is refused when unseen words would be gone, when a read mark of the kept
 *     thread moved, and when the threads are not named as reshaped;
 *   - upgrade and downgrade: the record with the kept fields reads as a closed merged record by the
 *     reader of the build before this change, the field ignored, never rejected.
 *   - a merge's record stays its whole week, however many threads are closed beside it, and counts for none.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { mergeThreads, normalizeThreads, sweepClosed, threadIdNow, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { mergedAway, normalizeMergedRecord, validMerged, validMergeKept, withMergeNote } from '../../../src/core/org/thread-merged-record.js'
import { unmergeThread } from '../../../src/core/org/thread-unmerge.js'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js'
import { guardWrite, unseenWordsOf } from '../../../src/core/org/organize/guards.js'
import { sharedAnswers } from '../../../src/core/org/thread-view.js'
import { cardRefusal, pairRefusal } from '../../../src/core/org/thread-audit-merge.js'
import { asStored } from '../../../src/core/org/thread-merge-keeps.js'
import { releaseModule } from '../../helpers/release-threads-reader.js'

const NODE = 'node-garden-unmerge'
const BY = `task:${NODE}` as const
const T0 = Date.parse('2026-12-20T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const A = 'th-0000000a0001', A2 = 'th-0000000a0002', B = 'th-0000000b0001'
const A_1 = 'tm-0000000a0101', A_2 = 'tm-0000000a0102', A2_1 = 'tm-0000000a0201', B_1 = 'tm-0000000b0101', B_NEW = 'tm-0000000b0109'

/** His message with the node's answer a minute later; `read`: he read it then. */
const q = (id: string, min: number, asked: string, said: string, read = false) => ({
  id, at: at(min), text: asked, via: 'chat', readsNothing: true, answer: { text: said, at: at(min + 1), part: true }, ...(read ? { readAt: at(min + 2) } : {}),
})
const thread = (id: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}): OrgThread => ({
  id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(60), by: BY, messages, ...extra,
}) as unknown as OrgThread

const heaterAgain = () => thread(A, 'Greenhouse heater trips again', [
  // He read the first answer when he wrote again (the mark a later message of his leaves).
  { ...q(A_1, 10, 'Does the greenhouse heater still trip?', 'It tripped once more on Tuesday night.'), readAt: at(30) },
  q(A_2, 30, 'Is the new breaker in?', 'The bigger breaker went in on Thursday.'),
], {
  known: { through: A_1, at: at(30), by: 'human' },
  reply: 'The greenhouse heater tripped once more on Tuesday night; the bigger breaker went in on Thursday.', replyAt: at(31), reply_by: BY,
  latest: 'Bigger breaker in since Thursday', latest_at: at(31), tasks: ['task-breaker'],
  turnWrites: [{ sid: 'sid-again', at: at(31) }], reactedAt: at(30),
})
const heaterNight = () => thread(B, 'Greenhouse heater trips at night', [q(B_1, 20, 'Why does the heater trip?', 'The breaker is too small.', true)], {
  reply: 'The greenhouse heater trips at night because the breaker is too small.', replyAt: at(21), reply_by: BY,
  latest: 'Breaker too small', latest_at: at(21), turnWrites: [{ sid: 'sid-night', at: at(21) }],
  known: { through: B_1, at: at(20), by: 'human' }, reactedAt: at(20),
})
const heaterFan = () => thread(A2, 'Greenhouse heater fan rattles', [q(A2_1, 40, 'Does the heater fan still rattle?', 'The fan was oiled on Friday.')], {
  reply: 'The heater fan was oiled on Friday.', replyAt: at(41), reply_by: BY, latest: 'Fan oiled', latest_at: at(41), reactedAt: at(40),
})

// Each fixture carries the marks his own messages leave (reactedAt, known): a merge writes them out
// before it moves anything (threads-model.ts preserveReaction), and they are no change of the merge.
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
/** Through the store's own reader, as a write would leave it and the next read find it. */
const roundTrip = (f: ThreadsFile): ThreadsFile => normalizeThreads(JSON.parse(JSON.stringify(f)), NODE)
const merge = (f: ThreadsFile, from: string, into: string, min: number): ThreadsFile =>
  roundTrip(mergeThreads(f, from, into, 'human', at(min), { carry: true, undo: true }).file)
/** The same merge as a version that kept no way back stored it: its record holds the messages alone. */
const mergeOld = (f: ThreadsFile, from: string, into: string, min: number): ThreadsFile => {
  const merged = merge(f, from, into, min)
  return roundTrip({ ...merged, threads: merged.threads.map((t) => { const { mergeKept: _k, ...rest } = t; return rest }) })
}
const of = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
/** A thread without the two fields every write sets, and the mark of a thread someone took out. */
const still = (t: OrgThread) => { const { updatedAt: _u, by: _b, splitOut: _s, ...rest } = t; return rest }
const SUMMARY = ['reply', 'replyAt', 'reply_by', 'latest', 'latest_at', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'seenNote'] as const
const summaryOf = (t: OrgThread) => Object.fromEntries(SUMMARY.map((k) => [k, (t as unknown as Record<string, unknown>)[k]]))

describe('a merge taken back: the merged thread is a thread again under its own id', () => {
  it('merge then take back: both threads as they were, no record left, the id names the thread itself', () => {
    const before = roundTrip(file(heaterAgain(), heaterNight()))
    const merged = merge(before, A, B, 100)
    // The merge did carry the moving card's summary and take its id, so there is something to give back.
    expect(mergedAway(of(merged, A))).toBe(true)
    expect(threadIdNow(merged, A)).toBe(B)
    expect(of(merged, B).reply).not.toBe(of(before, B).reply)
    expect(of(merged, B).reply).toContain('bigger breaker went in on Thursday')

    const r = unmergeThread(merged, B, A, 'human', at(110))!
    const back = roundTrip(r.file)
    expect(r.thread.id).toBe(A)
    expect(r.messages).toEqual([A_1, A_2])
    // One thread per id, none of them a record of this merge.
    expect(back.threads.map((t) => t.id).sort()).toEqual([A, B].sort())
    expect(back.threads.some((t) => t.mergedInto || t.mergeKept)).toBe(false)
    // The merged thread: everything it held, its summary and latest line included.
    expect(still(of(back, A))).toEqual(still(of(before, A)))
    expect(summaryOf(of(back, A))).toEqual(summaryOf(of(before, A)))
    expect(of(back, A)).toMatchObject({ title: 'Greenhouse heater trips again', state: 'answered', latest: 'Bigger breaker in since Thursday' })
    expect(of(back, A).closed).toBeUndefined()
    expect(of(back, A).messages.map((m) => [m.id, m.readAt, m.mergedFrom, m.arrivedAt])).toEqual(of(before, A).messages.map((m) => [m.id, m.readAt, undefined, undefined]))
    // The kept thread: as it was before the merge.
    expect(still(of(back, B))).toEqual(still(of(before, B)))
    expect(of(back, B).was).toBeUndefined()
    // Every way in that takes the id lands on the thread itself.
    expect(threadIdNow(back, A)).toBe(A)
    expect(threadIdNow(back, B)).toBe(B)
    // Nothing left to take back.
    expect(unmergeThread(back, B, A, 'human', at(120))).toBeNull()
  })

  it('what was written on the kept thread since the merge stays on it: his message, the node\'s reply, a new summary', () => {
    const before = roundTrip(file(heaterAgain(), heaterNight()))
    const merged = merge(before, A, B, 100)
    const since = roundTrip({ ...merged, threads: merged.threads.map((t) => (t.id !== B ? t : {
      ...t, state: 'answered', updatedAt: at(106), reply: 'The heater held all week on the bigger breaker.', replyAt: at(106),
      messages: [...t.messages, q(B_NEW, 105, 'Did it hold this week?', 'It held all week.')],
    } as OrgThread)) })
    const back = roundTrip(unmergeThread(since, B, A, 'human', at(110))!.file)
    // His message and the node's answer under it, written after the merge: on the kept thread.
    expect(of(back, B).messages.map((m) => m.id)).toEqual([B_1, B_NEW])
    expect(of(back, B).messages.find((m) => m.id === B_NEW)!.answer?.text).toBe('It held all week.')
    // The summary the node wrote since is not taken back to the one before the merge.
    expect(of(back, B).reply).toBe('The heater held all week on the bigger breaker.')
    expect(of(back, B).replyAt).toBe(at(106))
    // The merged thread still comes back whole.
    expect(of(back, A).messages.map((m) => m.id)).toEqual([A_1, A_2])
    expect(summaryOf(of(back, A))).toEqual(summaryOf(of(before, A)))
    expect(threadIdNow(back, A)).toBe(A)
  })

  it('an answer and a read mark a moved message got on the kept thread go home with it', () => {
    const before = roundTrip(file(heaterAgain(), heaterNight()))
    const merged = merge(before, A, B, 100)
    const read = roundTrip({ ...merged, threads: merged.threads.map((t) => (t.id !== B ? t : { ...t, messages: t.messages.map((m) => (m.id === A_2 ? { ...m, readAt: at(104) } : m)) })) })
    const back = roundTrip(unmergeThread(read, B, A, 'human', at(110))!.file)
    expect(of(back, A).messages.find((m) => m.id === A_2)!.readAt).toBe(at(104))
  })

  it('a merge made before the record kept anything: the id, title, state and messages come back; the summary is left to the next write', () => {
    const before = roundTrip(file(heaterAgain(), heaterNight()))
    const merged = mergeOld(before, A, B, 100)
    expect(of(merged, A).mergeKept).toBeUndefined()
    const r = unmergeThread(merged, B, A, 'human', at(110))!
    const back = roundTrip(r.file)
    expect(back.threads.map((t) => t.id).sort()).toEqual([A, B].sort())
    expect(back.threads.some((t) => t.mergedInto)).toBe(false)
    expect(of(back, A)).toMatchObject({ id: A, title: 'Greenhouse heater trips again', titled: true, state: 'answered', createdAt: at(0) })
    expect(of(back, A).closed).toBeUndefined()
    expect(of(back, A).messages.map((m) => [m.id, m.readAt, m.mergedFrom])).toEqual(of(before, A).messages.map((m) => [m.id, m.readAt, undefined]))
    // Its summary went into the kept thread's words at the merge and is not taken out of them.
    expect(of(back, A).reply).toBeUndefined()
    expect(of(back, B).reply).toBe(of(merged, B).reply)
    expect(of(back, B).messages.map((m) => m.id)).toEqual([B_1])
    expect(of(back, B).was).toBeUndefined()
    expect(threadIdNow(back, A)).toBe(A)
  })

  it('a merge made before the record kept anything, of a thread answered by its summary alone: back with nothing to read, it is not answered', () => {
    // No answer under his message: the summary was all there was to read, and it stays in the kept thread's words.
    const bare = thread(A, 'Greenhouse heater trips again', [{ id: A_1, at: at(10), text: 'Does the greenhouse heater still trip?', via: 'chat', readsNothing: true }], { reply: 'It tripped once more on Tuesday night.', replyAt: at(31), reply_by: BY })
    const merged = mergeOld(roundTrip(file(bare, heaterNight())), A, B, 100)
    const back = roundTrip(unmergeThread(merged, B, A, 'human', at(110))!.file)
    expect([of(back, A).reply, of(back, A).state]).toEqual([undefined, 'working'])
    expect(of(back, A).messages.map((m) => m.id)).toEqual([A_1])
  })

  it('with no record left (swept after its week) the thread is made under the same id, titled as the kept thread remembers it', () => {
    const merged = merge(roundTrip(file(heaterAgain(), heaterNight())), A, B, 100)
    const swept = { ...merged, threads: merged.threads.filter((t) => t.id !== A) }
    const back = roundTrip(unmergeThread(swept, B, A, 'human', at(110))!.file)
    expect(of(back, A)).toMatchObject({ id: A, title: 'Greenhouse heater trips again' })
    expect(of(back, A).messages.map((m) => m.id)).toEqual([A_1, A_2])
    expect(threadIdNow(back, A)).toBe(A)
  })

  for (const order of [[A, A2], [A2, A]] as const) {
    it(`two merges into one thread are taken back independently: ${order[0] === A ? 'the first, then the second' : 'the second, then the first'}`, () => {
      const before = roundTrip(file(heaterAgain(), heaterFan(), heaterNight()))
      const twice = merge(merge(before, A, B, 100), A2, B, 101)
      expect(of(twice, B).messages.map((m) => m.id).sort()).toEqual([A_1, A_2, A2_1, B_1].sort())
      const one = roundTrip(unmergeThread(twice, B, order[0], 'human', at(110))!.file)
      // The other merge still stands, and still can be taken back.
      expect(threadIdNow(one, order[0])).toBe(order[0])
      expect(threadIdNow(one, order[1])).toBe(B)
      expect(mergedAway(of(one, order[1]))).toBe(true)
      expect(of(one, order[0]).messages.map((m) => m.id)).toEqual(of(before, order[0]).messages.map((m) => m.id))
      const both = roundTrip(unmergeThread(one, B, order[1], 'human', at(111))!.file)
      expect(both.threads.some((t) => t.mergedInto || t.mergeKept)).toBe(false)
      for (const id of [A, A2, B]) expect(threadIdNow(both, id)).toBe(id)
      for (const id of [A, A2]) expect(still(of(both, id)), id).toEqual(still(of(before, id)))
      // The kept thread: its own message, summary, state and turn marks, and no id of another. While
      // the first merge stood, his later message on it was his reading of its answer (the second
      // merge wrote that mark out: preserveReaction), so the time of that reading is the later one.
      const [kept, was] = [of(both, B), of(before, B)]
      expect(kept.messages.map((m) => [m.id, m.text, m.answer, !!m.readAt])).toEqual(was.messages.map((m) => [m.id, m.text, m.answer, !!m.readAt]))
      expect(summaryOf(kept)).toEqual(summaryOf(was))
      expect([kept.state, kept.title, kept.was, kept.turnWrites, kept.tasks]).toEqual([was.state, was.title, undefined, was.turnWrites, was.tasks])
    })
  }

  it('the thread that came back is marked split out, so no check proposes or joins the pair again', () => {
    const merged = merge(roundTrip(file(heaterAgain(), heaterNight())), A, B, 100)
    const back = roundTrip(unmergeThread(merged, B, A, 'human', at(110))!.file)
    expect(of(back, A).splitOut).toBe(at(110))
    expect(cardRefusal(of(back, A), T0 + 111 * 60_000)).toBe('split_out')
    expect(pairRefusal(of(back, A), of(back, B), T0 + 111 * 60_000)).toBe('split_out')
    // The merge it undoes was allowed.
    const before = roundTrip(file(heaterAgain(), heaterNight()))
    expect(pairRefusal(of(before, A), of(before, B), T0 + 99 * 60_000)).not.toBe('split_out')
  })

  it('the kept thread\'s fields go back in the groups that belong together: never a summary written since under the state before the merge', () => {
    // The kept thread was still at work; the merge put the moving card's unread result on top and raised it into his sight.
    const before = roundTrip(file(heaterAgain(), { ...heaterNight(), state: 'working' } as OrgThread))
    const merged = merge(before, A, B, 100)
    expect(of(merged, A).mergeKept!.into.state).toMatchObject({ was: 'working' })
    expect(of(merged, B).state).toBe('answered')
    // Nothing written since: summary and state go back together.
    const plain = roundTrip(unmergeThread(merged, B, A, 'human', at(110))!.file)
    expect([of(plain, B).state, of(plain, B).reply]).toEqual(['working', of(before, B).reply])
    // The node wrote its result since, in the state the merge left: neither the summary nor the state goes back.
    const written = roundTrip({ ...merged, threads: merged.threads.map((t) => (t.id !== B ? t : { ...t, reply: 'The heater held all week on the bigger breaker.', replyAt: at(106), updatedAt: at(106) } as OrgThread)) })
    const back = roundTrip(unmergeThread(written, B, A, 'human', at(110))!.file)
    expect([of(back, B).state, of(back, B).reply, of(back, B).replyAt]).toEqual(['answered', 'The heater held all week on the bigger breaker.', at(106)])
    // One field of the summary changed since (its latest line): none of the summary goes back, never old words under a new line.
    const line = roundTrip({ ...merged, threads: merged.threads.map((t) => (t.id !== B ? t : { ...t, latest: 'Holding on the bigger breaker', latest_at: at(107) } as OrgThread)) })
    const lined = roundTrip(unmergeThread(line, B, A, 'human', at(110))!.file)
    if (of(merged, A).mergeKept!.into.latest) expect([of(lined, B).reply, of(lined, B).latest, of(lined, B).state]).toEqual([of(merged, B).reply, 'Holding on the bigger breaker', 'answered'])
    // His new message on it since: the state stays as it is now.
    const asked = roundTrip({ ...merged, threads: merged.threads.map((t) => (t.id !== B ? t : { ...t, messages: [...t.messages, { id: B_NEW, at: at(105), text: 'Did it hold this week?', via: 'chat', readsNothing: true }] } as OrgThread)) })
    expect(of(roundTrip(unmergeThread(asked, B, A, 'human', at(110))!.file), B).state).toBe('answered')
  })

  it('a task linked to the kept thread since the merge stays on it; the merged thread\'s tasks go home, on one card each', () => {
    const before = roundTrip(file(heaterAgain(), { ...heaterNight(), tasks: ['task-night'] } as OrgThread))
    const merged = merge(before, A, B, 100)
    expect(of(merged, B).tasks).toEqual(['task-night', 'task-breaker'])
    const linked = roundTrip({ ...merged, threads: merged.threads.map((t) => (t.id === B ? { ...t, tasks: [...t.tasks!, 'task-new'] } : t)) })
    const back = roundTrip(unmergeThread(linked, B, A, 'human', at(110))!.file)
    expect(of(back, B).tasks).toEqual(['task-night', 'task-new'])
    expect(of(back, A).tasks).toEqual(['task-breaker'])
    // A turn that wrote the kept thread since: its mark stays, the merged thread's go home.
    const wrote = roundTrip({ ...merged, threads: merged.threads.map((t) => (t.id === B ? { ...t, turnWrites: [...t.turnWrites!, { sid: 'sid-later', at: at(105) }] } : t)) })
    const home = roundTrip(unmergeThread(wrote, B, A, 'human', at(110))!.file)
    expect(of(home, B).turnWrites!.map((w) => w.sid)).toEqual(['sid-night', 'sid-later'])
    expect(of(home, A).turnWrites!.map((w) => w.sid)).toEqual(['sid-again'])
  })

  it('a merged thread that held only its first post comes back from its record: the first post, its line and its state', () => {
    const post = (text: string, min: number) => ({ text, at: at(min), from: 'task', by: BY })
    const first = { id: A, title: 'Greenhouse heater tripped again', titled: true, state: 'answered', createdAt: at(5), updatedAt: at(5), by: BY, messages: [], opener: post('The greenhouse heater tripped again last night.', 5), latest: 'Tripped again last night', latest_at: at(5) } as unknown as OrgThread
    const night = { ...heaterNight(), opener: post('The greenhouse heater trips at night.', 4) } as OrgThread
    const before = roundTrip(file(first, night))
    const merged = roundTrip(mergeThreads(before, A, B, BY, at(100), { carry: true, undo: true }).file)
    expect(mergedAway(of(merged, A))).toBe(true)
    expect(of(merged, B).messages.some((m) => m.mergedFrom === A)).toBe(false)
    const r = unmergeThread(merged, B, A, 'human', at(110))!
    expect(r.messages).toEqual([])
    const back = roundTrip(r.file)
    expect(still(of(back, A))).toEqual(still(of(before, A)))
    expect(of(back, A).opener?.text).toBe('The greenhouse heater tripped again last night.')
    expect(still(of(back, B))).toEqual(still(of(before, B)))
    expect(back.threads.some((t) => t.mergedInto)).toBe(false)
    expect(threadIdNow(back, A)).toBe(A)
    // Taken back once: nothing left.
    expect(unmergeThread(back, B, A, 'human', at(120))).toBeNull()
  })

  it('another thread under the merged thread\'s id (open or closed, no record of this merge) is never written over: refused', () => {
    const merged = merge(roundTrip(file(heaterAgain(), heaterNight())), A, B, 100)
    const closedTwin = { ...heaterFan(), id: A, closed: { how: 'acked', at: at(104), by: 'human' } } as OrgThread
    for (const twin of [{ ...heaterFan(), id: A } as OrgThread, closedTwin]) {
      const held = { ...merged, threads: [...merged.threads.filter((t) => t.id !== A), twin] }
      expect(() => unmergeThread(held, B, A, 'human', at(110))).toThrow(/on this node already/)
    }
  })

  it('only out of the thread its record says it went into: a chain names the merge to split back first, an unrelated thread is refused', () => {
    const before = roundTrip(file(heaterAgain(), heaterFan(), heaterNight()))
    // The first went into the fan thread, which went into the night thread.
    const chain = merge(merge(before, A, A2, 100), A2, B, 101)
    for (const named of [A2, B]) expect(() => unmergeThread(chain, named, A, 'human', at(110)), named).toThrow(/went into "Greenhouse heater fan rattles", which was merged into "Greenhouse heater trips at night" since: split that merge back first/)
    // A thread it never went into.
    const one = merge(before, A, B, 100)
    expect(() => unmergeThread(one, A2, A, 'human', at(110))).toThrow(/was not merged into this one: it went into "Greenhouse heater trips at night"/)
    // The same holds for a thread that kept only its first post: nothing comes back half.
    const post = { text: 'The greenhouse heater tripped again last night.', at: at(5), from: 'task', by: BY }
    const first = { id: A, title: 'Greenhouse heater tripped again', titled: true, state: 'answered', createdAt: at(5), updatedAt: at(5), by: BY, messages: [], opener: post } as unknown as OrgThread
    const posted = roundTrip(file(first, { ...heaterFan(), opener: { ...post, text: 'The heater fan rattles.', at: at(3) } } as OrgThread, { ...heaterNight(), opener: { ...post, text: 'The greenhouse heater trips at night.', at: at(4) } } as OrgThread))
    const inner = roundTrip(mergeThreads(posted, A, A2, BY, at(100), { carry: true, undo: true }).file)
    const outer = roundTrip(mergeThreads(inner, A2, B, BY, at(101), { carry: true, undo: true }).file)
    expect(() => unmergeThread(outer, B, A, 'human', at(110))).toThrow(/split that merge back first/)
    expect(() => unmergeThread(outer, A2, A, 'human', at(110))).toThrow(/split that merge back first/)
  })

  it('a reply-to on a third thread that named the first post where the merge filed it names it at home', () => {
    const post = { id: 'rp-00000000a001', text: 'The greenhouse heater tripped again last night.', at: at(5), from: 'task', by: BY }
    const first = { ...heaterAgain(), opener: post } as OrgThread
    const night = { ...heaterNight(), opener: { ...post, id: 'rp-00000000b001', text: 'The greenhouse heater trips at night.', at: at(4) } } as OrgThread
    const merged = roundTrip(mergeThreads(roundTrip(file(first, heaterFan(), night)), A, B, BY, at(100), { carry: true, undo: true }).file)
    // As the write layer files it (thread-message-numbers.ts carryFirstPosts), and a reply-to on a third thread naming it there.
    const filed = { id: post.id, at: post.at, filedAt: at(100), kind: 'update', from: 'summary', text: post.text, name: 'A2', was: { thread: A, n: 1 } }
    const there = { ...merged, threads: merged.threads.map((t) => (t.id === B ? { ...t, messages: t.messages.map((m) => (m.id === B_1 ? { ...m, replies: [filed] } : m)) }
      : t.id === A2 ? { ...t, messages: t.messages.map((m) => ({ ...m, replyTo: { thread: B, id: post.id } })) } : t)) as OrgThread[] }
    const r = unmergeThread(there, B, A, 'human', at(110))!
    expect(r.taken).toEqual([post.id])
    const replyTo = (t: OrgThread) => t.messages.map((m) => (m as unknown as { replyTo?: unknown }).replyTo)
    expect(replyTo(of(r.file, A2))).toEqual([{ thread: A, id: post.id }])
    expect((of(r.file, B).messages.find((m) => m.id === B_1) as unknown as { replies: unknown[] }).replies).toEqual([])
    expect(of(r.file, A).opener).toMatchObject({ id: post.id, text: post.text })
    // New words written into that reply since (the same id): it is the kept thread's reply now, and stays, with his mark.
    const rewritten = { ...there, threads: there.threads.map((t) => (t.id === B ? { ...t, messages: t.messages.map((m) => (m.id === B_1 ? { ...m, replies: [{ ...filed, text: 'NEW RESULT: the breaker was replaced.', acted: { how: 'ack', at: at(105) } }] } : m)) } : t)) as OrgThread[] }
    const kept = unmergeThread(rewritten, B, A, 'human', at(110))!
    expect(kept.taken).toEqual([])
    expect((of(kept.file, B).messages.find((m) => m.id === B_1) as unknown as { replies: Array<{ id: string; text: string; acted?: unknown }> }).replies.map((x) => [x.id, x.text, !!x.acted])).toEqual([[post.id, 'NEW RESULT: the breaker was replaced.', true]])
    expect(of(kept.file, A).opener?.text).toBe(post.text)
    // The guard takes a named reply off only when it holds the first post's words: a real reply named as taken is a reply gone.
    const lost = { ...kept.file, threads: kept.file.threads.map((t) => (t.id === B ? { ...t, messages: t.messages.map((m) => (m.id === B_1 ? { ...m, replies: [] } : m)) } : t)) as OrgThread[] }
    expect(() => guardWrite(rewritten, lost, { now: T0 + 200 * 60_000, reshaped: new Set([A, B]), taken: new Set([post.id]) })).toThrow(/a reply would be gone/)
  })

  it('the replies under the first post come home too, each once, with what he pressed there; one with new words since stays', () => {
    const r = (k: number, text: string, more: object = {}) => ({ name: `A${k}`, id: `rp-00000000a00${k}`, n: k, at: at(4 + k), filedAt: at(4 + k), kind: 'answer', from: 'summary', text, ...more })
    const post = { id: 'rp-00000000a001', n: 1, text: 'The greenhouse heater tripped again last night.', at: at(5), from: 'task', by: BY, req: 7, replies: [r(2, 'The breaker is too small.'), r(3, 'A bigger one is on order.', { replaces: 'A2' })] }
    const night = { ...heaterNight(), opener: { id: 'rp-00000000b001', n: 1, text: 'The greenhouse heater trips at night.', at: at(4), from: 'task', by: BY } } as OrgThread
    const before = roundTrip(file({ ...heaterAgain(), opener: post } as unknown as OrgThread, night)), o = { node: NODE, marks: FIRST_MARKS }
    const merged = roundTrip(withRequests(before, mergeThreads(before, A, B, BY, at(100), { carry: true, undo: true }).file, { ...o, at: at(100), move: {} }).file)
    type R = { id: string; name: string; n?: number; text: string; acted?: unknown; replaces?: string }
    const under = (t: OrgThread): R[] => [t.opener, ...t.messages].flatMap((h) => (h as unknown as { replies?: R[] } | undefined)?.replies ?? [])
    const mine = (t: OrgThread) => under(t).filter((x) => x.id?.startsWith('rp-00000000a')).map((x) => x.id)
    expect(mine(of(merged, B))).toEqual(['rp-00000000a001', 'rp-00000000a002', 'rp-00000000a003'])
    const ack = { at: at(105), how: 'ack', by: 'human' }
    const change = (f: (x: R) => R) => { const g = (h: { replies?: R[] }) => (h.replies ? { ...h, replies: h.replies.map(f) } : h); return { ...merged, threads: merged.threads.map((t) => (t.id === B ? { ...t, opener: g(t.opener as never), messages: t.messages.map((m) => g(m as never)) } as unknown as OrgThread : t)) } }
    const pressed = change((x) => (x.id === 'rp-00000000a002' ? { ...x, acted: ack } : x)), home = unmergeThread(pressed, B, A, 'human', at(110))!
    // And the kept thread's own summary, which the merge filed as a message: the summary says it again.
    const its = under(of(merged, B)).find((x) => x.text === night.reply)!.id
    expect(home.taken.sort()).toEqual(['rp-00000000a001', 'rp-00000000a002', 'rp-00000000a003', its].sort())
    expect(under(of(home.file, B)).map((x) => x.text)).not.toContain(night.reply)
    expect(mine(of(home.file, B))).toEqual([])
    expect((of(home.file, A).opener as unknown as { replies: R[] }).replies.filter((x) => x.name !== 'A1')).toEqual([{ ...post.replies[0], acted: ack }, post.replies[1]])
    expect(() => guardWrite(home.noted, home.plain, { now: T0 + 200 * 60_000, reshaped: new Set([A, B]), taken: new Set(home.taken) })).not.toThrow()
    const rewritten = change((x) => (x.id === 'rp-00000000a003' ? { ...x, text: 'The bigger one is in.' } : x)), kept = unmergeThread(rewritten, B, A, 'human', at(110))!
    // Under the message of his it was filed under, wherever that one is now; the words it had are at home, one id each.
    expect([A, B].flatMap((id) => under(of(kept.file, id))).filter((x) => x.id === 'rp-00000000a003').map((x) => x.text)).toEqual(['The bigger one is in.'])
    expect(under(of(kept.file, A)).filter((x) => x.text === 'A bigger one is on order.').map((x) => x.id)).toEqual([undefined])
  })

  it('a kept thread that moved to another node since is refused in words, nothing made', () => {
    const merged = merge(roundTrip(file(heaterAgain(), heaterNight())), A, B, 100)
    const moved = { ...merged, threads: merged.threads.map((t) => (t.id === B ? { ...t, closed: { how: 'dropped', at: at(105), by: 'human', told: true }, movedTo: { task: 'node-orchard', title: 'Orchard', at: at(105), by: 'human', kind: 'work' } } as OrgThread : t)) }
    expect(() => unmergeThread(moved, B, A, 'human', at(110))).toThrow(/no longer on this node/)
  })

  it('a kept thread that holds nothing but the merge\'s messages is refused whole', () => {
    const merged = merge(roundTrip(file(heaterAgain(), heaterNight())), A, B, 100)
    const only = { ...merged, threads: merged.threads.map((t) => (t.id === B ? { ...t, messages: t.messages.filter((m) => m.mergedFrom === A) } : t)) }
    expect(() => unmergeThread(only, B, A, 'human', at(110))).toThrow(/keeps at least one message/)
  })
})

describe('message numbers: what comes home takes its own number back', () => {
  const numbered = (cur: ThreadsFile, next: ThreadsFile, min: number): ThreadsFile => roundTrip(withRequests(cur, next, { node: NODE, marks: FIRST_MARKS, at: at(min) }).file)
  const ns = (t: OrgThread) => t.messages.map((m) => [m.id, (m as unknown as { n?: number }).n])
  const replyNs = (t: OrgThread) => t.messages.map((m) => [m.id, ((m as unknown as { replies?: Array<{ id?: string; n?: number }> }).replies ?? []).map((r) => [r.id, r.n])])

  it('the merged thread\'s messages and replies carry the numbers they had; the kept thread\'s keep theirs', () => {
    const empty = file()
    const seeded = numbered(empty, roundTrip(file(heaterAgain(), heaterNight())), 60)
    const merged = numbered(seeded, mergeThreads(seeded, A, B, 'human', at(100), { carry: true, undo: true }).file, 100)
    // The merge gave the moved messages the kept thread's next numbers.
    expect(ns(of(merged, B)).filter(([id]) => id !== B_1)).not.toEqual(ns(of(seeded, A)))
    const back = numbered(merged, unmergeThread(merged, B, A, 'human', at(110))!.file, 110)
    expect(ns(of(back, A))).toEqual(ns(of(seeded, A)))
    expect(replyNs(of(back, A))).toEqual(replyNs(of(seeded, A)))
    expect(of(back, A).nextN).toBe(of(seeded, A).nextN)
    expect(of(back, A).tno).toBe(of(seeded, A).tno)
    expect(of(back, A).messages.every((m) => (m as unknown as { was?: unknown }).was === undefined)).toBe(true)
    expect(ns(of(back, B))).toEqual(ns(of(seeded, B)))
    // The kept thread's mark never goes back: a number is never given twice.
    expect(of(back, B).nextN).toBe(of(merged, B).nextN)
  })

  it('a merge of a merge: each split back gives the numbers of that hop, the innermost thread its first ones', () => {
    const seeded = numbered(file(), roundTrip(file(heaterAgain(), heaterFan(), heaterNight())), 60)
    const inner = numbered(seeded, mergeThreads(seeded, A, A2, 'human', at(100), { carry: true, undo: true }).file, 100)
    const outer = numbered(inner, mergeThreads(inner, A2, B, 'human', at(101), { carry: true, undo: true }).file, 101)
    const one = numbered(outer, unmergeThread(outer, B, A2, 'human', at(110))!.file, 110)
    expect(ns(of(one, A2))).toEqual(ns(of(inner, A2)))
    const both = numbered(one, unmergeThread(one, A2, A, 'human', at(111))!.file, 111)
    for (const id of [A, A2, B]) expect(ns(of(both, id)), id).toEqual(ns(of(seeded, id)))
  })
})

describe('Organize\'s rule 1 holds the write: nothing he has not seen reads as seen, or is gone', () => {
  const NOW = T0 + 200 * 60_000
  const ctx = (...ids: string[]) => ({ now: NOW, reshaped: new Set(ids) })
  const unseen = (f: ThreadsFile, id: string) => unseenWordsOf(of(f, id), NOW, sharedAnswers(f.threads)).map((u) => u.id)
  /** The kept thread's summary read by him before the merge (his reaction after it was written). */
  const readNight = () => ({ ...heaterNight(), reactedAt: at(26) }) as OrgThread

  it('the merge taken back goes through: each card\'s unseen words are unseen on its own card again', () => {
    const before = roundTrip(file(heaterAgain(), heaterNight()))
    const merged = merge(before, A, B, 100)
    const back = unmergeThread(merged, B, A, 'human', at(110))!.file
    expect(() => guardWrite(merged, back, ctx(A, B))).not.toThrow()
    expect(unseen(back, A)).toEqual(unseen(before, A))
    expect(unseen(back, B)).toEqual(unseen(before, B))
    // Only for the threads named as reshaped: the same write with none named is refused.
    expect(() => guardWrite(merged, back, { now: NOW })).toThrow(/Organize marks nothing as seen/)
  })

  for (const order of [[A, A2], [A2, A]] as const) {
    it(`two merges into one thread pass the rule in either order (the box's note holds two cards' words): ${order.join(' then ')}`, () => {
      const before = roundTrip(file(heaterAgain(), heaterFan(), heaterNight()))
      const twice = merge(merge(before, A, B, 100), A2, B, 101)
      const first = unmergeThread(twice, B, order[0], 'human', at(110))!
      expect(() => guardWrite(twice, first.file, ctx(order[0], B))).not.toThrow()
      const one = roundTrip(first.file)
      const second = unmergeThread(one, B, order[1], 'human', at(111))!
      expect(() => guardWrite(one, second.file, ctx(order[1], B))).not.toThrow()
      for (const id of [A, A2, B]) expect(unseen(roundTrip(second.file), id), id).toEqual(unseen(before, id))
    })
  }

  it('a merge of a merge: the middle thread is taken out of the last one through the rule, then the first out of the middle', () => {
    const before = roundTrip(file(heaterAgain(), heaterFan(), heaterNight()))
    const chained = merge(merge(before, A, A2, 100), A2, B, 101)
    const first = unmergeThread(chained, B, A2, 'human', at(110))!
    expect(() => guardWrite(chained, first.file, ctx(A2, B))).not.toThrow()
    const one = roundTrip(first.file)
    expect(threadIdNow(one, A)).toBe(A2)
    const second = unmergeThread(one, A2, A, 'human', at(111))!
    expect(() => guardWrite(one, second.file, ctx(A, A2))).not.toThrow()
    const both = roundTrip(second.file)
    for (const id of [A, A2, B]) {
      expect(of(both, id).messages.map((m) => m.id), id).toEqual(of(before, id).messages.map((m) => m.id))
      expect(of(both, id).reply, id).toBe(of(before, id).reply)
      // Each summary he had not read is unread on its own card again. (His later message on the middle
      // thread read the first thread's answer while they were one: the merge's own rule, which Organize's
      // Apply holds to its guard; these merges are made by the model alone.)
      expect(unseen(both, id).includes('description'), id).toBe(unseen(before, id).includes('description'))
      expect(threadIdNow(both, id)).toBe(id)
    }
  })

  it('a kept card that already carried an earlier note passes the rule', () => {
    const noted = { ...heaterNight(), reply: `${heaterNight().reply}\n\n**Earlier on this card:** The breaker was checked in October.` } as OrgThread
    const before = roundTrip(file(heaterAgain(), noted))
    const merged = merge(before, A, B, 100)
    const back = unmergeThread(merged, B, A, 'human', at(110))!.file
    expect(() => guardWrite(merged, back, ctx(A, B))).not.toThrow()
    expect(of(roundTrip(back), B).reply).toBe(noted.reply)
  })

  it('a card that already carried an earlier note passes the rule too', () => {
    const noted = { ...heaterAgain(), reply: `${heaterAgain().reply}\n\n**Earlier on this card:** The heater tripped twice in November.` } as OrgThread
    const before = roundTrip(file(noted, heaterNight()))
    const merged = merge(before, A, B, 100)
    const back = unmergeThread(merged, B, A, 'human', at(110))!.file
    expect(() => guardWrite(merged, back, ctx(A, B))).not.toThrow()
    expect(of(roundTrip(back), A).reply).toBe(noted.reply)
  })

  it('words that would be gone are not found inside another card\'s longer paragraph', () => {
    const short = { ...heaterAgain(), reply: 'Work done.', replyAt: at(31) } as OrgThread
    // An unrelated card he has not read, whose summary holds the same words inside a longer sentence.
    const other = thread(A2, 'Shed roof', [q(A2_1, 40, 'Is the shed roof patched?', 'The roof is patched.')], { reply: 'Work done. The shed roof is patched and dry.', replyAt: at(41), reply_by: BY, reactedAt: at(40) })
    const merged = merge(roundTrip(file(short, other, heaterNight())), A, B, 100)
    const back = unmergeThread(merged, B, A, 'human', at(110))!.file
    expect(() => guardWrite(merged, back, ctx(A, B))).not.toThrow()
    const lost = { ...back, threads: back.threads.map((t) => { if (t.id !== A) return t; const { reply: _r, replyAt: _a, latest: _l, latest_at: _t, ...rest } = t; return rest as OrgThread }) }
    expect(() => guardWrite(merged, lost, ctx(A, B))).toThrow(/you have not seen would read as seen, or be gone/)
  })

  it('a cut mark standing alone on another card is no words: it stands for none that would be gone', () => {
    const short = { ...heaterAgain(), reply: 'Work done.', replyAt: at(31) } as OrgThread
    // An unrelated card he has not read whose summary ends in a paragraph that is only the mark of a cut.
    const other = thread(A2, 'Shed roof', [q(A2_1, 40, 'Is the shed roof patched?', 'The roof is patched.')], { reply: 'The shed roof is patched and dry.\n\n\u2026', replyAt: at(41), reply_by: BY, reactedAt: at(40) })
    const merged = merge(roundTrip(file(short, other, heaterNight())), A, B, 100)
    const back = unmergeThread(merged, B, A, 'human', at(110))!.file
    expect(() => guardWrite(merged, back, ctx(A, B))).not.toThrow()
    const lost = { ...back, threads: back.threads.map((t) => { if (t.id !== A) return t; const { reply: _r, replyAt: _a, latest: _l, latest_at: _t, ...rest } = t; return rest as OrgThread }) }
    expect(() => guardWrite(merged, lost, ctx(A, B))).toThrow(/you have not seen would read as seen, or be gone/)
  })

  it('refused when the merged thread\'s unseen summary would be gone', () => {
    const merged = merge(roundTrip(file(heaterAgain(), heaterNight())), A, B, 100)
    const back = unmergeThread(merged, B, A, 'human', at(110))!.file
    const lost = { ...back, threads: back.threads.map((t) => { if (t.id !== A) return t; const { reply: _r, replyAt: _a, latest: _l, latest_at: _t, ...rest } = t; return rest as OrgThread }) }
    expect(() => guardWrite(merged, lost, ctx(A, B))).toThrow(/you have not seen would read as seen, or be gone/)
  })

  it('a summary of the kept thread he had read before the merge reads as read again; one he had not is refused once a read mark of its own moved', () => {
    const before = roundTrip(file(heaterAgain(), readNight()))
    expect(unseen(before, B)).not.toContain('description')
    const merged = merge(before, A, B, 100)
    // The merged card's summary is the moving card's, unseen.
    expect(unseen(merged, B)).toContain('description')
    const back = unmergeThread(merged, B, A, 'human', at(110))!.file
    expect(() => guardWrite(merged, back, ctx(A, B))).not.toThrow()
    expect(unseen(back, B)).not.toContain('description')
    expect(unseen(back, A)).toContain('description')
    // Unread, and as the store keeps it: back on the kept card with a read mark of its own moved, refused.
    const unread = roundTrip(file(heaterAgain(), heaterNight())), stored = asStored(unread, merge(unread, A, B, 100), T0 + 100 * 60_000)
    const home = unmergeThread(stored, B, A, 'human', at(110))!
    const its = { ...ctx(A, B), taken: new Set(home.taken) }
    expect(() => guardWrite(home.noted, home.plain, its)).not.toThrow()
    const marked = { ...home.plain, threads: home.plain.threads.map((t) => (t.id === B ? { ...t, reactedAt: at(109), messages: t.messages.map((m) => ({ ...m, replies: (m as { replies?: object[] }).replies?.map((r) => ({ acted: { at: at(109), how: 'ack' }, ...r })) })) } : t)) } as ThreadsFile
    expect(() => guardWrite(home.noted, marked, its)).toThrow(/a reply would be gone from the node.s threads/)
  })
})

describe('upgrade and downgrade: the record with the kept fields', () => {
  const merged = () => merge(roundTrip(file(heaterAgain(), heaterNight())), A, B, 100)

  it('reads back here as a closed merged record with no message and no first post, the kept fields beside it', () => {
    const rec = of(merged(), A)
    expect(rec).toMatchObject({ id: A, messages: [], closed: { how: 'dropped' }, mergedInto: { id: B } })
    expect(rec.opener).toBeUndefined()
    expect(rec.reply).toBeUndefined()
    expect(rec.mergeKept?.from).toMatchObject({ id: A, reply: heaterAgain().reply, latest: 'Bigger breaker in since Thursday' })
    expect(rec.mergeKept?.from).not.toHaveProperty('messages')
    expect(Object.keys(rec.mergeKept!.into)).toEqual(expect.arrayContaining(['reply']))
  })

  it('a record written before the change (no kept fields) still reads, and one with a broken field drops only that field', () => {
    const rec = of(merged(), A)
    const { mergeKept: _k, ...older } = rec
    expect(normalizeMergedRecord(JSON.parse(JSON.stringify(older)), 0)).toMatchObject({ id: A, mergedInto: { id: B } })
    const broken = normalizeMergedRecord({ ...JSON.parse(JSON.stringify(older)), mergeKept: { from: { id: 'th-other' }, into: 3 } }, 0)!
    expect(broken.mergedInto?.id).toBe(B)
    expect(broken.mergeKept).toBeUndefined()
  })

  // The reader of the build before this change (the base of this fix), its model and its record rule both.
  const base = releaseModule('src/core/org/threads-model.ts', 'mergeKept', '6e8717415476', ['src/core/org/thread-merged-record.ts', 'src/core/org/thread-answer-facts.ts'])
  const baseRecord = releaseModule('src/core/org/thread-merged-record.ts', 'mergeKept', '6e8717415476')

  it.skipIf(!base || !baseRecord)('the build before this change reads it as the closed merged record: the field ignored, not rejected; and its merge is taken back here after', async () => {
    const old = await import(base!) as { normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile }
    const oldRecord = await import(baseRecord!) as { normalizeMergedRecord: typeof normalizeMergedRecord; validMerged: typeof validMerged }
    const f = merged()
    const raw = JSON.parse(JSON.stringify(of(f, A)))
    expect(oldRecord.validMerged(raw.mergedInto)).toEqual(validMerged(raw.mergedInto))
    const read = oldRecord.normalizeMergedRecord(raw, 0)!
    expect(read).toMatchObject({ id: A, messages: [], state: 'answered', closed: { how: 'dropped' }, mergedInto: { id: B } })
    expect(read.opener).toBeUndefined()
    // Its whole reader: the record closed, the kept thread holding every message, nothing open that was closed.
    const there = old.normalizeThreads(JSON.parse(JSON.stringify(f)), NODE)
    expect(mergedAway(of(there, A))).toBe(true)
    expect(of(there, A).messages).toEqual([])
    expect(of(there, B).messages.map((m) => m.id).sort()).toEqual([A_1, A_2, B_1].sort())
    // Back on this build, what the older one wrote is still taken back whole.
    const back = roundTrip(unmergeThread(roundTrip(JSON.parse(JSON.stringify(there))), B, A, 'human', at(110))!.file)
    expect(of(back, A).reply).toBe(heaterAgain().reply)
    expect(of(back, A).messages.map((m) => m.id)).toEqual([A_1, A_2])
    expect(threadIdNow(back, A)).toBe(A)
  })

  // The reader right before a long summary was kept as an edit: it keeps of a field its `was` and `left` alone.
  const noEdits = releaseModule('src/core/org/thread-merged-record.ts', 'keptFieldsOf', 'af6236a596a1')
  // The merge itself copies no summary under another (2026-12-26), so only what it left open, written over the kept one, is kept as an edit.
  it.skipIf(!noEdits)('a build that knows no edits writes the record back: the Undo here then leaves the kept thread\'s summary as it is, never takes it away', async () => {
    const { validMergeKept: before } = await import(noEdits!) as { validMergeKept: typeof validMergeKept }
    const long = 'The heater stands in the shed by the door. '.repeat(10).trim(), more = 'It wants a new fuse, then a dry day to try it. '.repeat(8).trim()
    const kept = { ...thread(B, 'Heater', [q(B_1, 5, 'Is it on?', 'It is on.')]), state: 'answered', reply: long, replyAt: at(60), reply_by: BY } as OrgThread
    const start = { version: 1, taskId: NODE, threads: [heaterAgain(), kept] } as ThreadsFile
    const one = roundTrip(mergeThreads(start, A, B, BY, at(100)).file)
    const noted = structuredClone(one)
    of(noted, B).reply = `${more}\n\n${of(one, B).reply}`
    const f = roundTrip(withMergeNote(one, noted, A, B, at(101)))
    const mine = of(f, A).mergeKept!
    // The case is there: the note keeps an edit, and none of it is in `into`.
    expect(mine.note!.edits?.reply?.edit).toBeDefined()
    for (const into of [mine.into, mine.note!.into]) expect(Object.entries(into).filter(([k, x]) => x.edit || ['reply', 'replyAt', 'state'].includes(k))).toEqual([])
    const there = JSON.parse(JSON.stringify(f)) as ThreadsFile
    of(there, A).mergeKept = JSON.parse(JSON.stringify(before(mine, A)))
    expect(JSON.stringify(of(there, A).mergeKept)).not.toContain('"edits"')
    const back = roundTrip(unmergeThread(roundTrip(there), B, A, 'human', at(110))!.file)
    expect([of(back, B).reply, of(back, B).replyAt]).toEqual([of(f, B).reply, of(f, B).replyAt])
    expect(of(back, B).reply).toContain(long)
    expect(of(back, A).reply).toBe(heaterAgain().reply)
    // Kept whole, both go back as they were.
    const whole = roundTrip(unmergeThread(f, B, A, 'human', at(110))!.file)
    expect([of(whole, B).reply, of(whole, B).replyAt]).toEqual([long, at(60)])
  })

  it('each mark a record may have lost to another build reads as not known: the Undo still goes, and takes no word from the kept thread', () => {
    const start = roundTrip(file(heaterAgain(), heaterNight())), f = roundTrip(asStored(start, merge(start, A, B, 100), T0 + 100 * 60_000)), full = of(f, A).mergeKept!
    for (const lost of ['into', 'marks', 'branches', 'asked', 'home', 'note', 'on', 'notesOff', 'cardsOff'] as const) {
      const g = structuredClone(f)
      of(g, A).mergeKept = { ...full, ...(lost === 'into' ? { into: {} } : { [lost]: undefined }) }
      const back = roundTrip(unmergeThread(g, B, A, 'human', at(110))!.file)
      expect(JSON.stringify(of(back, B)), lost).toContain(heaterNight().reply!)
      expect(of(back, B).messages.map((m) => m.id), lost).toEqual([B_1])
      expect(of(back, A).messages.map((m) => m.id), lost).toEqual([A_1, A_2])
    }
  })
})

describe('how long a merge can be taken back', () => {
  it('its record stays for its week past the cap of closed threads, and takes no place of theirs; then it goes', () => {
    const closed = Array.from({ length: 230 }, (_, i) => thread(`th-0000000c${String(i).padStart(4, '0')}`, `Bed ${i}`, [q(`tm-0000000c${String(i).padStart(4, '0')}`, 10, 'Dug?', 'Dug.', true)], { closed: { how: 'acked', at: at(200 + i), by: 'human', told: true } }))
    const merged = mergeThreads({ version: 1, taskId: NODE, threads: [heaterAgain(), thread(B, 'Heater', [q(B_1, 5, 'Is it on?', 'It is on.')])] }, A, B, BY, at(100)).file
    const many = { ...merged, threads: [...merged.threads, ...closed] }
    const day = sweepClosed(many, at(24 * 60)).file.threads
    expect(day.find((t) => t.id === A)?.mergeKept).toBeDefined()
    expect(day.filter((t) => t.closed && !t.mergedInto)).toHaveLength(200)
    expect(sweepClosed(many, at(8 * 24 * 60)).file.threads.find((t) => t.id === A)).toBeUndefined()
  })
})
