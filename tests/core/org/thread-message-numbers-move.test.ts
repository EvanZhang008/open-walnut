/**
 * Message numbers across a merge, a split and a move (experiment threads_requests;
 * src/core/org/thread-message-numbers.ts in thread-requests-write.ts withRequests): a message a
 * merge or split brings from another thread takes the next number there and keeps where it was
 * (`was`), its replies too; a thread moved to another node goes whole, its numbers, ids and mark
 * with it; a `replyTo` names its target by id through every move and follows it. The model's own
 * merge, split and move (threads-model.ts), the layer run as the write it is. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { mergeThreads, moveThreadIn, moveThreadOut, splitThreadMessage, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { FIRST_MARKS, withRequests, type NumberMarks } from '../../../src/core/org/thread-requests-write.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'

const NODE = 'node-garden'
const T0 = Date.parse('2026-12-08T18:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const file = (threads: OrgThread[], taskId = NODE): ThreadsFile => ({ version: 1, taskId, threads })
const msg = (id: string, min: number, text: string, answer?: { text: string; min: number }): ThreadMessage => ({
  id, at: at(min), text, via: 'chat', ...(answer ? { answer: { text: answer.text, at: at(answer.min) } } : {}),
} as ThreadMessage)
const get = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!

const OLD = 'th-garden00old1'
const OPENED = 'th-garden00new1'
const OTHER = 'th-garden00oth1'

type Item = { id: string; n?: number; at: string; was?: { thread: string; n: number }; replyTo?: { thread: string; id: string } }
/** A thread's items in thread order: his messages and the node's replies. */
function items(t: OrgThread): Item[] {
  const out: Item[] = []
  // The first post is a message of its own; its copy among the request's replies is the same one.
  if (t.opener) out.push(t.opener as unknown as Item)
  for (const r of t.opener?.replies ?? []) if (r.from !== 'opener') out.push(r as Item)
  for (const m of t.messages) { out.push(m as Item); for (const r of (m.replies ?? []) as ThreadReply[]) out.push(r as Item) }
  return out
}
const byId = (t: OrgThread) => new Map(items(t).map((x) => [x.id, x]))
/** Every reply-to of the file naming a message the thread it names does not hold (none after any merge, split or move). */
function dangling(f: ThreadsFile): Array<{ thread: string; id: string }> {
  const held = new Map(f.threads.map((t) => [t.id, new Set(items(t).map((x) => x.id))]))
  return f.threads.flatMap((t) => items(t)).map((x) => x.replyTo).filter((r): r is { thread: string; id: string } => !!r && !held.get(r.thread)?.has(r.id))
}
const SECOND = 'th-garden00sec1'

/** Three threads numbered as a node's write numbers them, and a reply-to in OTHER naming a reply of OLD. */
function before(): { f: ThreadsFile; marks: NumberMarks; target: string } {
  const old = { id: OLD, title: 'Lifting the dahlias', state: 'answered', createdAt: at(45), updatedAt: at(70), messages: [
    msg('tm-00000000c001', 45, 'When do the dahlias come up?', { text: 'After the first frost, in late October.', min: 46 }),
    msg('tm-00000000c003', 52, 'And the cannas?', { text: 'The same way, a little deeper.', min: 55 }),
    msg('tm-00000000c005', 63, 'Check them how often?', { text: 'Once a month for rot.', min: 66 }),
    msg('tm-00000000c008', 70, 'Thanks, and the gladioli?'),
  ] } as OrgThread
  const opened = {
    id: OPENED, title: 'Winter storage for the tubers', state: 'answered', messages: [], createdAt: at(80), updatedAt: at(80),
    opener: { text: 'The shed shelf is full: should the tubers go in the garage instead?', at: at(80), from: 'task', by: 'agent' },
  } as unknown as OrgThread
  const other = { id: OTHER, title: 'Hose', state: 'working', createdAt: at(85), updatedAt: at(85), messages: [msg('tm-00000000d001', 85, 'Is the hose drained?')] } as OrgThread
  const r = withRequests(file([]), file([old, opened, other]), { node: NODE, marks: FIRST_MARKS, at: at(90) })
  const target = (get(r.file, OLD).messages[1]!.replies as ThreadReply[])[0]!.id!
  // Reply-to set as a door sets it (by id), on his message in OTHER, naming the cannas answer in OLD.
  const named = withRequests(r.file, r.file, { node: NODE, marks: r.marks, at: at(91), items: { thread: OTHER, by: 'human', messages: [{ id: 'tm-00000000d001', replyTo: { thread: OLD, id: target } }] } })
  return { f: named.file, marks: named.marks, target }
}

