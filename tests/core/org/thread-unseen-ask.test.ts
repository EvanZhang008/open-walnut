/**
 * The clock of "the agent decides first" (src/core/org/thread-unseen-ask.ts): when a batch of unread
 * replies is asked about, when Walnut's own Compact leaves it to the node, and when the pass combines
 * it itself. Which replies make a batch is Compact's own rule (compactPlan), stood in here so each
 * case names its batch; tests/e2e/thread-unseen-ask.test.ts runs the real one. Never both an ask and
 * a combine for one thread at one time. Invented data.
 */
import { describe, expect, it, vi } from 'vitest'

const plan = vi.hoisted(() => ({ parts: [] as Array<{ id: string; at: string; text: string; kind: string }>, why: null as string | null }))
vi.mock('../../../src/core/org/thread-compact.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/org/thread-compact.js')>()),
  compactPlan: () => ({ why: plan.why, parts: plan.parts, apart: [] }),
}))

import { markUnseenTold } from '../../../src/core/org/threads-model.js'
import { noteNames } from '../../../src/core/org/thread-recheck.js'
import { UNSEEN_ANSWER_MS, UNSEEN_OPENINGS, UNSEEN_OPENING_CHARS, UNSEEN_UNTOLD_MS, askFallbackDue, replyOpening, askHolds, batchOf, unseenAskDue, unseenBatchOf, unseenLine, unseenToldMark } from '../../../src/core/org/thread-unseen-ask.js'

const NODE = 'task-orchard'
const RETRY = 10 * 60_000
const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const reply = (n: number, at: number) => ({ id: `tm-00000000000${n}`, at: iso(at), text: `Reply ${n} on the pear trees.`, kind: 'answer' })
const shared = new Set<string>()
const thread = (extra: Record<string, unknown> = {}) => ({ id: 'th-00000000a001', title: 'Prune the pear trees', state: 'answered', messages: [], createdAt: iso(T0), updatedAt: iso(T0), by: 'agent', ...extra }) as never

function batch(n: number, newestAt = T0) {
  plan.why = null
  plan.parts = Array.from({ length: n }, (_x, i) => reply(i + 1, newestAt - (n - 1 - i) * 60_000))
}

/** Never both at one time: an ask, or Walnut's own combine, or neither. */
function oneAtATime(t: never, now: number) {
  const due = !!unseenAskDue(t, NODE, shared, now, RETRY)
  const fallback = askFallbackDue(t, NODE, shared, now)
  expect(due && fallback).toBe(false)
  if (due) expect(askHolds(t, NODE, shared, now)).toBe(true)
  return { due, fallback, holds: askHolds(t, NODE, shared, now) }
}

describe('the batch', () => {
  it('three or more unread replies make a batch; fewer, a refusal, a closed thread, a decision or a task below\'s card make none', () => {
    batch(2)
    expect(unseenBatchOf(thread(), NODE, shared, T0)).toBeNull()
    batch(3)
    expect(unseenBatchOf(thread(), NODE, shared, T0)).toMatchObject({ count: 3, node: NODE, newestAt: iso(T0) })
    expect(unseenBatchOf(thread({ state: 'needs' }), NODE, shared, T0)).toBeNull()
    expect(unseenBatchOf(thread({ closed: { at: iso(T0), why: 'done' } }), NODE, shared, T0)).toBeNull()
    expect(unseenBatchOf(thread({ owner: { task_id: 'task-below', title: 'Below' } }), NODE, shared, T0)).toBeNull()
    plan.why = 'compacted'
    expect(unseenBatchOf(thread(), NODE, shared, T0)).toBeNull()
  })

  it('a batch is named by its newest reply: a reply written anew is a new batch', () => {
    const a = reply(3, T0)
    expect(batchOf(a)).toBe(batchOf({ ...a }))
    expect(batchOf(a)).not.toBe(batchOf({ ...a, text: 'Reply 3, written again.' }))
    expect(batchOf(a)).not.toBe(batchOf({ ...a, at: iso(T0 + 1) }))
  })
})

