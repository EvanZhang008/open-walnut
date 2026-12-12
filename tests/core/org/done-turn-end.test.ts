/**
 * A late Done check verdict of `handed` takes the line's words and state off the card again, back to
 * what it held before that line, only while the card still holds what the line wrote (review r1 of the
 * holding-words fix, B1: the turn's end waits at most DONE_TURN_WAIT_MS, inside the card write queue's
 * hold, so a late verdict is undone instead of waited for).
 */
import { describe, it, expect } from 'vitest'
import { lateUndos } from '../../../src/core/org/done-turn-end.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const ID = 'th-00000000e1'
const thread = (over: Partial<OrgThread>): OrgThread => ({ id: ID, title: 'Compost bins', state: 'working', messages: [], ...over } as OrgThread)
// The line's own write: the thread just before it and just after it (threads-store.ts OwnWritesOut.made).
const made = (before: OrgThread, after: OrgThread) => new Map([[ID, { before, after }]])

describe('the undo of a line written before its late verdict', () => {
  it('a move into answered with new words: both come off, back to the card before the line', () => {
    const before = thread({ reply: 'Measuring the corner plot.', replyAt: '2026-12-12T09:00:00.000Z' })
    const after = thread({ state: 'answered', reply: 'The bins now sit with the allotment committee.', replyAt: '2026-12-12T10:00:00.000Z', lineState: '2026-12-12T10:00:00.000Z' })
    const undo = lateUndos(new Set([ID]), made(before, after)).get(ID)
    expect(undo?.before).toEqual({ state: 'working', reply: 'Measuring the corner plot.', replyAt: '2026-12-12T09:00:00.000Z', lineState: undefined })
    expect(undo?.after).toEqual({ state: 'answered', reply: 'The bins now sit with the allotment committee.', replyAt: '2026-12-12T10:00:00.000Z', lineState: '2026-12-12T10:00:00.000Z' })
  })

  it('a line that wrote no words and no answered state, a thread not late, or one closed by the write: nothing to undo', () => {
    const before = thread({ reply: 'Measuring the corner plot.' })
    expect(lateUndos(new Set([ID]), made(before, thread({ reply: 'Measuring the corner plot.', latest: 'still measuring' } as Partial<OrgThread>))).size).toBe(0)
    expect(lateUndos(new Set(), made(before, thread({ state: 'answered', reply: 'x' }))).size).toBe(0)
    expect(lateUndos(new Set([ID]), made(before, thread({ state: 'answered', reply: 'x', closed: { at: '2026-12-12T10:00:00.000Z' } } as Partial<OrgThread>))).size).toBe(0)
  })

  it('built from the line\'s own write, never from reads around the whole turn: his words written just before it stay, and the latest line it cleared comes back (review r2 of the fix, m3)', () => {
    // He wrote the description just before the line's own write (inside the turn's write): that is the card before the line.
    const his = thread({ reply: 'He moved the bins to the north fence.', replyAt: '2026-12-12T09:30:00.000Z', reply_by: 'human', latest: 'measuring the north fence', latest_at: '2026-12-12T09:31:00.000Z' } as Partial<OrgThread>)
    const after = thread({ state: 'answered', reply: 'The bins now sit with the allotment committee.', replyAt: '2026-12-12T10:00:00.000Z', reply_by: 'node:orchard-undo' } as Partial<OrgThread>)
    const undo = lateUndos(new Set([ID]), made(his, after)).get(ID)
    expect(undo?.before).toEqual({ state: 'working', reply: 'He moved the bins to the north fence.', replyAt: '2026-12-12T09:30:00.000Z', reply_by: 'human', latest: 'measuring the north fence', latest_at: '2026-12-12T09:31:00.000Z' })
    // No own write of the line known (it wrote nothing there): nothing to undo.
    expect(lateUndos(new Set([ID]), new Map()).size).toBe(0)
  })
})
