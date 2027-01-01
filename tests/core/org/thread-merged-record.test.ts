/**
 * A merged thread stays on its node as a closed record with its reason and where it went
 * (src/core/org/thread-merged-record.ts; 2026-11-29). For every node, merging a thread must close
 * it, archive it with a reason that says plainly why, and link it to the thread it went into.
 *
 *   - the record: its id, title and state, closed at the merge, pointing at the thread it went into;
 *     his words only in that thread, never twice;
 *   - every way in that takes an id lands on the thread it went into (threadIdNow), the record
 *     answers what happened (mergedWords);
 *   - it reads back from disk, is swept after its week like every closed thread, and a thread made
 *     only to carry one message on (splitMessageInto) leaves none;
 *   - it keeps the marks of the turns that wrote the thread (turn-wrote.ts), read back valid only;
 *   - back and forth with the last release: its own reader (git show of the newest release tag)
 *     reads the new file with the merged thread simply gone, nothing open that was closed, and the
 *     new reader reads a file the release wrote as before.
 */
import { describe, expect, it } from 'vitest'
import {
  splitThreadMessage, CLOSED_KEEP_MS, emptyThreads, fileMessage, mergeThreads, normalizeThreads, splitMessageInto, threadIdNow, THREAD_CLOSE_HOWS,
  type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { releaseThreadsReader } from '../../helpers/release-threads-reader.js'
import { mergedAway, mergedEnd, mergedRecord, mergedWords, normalizeMergedRecord, validMerged } from '../../../src/core/org/thread-merged-record.js'
import { seenAt } from '../../helpers/threads-in-sight.js'

const TASK = 'orchard-merged-record'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-11-29T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

/** Two of his remarks on one subject, hours apart: two threads. */
function two(): { f: ThreadsFile; a: string; b: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'the orchard fence leans to the north', via: 'chat', at: at(0) })
  const second = fileMessage(one.file, { text: 'the fence posts by the gate are loose too', via: 'chat', at: at(240) })
  return { f: second.file, a: one.thread.id, b: second.thread.id }
}