describe('a merge', () => {
  it('numbers what it brought after the thread it joined, oldest first, each keeping where it was; a reply-to follows its target', () => {
    const { f, marks, target } = before()
    const was = items(get(f, OLD))
    expect(was.map((x) => x.n)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(get(f, OPENED).nextN).toBe(2)
    const merged = mergeThreads(f, OLD, OPENED, 'human', at(100)).file
    const after = withRequests(f, merged, { node: NODE, marks, at: at(100), move: {} }).file
    const into = get(after, OPENED)
    const now = byId(into)
    // The opener's reply keeps #1; the seven that came take #2 to #8 in the order they were said, each saying where it was.
    expect(items(into)[0]!.n).toBe(1)
    const moved = was.map((x) => now.get(x.id)!)
    expect(moved.map((x) => x.n)).toEqual([2, 3, 4, 5, 6, 7, 8])
    expect(moved.map((x) => x.was)).toEqual(was.map((x) => ({ thread: OLD, n: x.n })))
    // The merge's own message took 9.
    expect(into.nextN).toBe(10)
    // Reply ids are kept (they name the same reply wherever it goes).
    expect(moved.map((x) => x.id)).toEqual(was.map((x) => x.id))
    // OTHER's reply-to names the same reply, in the thread it is in now.
    expect(get(after, OTHER).messages[0]!.replyTo).toEqual({ thread: OPENED, id: target })
    // A write after it changes no number.
    expect(withRequests(after, after, { node: NODE, marks, at: at(101) }).file).toBe(after)
    expect(dangling(after)).toEqual([])
  })

  it('a thread the node opened, merged into another: its first post is filed on the kept card as a reply of its own, and his reply-to names exactly that reply (review r2 B, r3 1)', () => {
    const { f, marks } = before()
    const second = {
      id: SECOND, title: 'Garage shelf', state: 'answered', messages: [], createdAt: at(92), updatedAt: at(92), by: 'agent',
      opener: { text: 'The garage shelf is free: the tubers could go on it.', at: at(92), from: 'task', by: 'agent' },
    } as unknown as OrgThread
    let g = withRequests(f, { ...f, threads: [...f.threads, second] }, { node: NODE, marks, at: at(92) })
    const first = get(g.file, SECOND).opener!.id!
    // He types in its first post's box: his words reply to it.
    const typed = { ...get(g.file, SECOND), updatedAt: at(93), by: 'human', messages: [{ ...msg('tm-00000000e001', 93, 'Yes, the garage then.'), re: 'opener' }] } as OrgThread
    g = withRequests(g.file, { ...g.file, threads: g.file.threads.map((t) => (t.id === SECOND ? typed : t)) }, { node: NODE, marks: g.marks, at: at(93) })
    expect(get(g.file, SECOND).messages[0]!.replyTo).toEqual({ thread: SECOND, id: first })
    const merged = mergeThreads(g.file, SECOND, OPENED, 'human', at(100)).file
    const after = withRequests(g.file, merged, { node: NODE, marks: g.marks, at: at(100), move: {} }).file
    const into = get(after, OPENED)
    const mine = into.messages.find((m) => m.id === 'tm-00000000e001')!
    // The first post he answered, filed on the kept card by the merge write: its id, the next number there, its words, where it was.
    expect(mine.replyTo).toEqual({ thread: OPENED, id: first })
    const carried = byId(into).get(first) as unknown as ThreadReply
    const held = [...byId(get(g.file, OPENED)).values()].map((x) => x.n!)
    expect(carried).toMatchObject({ from: 'summary', text: 'The garage shelf is free: the tubers could go on it.', was: { thread: SECOND, n: 1 }, by: 'agent', filedAt: at(100) })
    expect(carried.n).toBeGreaterThan(Math.max(...held))
    expect(carried.n).toBeLessThan(into.nextN!)
    expect(dangling(after)).toEqual([])
    // A write after it changes nothing, and the closed record holds no first post.
    expect(withRequests(after, after, { node: NODE, marks: g.marks, at: at(101) }).file).toBe(after)
    expect(get(after, SECOND).opener).toBeUndefined()
  })

  it('a thread moved away and back, its reply renewed and snoozed while away: the move back keeps its line, writer and snooze (review r3, finding 2)', () => {
    const { f, marks } = before()
    const t = get(f, OLD)
    const r = (t.messages[0]!.replies as ThreadReply[])[0]!
    // The copy the move away left here (every message, as the switch's default leaves it).
    const here = moveThreadOut(f, OLD, { task: 'node-shed', title: 'Shed' }, 'agent', at(110)).file
    const copy = get(here, OLD)
    expect(copy.movedTo).toBeDefined()
    expect(copy.messages.map((m) => m.id)).toEqual(t.messages.map((m) => m.id))
    // On the other node its words were changed in place, with a new line, and he snoozed it.
    const away = { ...t, messages: t.messages.map((m, i) => (i === 0 ? { ...m, replies: (m.replies as ThreadReply[]).map((x, j) => (j === 0 ? { ...x, text: 'After the first frost, in late October; label each tuber.', tldr: 'Lift after frost, label', by: 'task:node-shed', snoozed: { until: at(200), at: at(120), by: 'human' } } : x)) } : m)) } as OrgThread
    const back = moveThreadIn(here, away, { task: 'node-shed', title: 'Shed' }, 'agent', at(130)).file
    const after = withRequests(here, back, { node: NODE, marks, at: at(130), move: { from: 'node-shed' } }).file
    const kept = (get(after, OLD).messages[0]!.replies as ThreadReply[]).find((x) => x.id === r.id)!
    expect(kept).toMatchObject({ tldr: 'Lift after frost, label', by: 'task:node-shed', snoozed: { until: at(200) } })
  })
})

describe('a split', () => {
  it('a message taken out, with its reply, is #1 and #2 of its new thread, keeping where it was; the thread it left never gives its numbers again', () => {
    const { f, marks } = before()
    const was = byId(get(f, OLD))
    const s = splitThreadMessage(f, OLD, 'tm-00000000c005', 'human', at(100), 'th-abcdef0000a1', 'en', { keepOpen: true })
    const after = withRequests(f, s.file, { node: NODE, marks, at: at(100), move: {} }).file
    const out = get(after, 'th-abcdef0000a1')
    const c005 = out.messages[0]!
    const reply = (c005.replies as ThreadReply[])[0]!
    expect([c005.n, reply.n]).toEqual([1, 2])
    expect(c005.was).toEqual({ thread: OLD, n: was.get('tm-00000000c005')!.n })
    expect(reply.was).toEqual({ thread: OLD, n: was.get(reply.id!)!.n })
    expect(was.has(reply.id!), 'its id kept').toBe(true)
    expect(out.nextN).toBe(3)
    // What stayed keeps its numbers; a new message there takes the mark, never a number that left.
    const left = get(after, OLD)
    expect(left.nextN).toBe(8)
    const more = withRequests(after, { ...after, threads: after.threads.map((t) => (t.id === OLD ? { ...t, messages: [...t.messages, msg('tm-00000000c009', 101, 'And the irises?')], updatedAt: at(101), by: 'human' as const } : t)) }, { node: NODE, marks, at: at(101) }).file
    expect(get(more, OLD).messages.at(-1)!.n).toBe(8)
    expect(dangling(after)).toEqual([])
  })
})

describe('a move to another node', () => {
  it('thread_move: the thread goes whole, its numbers, reply ids, mark and reply-to with it', () => {
    const { f, target } = before()
    const was = items(get(f, OTHER)).concat(items(get(f, OLD)))
    const out = moveThreadOut(f, OLD, { task: 'node-shed', title: 'Shed' }, 'agent', at(130))
    const there = moveThreadIn(file([], 'node-shed'), out.thread, { task: NODE, title: 'Garden' }, 'agent', at(130)).file
    const after = withRequests(file([], 'node-shed'), there, { node: 'node-shed', marks: FIRST_MARKS, at: at(130), move: { from: NODE } }).file
    const moved = get(after, OLD)
    expect(items(moved).map((x) => [x.id, x.n, x.was])).toEqual(items(get(f, OLD)).map((x) => [x.id, x.n, undefined]))
    expect(moved.nextN).toBe(get(f, OLD).nextN)
    expect(byId(moved).has(target)).toBe(true)
    expect(dangling(after)).toEqual([])
    // The reply-to on the node it left still names its target by id (the thread id travels with it).
    expect(get(f, OTHER).messages[0]!.replyTo).toEqual({ thread: OLD, id: target })
    expect(was.length).toBeGreaterThan(0)
  })
})
