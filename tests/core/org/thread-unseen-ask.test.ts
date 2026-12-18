/**
 * The clock of "the agent decides first" (src/core/org/thread-unseen-ask.ts): when a batch of unread
 * replies is asked about, and that Walnut's own Compact leaves it to the node however long it waits
 * (2026-12-18: the timed fallback that combined it after 15 or 30 minutes was removed; the guard
 * below fails if it comes back). Which replies make a batch is Compact's own rule (compactPlan),
 * stood in here so each case names its batch; tests/e2e/thread-unseen-ask.test.ts runs the real one.
 * Invented data.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const plan = vi.hoisted(() => ({ parts: [] as Array<{ id: string; at: string; text: string; kind: string }>, why: null as string | null }))
vi.mock('../../../src/core/org/thread-compact.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/org/thread-compact.js')>()),
  compactPlan: () => ({ why: plan.why, parts: plan.parts, apart: [] }),
}))

import { markUnseenTold } from '../../../src/core/org/threads-model.js'
import { noteNames } from '../../../src/core/org/thread-recheck.js'
import * as unseenAsk from '../../../src/core/org/thread-unseen-ask.js'
import { UNSEEN_ANSWER_MS, UNSEEN_HEAD, UNSEEN_OPENINGS, UNSEEN_OPENING_CHARS, replyOpening, askHolds, batchOf, unseenAskDue, unseenBatchOf, unseenLine, unseenToldMark } from '../../../src/core/org/thread-unseen-ask.js'

const NODE = 'task-orchard'
const RETRY = 10 * 60_000
const HOUR = 3_600_000
const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const reply = (n: number, at: number) => ({ id: `tm-00000000000${n}`, at: iso(at), text: `Reply ${n} on the pear trees.`, kind: 'answer' })
const shared = new Set<string>()
const thread = (extra: Record<string, unknown> = {}) => ({ id: 'th-00000000a001', title: 'Prune the pear trees', state: 'answered', messages: [], createdAt: iso(T0), updatedAt: iso(T0), by: 'agent', ...extra }) as never

function batch(n: number, newestAt = T0) {
  plan.why = null
  plan.parts = Array.from({ length: n }, (_x, i) => reply(i + 1, newestAt - (n - 1 - i) * 60_000))
}

/** Whether the node is asked now, and whether Walnut's own Compact leaves the batch alone. */
function at(t: never, now: number) {
  return { due: !!unseenAskDue(t, NODE, shared, now, RETRY), holds: askHolds(t, NODE, shared, now) }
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

describe('when it is asked, and that Walnut never combines it by itself', () => {
  it('untold: asked on the first pass that finds the node between turns, however old the batch, and held', () => {
    batch(3)
    expect(at(thread(), T0 + 60_000)).toEqual({ due: true, holds: true })
    // A node in a turn for hours is still asked once it is between turns: no fallback took the batch meanwhile.
    expect(at(thread(), T0 + 30 * 60_000)).toEqual({ due: true, holds: true })
    expect(at(thread(), T0 + 5 * HOUR)).toEqual({ due: true, holds: true })
  })

  it('told: never asked again, and held for good with no answer', () => {
    batch(3)
    const b = unseenBatchOf(thread(), NODE, shared, T0)!
    const told = thread({ unseenTold: unseenToldMark(b, iso(T0 + 60_000), false) })
    expect(at(told, T0 + 2 * 60_000)).toEqual({ due: false, holds: true })
    expect(at(told, T0 + 60_000 + UNSEEN_ANSWER_MS)).toEqual({ due: false, holds: true })
    expect(at(told, T0 + 7 * 24 * HOUR)).toEqual({ due: false, holds: true })
  })

  it('a mark still pending is tried again after the retry gap while it is young, then left as it is', () => {
    batch(3)
    const b = unseenBatchOf(thread(), NODE, shared, T0)!
    const pending = thread({ unseenTold: unseenToldMark(b, iso(T0), true) })
    expect(at(pending, T0 + RETRY - 1).due).toBe(false)
    expect(at(pending, T0 + RETRY).due).toBe(true)
    expect(at(pending, T0 + UNSEEN_ANSWER_MS)).toEqual({ due: false, holds: true })
    expect(at(pending, T0 + 2 * HOUR)).toEqual({ due: false, holds: true })
  })

  it('a new batch is asked about once UNSEEN_ANSWER_MS passed since the last ask', () => {
    batch(3)
    const first = unseenBatchOf(thread(), NODE, shared, T0)!
    batch(4, T0 + 5 * 60_000)
    const told = thread({ unseenTold: unseenToldMark(first, iso(T0), false) })
    expect(at(told, T0 + 6 * 60_000)).toEqual({ due: false, holds: true })
    expect(at(told, T0 + UNSEEN_ANSWER_MS)).toEqual({ due: true, holds: true })
  })

  it('no batch, nothing held: a thread the node does not decide on is Compact\'s as before', () => {
    batch(2)
    expect(at(thread(), T0 + HOUR)).toEqual({ due: false, holds: false })
  })
})

// Guard (2026-12-18): with no answer, Walnut does nothing by itself. A timed fallback that combines the
// replies (an export that says when the wait is over, a pass that asks Compact's own run for an
// undecided batch, a note that promises it) fails here.
describe('no timed fallback combines the replies', () => {
  it('the rule exports no fallback clock', () => {
    const names = Object.keys(unseenAsk)
    expect(names.filter((n) => /fallback|untold/i.test(n)), 'a timed fallback is back in thread-unseen-ask.ts').toEqual([])
  })

  it('the reminder pass never hands a batch to Compact by itself', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../../../src/core/org/thread-recheck.ts'), 'utf8')
    expect(src, 'thread-recheck.ts asks Compact\'s own run for a batch its node did not decide on').not.toMatch(/compactSoon|compactNode|runCompactSoon|thread-compact-auto/)
  })

  it('the note tells the node its replies stay as they are', () => {
    expect(UNSEEN_HEAD).toContain('With no answer they stay as they are.')
    expect(UNSEEN_HEAD).not.toMatch(/combines them itself|\d+ minutes/)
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