describe('a merge leaves a closed record', () => {
  it('the merged thread stays closed, pointing at the thread it went into; his words are only there', () => {
    const { f, a, b } = two()
    const r = mergeThreads(f, b, a, NODE, at(250))
    const rec = r.file.threads.find((t) => t.id === b)!
    expect(rec).toMatchObject({
      id: b, title: 'the fence posts by the gate are loose too', messages: [],
      closed: { how: 'dropped', at: at(250), by: NODE, told: true },
      mergedInto: { id: a, title: 'the orchard fence leans to the north', at: at(250), by: NODE },
    })
    expect(mergedAway(rec)).toBe(true)
    expect(r.thread.messages.map((m) => m.text)).toEqual(['the orchard fence leans to the north', 'the fence posts by the gate are loose too'])
    expect(r.thread.was).toEqual([b])
    // One copy of his words in the file.
    expect(r.file.threads.flatMap((t) => t.messages).filter((m) => m.text.includes('loose too'))).toHaveLength(1)
    // A close kind an older release knows: never one of its own.
    expect(THREAD_CLOSE_HOWS).toContain(rec.closed!.how)
  })

  it('every way in that takes the id lands on the thread it went into; the record says what happened', () => {
    const { f, a, b } = two()
    const merged = mergeThreads(f, b, a, NODE, at(250)).file
    expect(threadIdNow(merged, b)).toBe(a)
    expect(threadIdNow(merged, a)).toBe(a)
    // Merged on again: the old id follows the chain.
    const third = fileMessage(merged, { text: 'and the hedge needs a cut by the fence', via: 'chat', at: at(600) })
    const again = mergeThreads(third.file, a, third.thread.id, NODE, at(610)).file
    expect(threadIdNow(again, b)).toBe(third.thread.id)
    expect(threadIdNow(again, a)).toBe(third.thread.id)
    expect(mergedWords(merged.threads.find((t) => t.id === b)!)).toBe(`${b} was merged into ${a} "the orchard fence leans to the north" by the node (${TASK}), ${at(250)}`)
    // A record is closed: a second merge of it is refused, never a silent second copy.
    expect(() => mergeThreads(merged, b, a, NODE, at(260))).toThrow(/closed/)
  })

  it('reads back from disk as it was; a stray mergedInto on an open thread is dropped', () => {
    const { f, a, b } = two()
    const merged = mergeThreads(f, b, a, 'human', at(250)).file
    const back = normalizeThreads(JSON.parse(JSON.stringify(merged)), TASK)
    expect(back.threads.find((t) => t.id === b)).toEqual(merged.threads.find((t) => t.id === b))
    expect(validMerged({ id: a, title: 'x', at: at(1), by: 'human' })).toEqual({ id: a, title: 'x', at: at(1), by: 'human' })
    expect(validMerged({ id: a, title: 'x' })).toBeUndefined()
    const stray = normalizeThreads({ threads: [{ ...f.threads[0], mergedInto: { id: b, title: 'x', at: at(1), by: 'human' } }] }, TASK)
    expect(stray.threads[0].mergedInto).toBeUndefined()
    // Not a record: messages on it, or no valid mergedInto.
    expect(normalizeMergedRecord({ ...f.threads[0], closed: { how: 'dropped', at: at(1), by: 'human' }, mergedInto: { id: a, title: 'x', at: at(1), by: 'human' } }, 1)).toBeNull()
  })

  it('is swept after its week like every closed thread', () => {
    const { f, a, b } = two()
    const merged = mergeThreads(f, b, a, NODE, at(250)).file
    expect(seenAt(merged, at(250 + 60)).threads.some((t) => t.id === b)).toBe(true)
    const later = new Date(T0 + 250 * 60_000 + CLOSED_KEEP_MS + 60_000).toISOString()
    expect(seenAt(merged, later).threads.some((t) => t.id === b)).toBe(false)
  })

  it('its title outlives the record on the thread it went into, through every merge since, and reads back from disk', () => {
    const { f, a, b } = two()
    const merged = mergeThreads(f, b, a, NODE, at(250)).file
    const third = fileMessage(merged, { text: 'and the hedge needs a cut by the fence', via: 'chat', at: at(600) })
    const again = mergeThreads(third.file, a, third.thread.id, NODE, at(610)).file
    const later = new Date(T0 + 610 * 60_000 + CLOSED_KEEP_MS + 60_000).toISOString()
    const kept = normalizeThreads(JSON.parse(JSON.stringify(seenAt(again, later))), TASK)
    expect(kept.threads.map((t) => t.id)).toEqual([third.thread.id])
    expect(Object.values(kept.threads[0]!.wasBy ?? {}).map((w) => w.title).sort()).toEqual(['the fence posts by the gate are loose too', 'the orchard fence leans to the north'])
  })

  it('its id and title go with its last message when that one is split out, so they name the thread its words are in', () => {
    const { f, a, b } = two()
    const merged = mergeThreads(f, b, a, NODE, at(250))
    const words = merged.thread.messages.find((m) => m.mergedFrom === b)!
    const r = splitThreadMessage(merged.file, a, words.id, NODE, at(300))
    expect(r.thread.wasBy?.[b]?.title).toBe('the fence posts by the gate are loose too')
    expect(threadIdNow(r.file, b)).toBe(r.thread.id)
    expect([r.from.was, r.from.wasBy]).toEqual([undefined, undefined])
  })

  it('a thread made only to carry one message on (thread_split with merge_into) leaves none', () => {
    const { f, a } = two()
    const withRemark = fileMessage(f, { text: 'the fence paint is peeling', via: 'chat', threadId: a, at: at(260) }).file
    const remark = withRemark.threads.find((t) => t.id === a)!.messages[1]
    const third = fileMessage(withRemark, { text: 'the gate hinge squeaks', via: 'chat', at: at(600) })
    const before = third.file.threads.length
    const r = splitMessageInto(third.file, a, remark.id, third.thread.id, NODE, at(610))
    expect(r.file.threads).toHaveLength(before)
    expect(r.file.threads.some((t) => t.mergedInto)).toBe(false)
  })

  it('the record holds nothing of the thread but its id, title and state, who opened it and why it was kept apart', () => {
    const { f, b } = two()
    const from = { ...f.threads.find((t) => t.id === b)!, reply: 'Checked the posts.', tasks: ['t-1'], watched: { at: at(1), by: 'human' as const } }
    const rec = mergedRecord(from, { id: 'th-00aa00aa', title: 'Fence' }, 'agent', at(300))
    expect(Object.keys(rec).sort()).toEqual(['by', 'closed', 'createdAt', 'id', 'mergedInto', 'messages', 'opened', 'state', 'title', 'updatedAt'].sort())
    // His message opened it: how and when, never his words (2026-12-02: a day's audit could not tell his cards from a node's).
    expect(rec.opened).toEqual({ by: 'him', at: at(240), via: 'chat' })
    // A node's card keeps that it was the node's (its first post's words stay out: an older release would read an opener as an open thread).
    const nodes = mergedRecord({ ...from, messages: [], opener: { text: 'Fence plan', at: at(5), from: 'node' } }, { id: 'th-00aa00aa', title: 'Fence' }, 'agent', at(300))
    expect(nodes.opened).toEqual({ by: 'node', at: at(5) })
    expect(nodes.opener).toBeUndefined()
    // The reason the node kept it apart stays on the record, and both read back from disk.
    const apart = { reason: 'the gate hinge, not the fence posts', at: at(241), by: NODE, from: ['th-00aa00aa'] }
    const kept = mergedRecord({ ...from, apart }, { id: 'th-00aa00aa', title: 'Fence' }, 'agent', at(300))
    expect(kept.apart).toEqual(apart)
    const back = normalizeThreads(JSON.parse(JSON.stringify({ threads: [kept] })), TASK).threads[0]!
    expect(back).toMatchObject({ opened: { by: 'him', via: 'chat' }, apart })
    // A record merged on again keeps who opened it first.
    expect(mergedRecord(back, { id: 'th-00bb00bb', title: 'Yard' }, 'agent', at(400)).opened).toEqual(back.opened)
    // A broken field from disk is dropped, never half kept.
    const broken = normalizeThreads({ threads: [{ ...kept, opened: { by: 'someone' }, apart: { reason: 3 } }] }, TASK).threads[0]!
    expect(broken.opened).toBeUndefined()
    expect(broken.apart).toBeUndefined()
  })

  it('the record keeps the marks of the turns that wrote the thread, so their replies still list where it went', () => {
    const { f, a, b } = two()
    const marks = [{ sid: 'sess-orchard', at: at(245), row: 'msg-posts' }, { sid: 'sess-orchard', at: at(246), op: 'thread_update', call: 'oc-posts' }]
    const marked = { ...f, threads: f.threads.map((t) => (t.id === b ? { ...t, turnWrites: marks } : t)) }
    const merged = mergeThreads(marked, b, a, NODE, at(250)).file
    expect(merged.threads.find((t) => t.id === b)!.turnWrites).toEqual(marks)
    // The thread it went into holds them too (threads-model.ts mergeThreads): its line outlives the record.
    expect(merged.threads.find((t) => t.id === a)!.turnWrites).toEqual(marks)
    // From disk: the valid marks, a broken one dropped; a record with none has no field.
    const raw = JSON.parse(JSON.stringify(merged)) as { threads: Array<{ id: string; turnWrites?: unknown[] }> }
    raw.threads.find((t) => t.id === b)!.turnWrites!.push({ sid: 7, at: 'never' })
    expect(normalizeThreads(raw, TASK).threads.find((t) => t.id === b)!.turnWrites).toEqual(marks)
    const none = mergeThreads(f, b, a, NODE, at(250)).file.threads.find((t) => t.id === b)!
    expect('turnWrites' in none).toBe(false)
    raw.threads.find((t) => t.id === b)!.turnWrites = [{ sid: 7 }]
    expect('turnWrites' in normalizeThreads(raw, TASK).threads.find((t) => t.id === b)!).toBe(false)
    // A record merged on again keeps them.
    const back = normalizeThreads(JSON.parse(JSON.stringify(merged)), TASK).threads.find((t) => t.id === b)!
    expect(mergedRecord(back, { id: 'th-00bb00bb', title: 'Yard' }, 'agent', at(400)).turnWrites).toEqual(marks)
  })
})

