/**
 * A jump that names the task below whose record it is for lands on that record
 * (web/src/components/org/thread-focus.ts recordAsked, FocusAt.owner).
 *
 * A thread moved down to a task below keeps a closed pointer here with the same id, and its record
 * there comes up here too; the node's own records come first in a read. 2026-12-19 a review found the
 * cards' Tree row of that thread picking the pointer: in the flat layout the jump opened Closed, and a
 * live card folded elsewhere was never brought up. A jump with an owner takes that task's record; a
 * jump without one picks as before. Made-up records only.
 */
import { describe, it, expect } from 'vitest'
import { recordAsked } from '../../web/src/components/org/thread-focus'

const pointer = { id: 'th-aaaaaa000001', closed: { how: 'dropped' } }
const live = { id: 'th-aaaaaa000001', owner: { task_id: 'task-paper', title: 'Paper supply' } }
const other = { id: 'th-aaaaaa000002' }
const read = [pointer, other, live]

describe('recordAsked: the record a jump is for', () => {
  it('with an owner: that task\'s record, never the pointer here with the same id', () => {
    expect(recordAsked(read, 'th-aaaaaa000001', { owner: 'task-paper' })).toBe(live)
  })
  it('without an owner: the first record with the id, as before', () => {
    expect(recordAsked(read, 'th-aaaaaa000001', {})).toBe(pointer)
    expect(recordAsked(read, 'th-aaaaaa000002', { no: 3 })).toBe(other)
  })
  it('an owner the read does not hold: none, so the ask waits for a read that has it', () => {
    expect(recordAsked(read, 'th-aaaaaa000001', { owner: 'task-other' })).toBeUndefined()
  })
})
