/**
 * A node's pile of old answered threads (src/core/org/thread-tidy-stale.ts), said in the inventory of
 * the threads it holds (threads-held.ts): which threads count, from how many, the edges of the time,
 * which are named over the cap, and that the line survives the inventory's byte cut. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { THREADS_HELD_MAX_BYTES, heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { CLOSE_WHY_FIELD, finishedCloseRefusal } from '../../../src/core/org/thread-node-close.js'
import { TIDY_STALE_MIN, TIDY_STALE_MS, TIDY_STALE_NAMED, staleAnswered, staleLine, stalePileOf } from '../../../src/core/org/thread-tidy-stale.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const NOW = Date.UTC(2026, 11, 10, 9, 0, 0)
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const HOUR = 3_600_000
const NODE = 'bed'

/** An answered thread of task `bed`: his question and its answer `ago` ms before NOW, nothing since. */
function thread(n: number, extra: Partial<OrgThread> = {}, ago = TIDY_STALE_MS + n * HOUR): OrgThread {
  const key = String(n).padStart(12, '0')
  return {
    id: `th-${key}`, title: `Mulch for bed ${n}`, titled: true, state: 'answered', createdAt: iso(ago + 60_000), updatedAt: iso(ago), by: `task:${NODE}`, reply: `Bed ${n} gets straw.`, replyAt: iso(ago),
    messages: [{ id: `tm-${key}`, at: iso(ago + 60_000), text: `Should bed ${n} get mulch?`, via: 'chat', answer: { text: `Bed ${n} gets straw.`, at: iso(ago) } }],
    ...extra,
  } as OrgThread
}
const fileOf = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const ids = (ts: OrgThread[]) => ts.map((t) => t.id)

describe('the stale pile of answered threads', () => {
  it('a thread is old enough exactly from TIDY_STALE_MS of quiet; a millisecond less is not', () => {
    expect(staleAnswered(thread(1, {}, TIDY_STALE_MS), NOW)).toBe(true)
    expect(staleAnswered(thread(1, {}, TIDY_STALE_MS - 1), NOW)).toBe(false)
  })

  it('never one he watches or put aside, one closed or moved, one not answered, or one whose answers he reacted to', () => {
    expect(staleAnswered(thread(1, { watched: { at: iso(HOUR), by: 'human' } }), NOW)).toBe(false)
    expect(staleAnswered(thread(1, { snoozed: { until: iso(-HOUR), at: iso(HOUR), by: 'human' } }), NOW)).toBe(false)
    expect(staleAnswered(thread(1, { closed: { how: 'acked', at: iso(HOUR), by: 'human' } }), NOW)).toBe(false)
    expect(staleAnswered(thread(1, { movedTo: { task: 'vp', title: 'Garden VP', at: iso(HOUR), by: 'agent' } }), NOW)).toBe(false)
    for (const state of ['needs', 'working', 'pending', 'new'] as const) expect(staleAnswered(thread(1, { state }), NOW), state).toBe(false)
    const t = thread(1)
    expect(staleAnswered({ ...t, known: { through: t.messages[0]!.id, at: iso(HOUR), by: `task:${NODE}` } } as OrgThread, NOW)).toBe(false)
  })

  it('a node that wrote on the thread since has looked at it: not stale for that long again', () => {
    expect(staleAnswered(thread(1, { updatedAt: iso(HOUR), replyAt: iso(HOUR) }), NOW)).toBe(false)
  })

  it('a pile only from TIDY_STALE_MIN on one node, the oldest change first', () => {
    const pile = Array.from({ length: TIDY_STALE_MIN }, (_, i) => thread(i + 1))
    expect(stalePileOf(fileOf(...pile.slice(1)), NOW)).toBeNull()
    expect(stalePileOf(fileOf(...pile, thread(9, {}, HOUR)), NOW)).toEqual({ ids: ids(pile).reverse(), more: 0 })
  })

  it('never a thread the node may not close as finished: his decision, a question of his without its answer', () => {
    const decision = thread(4, { options: [{ id: 'o1', label: 'Straw' }, { id: 'o2', label: 'Bark' }] } as Partial<OrgThread>)
    const base = thread(5)
    const owed = { ...base, messages: [...base.messages, { id: 'tm-000000000005b', at: iso(TIDY_STALE_MS + 5 * HOUR - 30_000), text: 'And how deep should the straw go?', via: 'chat' }] } as OrgThread
    const f = fileOf(thread(1), thread(2), thread(3), decision, owed)
    for (const t of [decision, owed]) expect(finishedCloseRefusal(t), t.id).not.toBeNull()
    expect(stalePileOf(f, NOW)!.ids).toEqual(ids([thread(3), thread(2), thread(1)]))
    // They do not make a pile either: two closable ones beside them are under the count.
    expect(stalePileOf(fileOf(thread(1), thread(2), decision, owed), NOW)).toBeNull()
  })

  it('over the cap it names the oldest TIDY_STALE_NAMED and counts the rest', () => {
    const pile = Array.from({ length: TIDY_STALE_NAMED + 4 }, (_, i) => thread(i + 1))
    const p = stalePileOf(fileOf(...pile), NOW)!
    expect(p.ids).toEqual(ids(pile).reverse().slice(0, TIDY_STALE_NAMED))
    expect(p.more).toBe(4)
    const line = staleLine(p)
    expect(line).toContain(`${p.ids.join(', ')} and 4 more held an answer he has not reacted to for ${TIDY_STALE_MS / (24 * HOUR)} days or more`)
    expect(line).toContain(CLOSE_WHY_FIELD)
    expect(line).toContain('leave open only what he still has to read')
    // A line or two: the ids and under 200 bytes of words.
    expect(Buffer.byteLength(line, 'utf8') - Buffer.byteLength(p.ids.join(', '), 'utf8')).toBeLessThan(200)
  })
})