describe('back and forth with the last release', () => {
  // Today's merge record is not in that release (that is the point): its reader must not know it.
  const reader = releaseThreadsReader('mergedInto')

  it.skipIf(!reader)('the release reads the new file: the merged thread is gone as it was then, nothing closed reads open, the rest unchanged', async () => {
    const old = await import(reader!) as { normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile }
    const { f, a, b } = two()
    const merged = mergeThreads(f, b, a, NODE, at(250)).file
    const read = old.normalizeThreads(JSON.parse(JSON.stringify(merged)), TASK)
    expect(read.threads.map((t) => t.id)).toEqual([a])
    expect(read.threads[0].messages).toHaveLength(2)
    expect(read.threads[0].was).toEqual([b])
    // A closed thread beside it stays closed there.
    const acked = { ...f.threads.find((t) => t.id === a)!, id: 'th-0c0c0c0c', closed: { how: 'acked' as const, at: at(5), by: 'human' as const } }
    const mixed = { ...merged, threads: [...merged.threads, acked] }
    expect(old.normalizeThreads(JSON.parse(JSON.stringify(mixed)), TASK).threads.find((t) => t.id === acked.id)?.closed?.how).toBe('acked')
  })

  it.skipIf(!reader)('the new reader reads what the release wrote as before', async () => {
    const old = await import(reader!) as { mergeThreads: typeof mergeThreads; normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile }
    const { f, a, b } = two()
    const theirs = old.mergeThreads(f, b, a, NODE, at(250)).file
    const ours = normalizeThreads(JSON.parse(JSON.stringify(theirs)), TASK)
    expect(ours.threads.map((t) => t.id)).toEqual([a])
    expect(threadIdNow(ours, b)).toBe(a)
  })

  it('the stored record carries only what the release\'s database read keeps closed: a known close kind and no message', () => {
    const { f, a, b } = two()
    const rec = mergeThreads(f, b, a, NODE, at(250)).file.threads.find((t) => t.id === b)!
    // threads-db.ts stores the body with messages [] and reads it back as written (no normalizing):
    // the release's readers then see a closed thread of a kind they know, swept after its week.
    expect(['acked', 'dropped']).toContain(rec.closed!.how)
    expect(rec.messages).toEqual([])
    expect(rec.opener).toBeUndefined()
    expect(rec.movedTo).toBeUndefined()
  })
})

