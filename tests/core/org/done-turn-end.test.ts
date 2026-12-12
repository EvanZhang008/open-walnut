/**
 * A late Done check verdict of `handed` takes the line's words and state off the card again, back to
 * what it held before that line, only while the card still holds what the line wrote (review r1 of the
 * holding-words fix, B1: the turn's end waits at most DONE_TURN_WAIT_MS, inside the card write queue's
 * hold, so a late verdict is undone instead of waited for).
 */
import { describe, it, expect } from 'vitest'
import { lateUndos } from '../../../src/core/org/done-turn-end.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const ID = 'th-00000000e1'
const thread = (over: Partial<OrgThread>): OrgThread => ({ id: ID, title: 'Compost bins', state: 'working', messages: [], ...over } as OrgThread)
const file = (t: OrgThread): ThreadsFile => ({ taskId: 'orchard-undo', threads: [t] } as unknown as ThreadsFile)

describe('the undo of a line written before its late verdict', () => {
  it('a move into answered with new words: both come off, back to the card before the line', () => {
    const before = thread({ reply: 'Measuring the corner plot.', replyAt: '2026-12-12T09:00:00.000Z' })
    const after = thread({ state: 'answered', reply: 'The bins now sit with the allotment committee.', replyAt: '2026-12-12T10:00:00.000Z', lineState: '2026-12-12T10:00:00.000Z' })
    const undo = lateUndos(new Set([ID]), file(before), file(after)).get(ID)
    expect(undo?.before).toEqual({ state: 'working', reply: 'Measuring the corner plot.', replyAt: '2026-12-12T09:00:00.000Z', lineState: undefined })
    expect(undo?.after).toEqual({ state: 'answered', reply: 'The bins now sit with the allotment committee.', replyAt: '2026-12-12T10:00:00.000Z', lineState: '2026-12-12T10:00:00.000Z' })
  })

  it('a line that wrote no words and no answered state, a thread not late, or one closed by the write: nothing to undo', () => {
    const before = thread({ reply: 'Measuring the corner plot.' })
    expect(lateUndos(new Set([ID]), file(before), file(thread({ reply: 'Measuring the corner plot.', latest: 'still measuring' } as Partial<OrgThread>))).size).toBe(0)
    expect(lateUndos(new Set(), file(before), file(thread({ state: 'answered', reply: 'x' }))).size).toBe(0)
    expect(lateUndos(new Set([ID]), file(before), file(thread({ state: 'answered', reply: 'x', closed: { at: '2026-12-12T10:00:00.000Z' } } as Partial<OrgThread>))).size).toBe(0)
  })
})