describe('the inventory of a node holding a stale pile', () => {
  const pile = [thread(1), thread(2), thread(3)]

  it('ends with the tidy line, only where the node may close a finished thread itself', () => {
    const on = heldStateOf(NODE, [...pile, thread(9, {}, HOUR)], [], NOW, true)
    expect(on.stale!()).toEqual({ ids: ids(pile).reverse(), more: 0 })
    // Worked out once, when the whole inventory is said: the same object every time it is asked.
    expect(on.stale!()).toBe(on.stale!())
    expect(threadsHeldText(on)!.split('\n').at(-1)).toBe(staleLine(on.stale!()!))
    const off = heldStateOf(NODE, [...pile, thread(9, {}, HOUR)], [], NOW)
    expect(off.stale).toBeUndefined()
    expect(threadsHeldText(off)).not.toContain('Tidy:')
    // The text with the switch off is the text with it on, less that line.
    expect(threadsHeldText(on)!.split('\n').slice(0, -1).join('\n')).toBe(threadsHeldText(off))
  })

  it('a thread a task below holds is that task\'s to tidy', () => {
    const below = [{ ...thread(8), owner: { task_id: 'sub-task-1', title: 'Fence repair' } }]
    expect(heldStateOf(NODE, pile.slice(1), below, NOW, true).stale!()).toBeNull()
  })

  it('the tidy line survives the byte cut: the list gives way to it', () => {
    const many = Array.from({ length: 40 }, (_, i) => thread(i + 1, { title: 'Compost heap turning schedule for the long bed, week by week' }))
    const s = heldStateOf(NODE, many, [], NOW, true)
    const text = threadsHeldText(s)!
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(THREADS_HELD_MAX_BYTES)
    expect(text.split('\n').at(-1)).toBe(staleLine(s.stale!()!))
    expect(s.stale!()!.more).toBe(40 - TIDY_STALE_NAMED)
    expect(text).toContain('thread_list')
  })
})