describe('a merged record links to where its thread lives now (mergedEnd)', () => {
  const live = (id: string, title: string) => ({ id, title })
  const gone = (id: string, title: string, into: { id: string; title: string; task?: string }) => ({ id, title, closed: { at: at(5), how: 'dropped' as const, by: 'agent' as const }, mergedInto: { ...into, at: at(5), by: 'agent' as const } })
  const map = (...ts: Array<{ id: string }>) => new Map(ts.map((t) => [t.id, t] as const)) as never

  it('follows every merge since to the thread still there, under its title of today', () => {
    const a = gone('th-a', 'Fence', { id: 'th-b', title: 'Gate' })
    const b = gone('th-b', 'Gate', { id: 'th-c', title: 'Hedge' })
    const c = live('th-c', 'Hedge and gate')
    expect(mergedEnd(a, map(a, b, c))).toEqual({ id: 'th-c', title: 'Hedge and gate', at: at(5), by: 'agent' })
    // One step: the record's own target, with the title it has now.
    expect(mergedEnd(b, map(a, b, c))).toEqual({ id: 'th-c', title: 'Hedge and gate', at: at(5), by: 'agent' })
  })

  it('stops at the last record the read holds, at another task, and at a loop', () => {
    const a = gone('th-a', 'Fence', { id: 'th-b', title: 'Gate' })
    const b = gone('th-b', 'Gate', { id: 'th-c', title: 'Hedge' })
    expect(mergedEnd(a, map(a, b))!.id).toBe('th-c')
    expect(mergedEnd(a, map(a))).toBe(a.mergedInto)
    const away = gone('th-b', 'Gate', { id: 'th-z', title: 'Shed', task: 'orchard-two' })
    expect(mergedEnd(a, map(a, away))).toMatchObject({ id: 'th-z', title: 'Shed', task: 'orchard-two' })
    const loop = gone('th-b', 'Gate', { id: 'th-a', title: 'Fence' })
    expect(mergedEnd(a, map(a, loop))!.id).toBe('th-a')
  })
})
