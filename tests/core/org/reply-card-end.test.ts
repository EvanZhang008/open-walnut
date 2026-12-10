/**
 * Which card lines of a turn's end are listed on its reply (src/core/org/reply-card-end.ts
 * acceptedLines): every refusal kind (reply-card-told.ts, classified in LISTED_AFTER, which the
 * compiler holds complete) and every reason a line's words were not written
 * (sessions/status-thread-line.ts LINE_REASONS). A line is listed unless what was refused or left
 * unwritten means it wrote nothing it stands for: `same`, `kept_result`, `picture_lost` and a
 * decision already up, only reworded (ASK_UP), stand. Pure.
 */
import { describe, expect, it } from 'vitest'
import { acceptedLines, LISTED_AFTER, lineStands } from '../../../src/core/org/reply-card-end.js'
import { refusal, type LineRefusal, type RefusalKind } from '../../../src/core/org/reply-card-told.js'
import { ASK_UP } from '../../../src/core/org/reply-card-decision.js'
import { LINE_REASONS, LINE_STANDS, type LineUnwrittenReason } from '../../../src/core/sessions/status-thread-line.js'

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const REASONS = LINE_REASONS.filter((r): r is LineUnwrittenReason => r !== 'written')

describe('acceptedLines', () => {
  it('every refusal kind but unwritten: listed exactly as LISTED_AFTER says, the other thread always', () => {
    const kinds = Object.keys(LISTED_AFTER) as RefusalKind[]
    expect(kinds.length).toBeGreaterThan(15)
    for (const kind of kinds.filter((k) => k !== 'unwritten')) {
      const told: LineRefusal[] = [{ kind, thread: A, key: `${kind}:${A}`, reason: 'x' }]
      expect(acceptedLines([A, B], told), kind).toEqual(LISTED_AFTER[kind] ? [A, B] : [B])
    }
    // The ones that wrote nothing, by name: a line for a thread waiting on his decision among them.
    expect(acceptedLines([A, B], [refusal.waits(A)])).toEqual([B])
    expect(acceptedLines([A, B], [refusal.yielded({ thread: A })])).toEqual([B])
    expect(acceptedLines([A, B], [refusal.newer(A)])).toEqual([B])
  })

  it('an unwritten refusal goes by its reason, and so does an unwritten outcome', () => {
    for (const why of REASONS) {
      const stands = LINE_STANDS.has(why)
      expect(acceptedLines([A, B], [refusal.unwritten(A, why)]), `refusal ${why}`).toEqual(stands ? [A, B] : [B])
      expect(acceptedLines([A, B], [], [{ thread: A, why }]), `outcome ${why}`).toEqual(stands ? [A, B] : [B])
    }
    expect([...LINE_STANDS].sort()).toEqual(['kept_result', 'picture_lost', 'same', 'written'])
  })

  it('a decision already up, only reworded, is listed; a store refusal of another kind is not', () => {
    expect(acceptedLines([A], [refusal.unwritten(A, 'store_refused', ASK_UP)])).toEqual([A])
    expect(acceptedLines([A], [refusal.unwritten(A, 'store_refused', { code: 'same_ask', text: 'the same decision is asked on another thread' })])).toEqual([])
    expect(acceptedLines([A], [], [{ thread: A, why: 'store_refused', store: ASK_UP.code }])).toEqual([A])
    expect(lineStands({ why: 'store_refused', store: 'same_ask' })).toBe(false)
  })

  it('a refusal that names no thread, and ids named twice: each accepted thread once', () => {
    expect(acceptedLines([A, B, A], [refusal.unnamed('th-...'), refusal.turnUnread('2026-12-10T08:00:00.000Z')])).toEqual([A, B])
  })
})