describe('when it is asked, held and combined', () => {
  it('untold: asked and held while its newest reply is under UNSEEN_UNTOLD_MS old, then combined, never asked', () => {
    batch(3)
    expect(oneAtATime(thread(), T0 + 60_000)).toEqual({ due: true, fallback: false, holds: true })
    expect(oneAtATime(thread(), T0 + UNSEEN_UNTOLD_MS - 1)).toEqual({ due: true, fallback: false, holds: true })
    expect(oneAtATime(thread(), T0 + UNSEEN_UNTOLD_MS)).toEqual({ due: false, fallback: true, holds: false })
  })

  it('told: held, never asked again, for UNSEEN_ANSWER_MS; then combined', () => {
    batch(3)
    const b = unseenBatchOf(thread(), NODE, shared, T0)!
    const told = thread({ unseenTold: unseenToldMark(b, iso(T0 + 60_000), false) })
    expect(oneAtATime(told, T0 + 2 * 60_000)).toEqual({ due: false, fallback: false, holds: true })
    expect(oneAtATime(told, T0 + 60_000 + UNSEEN_ANSWER_MS - 1)).toEqual({ due: false, fallback: false, holds: true })
    expect(oneAtATime(told, T0 + 60_000 + UNSEEN_ANSWER_MS)).toEqual({ due: false, fallback: true, holds: false })
  })

  it('a mark still pending is tried again after the retry gap, only while the node may still answer', () => {
    batch(3)
    const b = unseenBatchOf(thread(), NODE, shared, T0)!
    const pending = thread({ unseenTold: unseenToldMark(b, iso(T0), true) })
    expect(oneAtATime(pending, T0 + RETRY - 1).due).toBe(false)
    expect(oneAtATime(pending, T0 + RETRY).due).toBe(true)
    expect(oneAtATime(pending, T0 + UNSEEN_ANSWER_MS)).toEqual({ due: false, fallback: true, holds: false })
  })

  it('a new batch is asked about once UNSEEN_ANSWER_MS passed since the last ask', () => {
    batch(3)
    const first = unseenBatchOf(thread(), NODE, shared, T0)!
    batch(4, T0 + 5 * 60_000)
    const told = thread({ unseenTold: unseenToldMark(first, iso(T0), false) })
    expect(oneAtATime(told, T0 + 6 * 60_000)).toEqual({ due: false, fallback: false, holds: true })
    expect(oneAtATime(told, T0 + UNSEEN_ANSWER_MS)).toEqual({ due: true, fallback: false, holds: true })
  })
})

describe('the line', () => {
  it('names the thread, the count, the age, how each reply opens and the call', () => {
    batch(3)
    const b = unseenBatchOf(thread(), NODE, shared, T0)!
    expect(unseenLine({ id: 'th-00000000a001', title: 'Prune the pear trees' }, b, '5 minutes ago'))
      .toBe('- th-00000000a001 "Prune the pear trees": 3 replies he has not read, the newest 5 minutes ago: (1) "Reply 1 on the pear trees." (2) "Reply 2 on the pear trees." (3) "Reply 3 on the pear trees.". thread_compact {"thread":"th-00000000a001","keep":"..."}')
  })

  it('many replies: the newest UNSEEN_OPENINGS open, numbered as they stand, each on one line and cut', () => {
    batch(9)
    plan.parts[8] = { ...plan.parts[8]!, text: `Line one\n\nline two ${'x'.repeat(200)}` }
    const line = unseenLine({ id: 'th-00000000a001', title: 'Prune the pear trees' }, unseenBatchOf(thread(), NODE, shared, T0)!, 'now')
    expect(line).toContain(`9 replies he has not read, the newest now; the newest ${UNSEEN_OPENINGS}: (4) "Reply 4`)
    expect(line).not.toContain('(3)')
    expect(line).toContain('(9) "Line one line two xxx')
    expect(replyOpening(`a ${'y'.repeat(300)}`)).toHaveLength(UNSEEN_OPENING_CHARS)
  })
})

describe('the mark and the note', () => {
  it('a retry of the same batch keeps the first ask\'s time, so a send that keeps failing never holds it for good', () => {
    const file = { version: 1, taskId: NODE, threads: [{ id: 'th-00000000a001', unseenTold: { batch: 'b1', at: iso(T0), pending: true } }] } as never
    const again = markUnseenTold(file, new Map([['th-00000000a001', { batch: 'b1', at: iso(T0 + RETRY), pending: true }]]))
    expect((again as { threads: Array<{ unseenTold: unknown }> }).threads[0]!.unseenTold).toEqual({ batch: 'b1', at: iso(T0), pending: true })
    const next = markUnseenTold(file, new Map([['th-00000000a001', { batch: 'b2', at: iso(T0 + RETRY) }]]))
    expect((next as { threads: Array<{ unseenTold: unknown }> }).threads[0]!.unseenTold).toEqual({ batch: 'b2', at: iso(T0 + RETRY) })
  })

  it('an overdue line of the same thread does not stand in for the ask: it stays unmarked for a later pass', () => {
    const t = thread() as unknown as { id: string }
    const due = [{ thread: t, overdue: { why: 'reply', since: iso(T0), dueAt: iso(T0), unanswered: true } }] as never
    const line = { thread: t, reason: 'unseen', fact: {}, text: '- line' } as never
    const named = noteNames(due, [line])
    expect(named.lines).toHaveLength(0)
    expect(named.covered).toHaveLength(0)
    expect(named.shown).toHaveLength(1)
  })
})
