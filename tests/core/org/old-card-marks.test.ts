/**
 * The marks the removed card reads left in stored data (2026-12-27): a thread, a letter and the check file
 * an older version wrote open as before, without the mark, and nothing else of them moves. Invented data.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-old-card-marks'))

import { normalizeLetterRecord } from '../../../src/core/human-inbox/normalize.js'
import { normalizeAudit } from '../../../src/core/org/thread-audit-store.js'
import { withoutOwnMarks } from '../../../src/core/org/thread-own-marks.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-01T08:00:00.000Z'

describe('data with the marks of the removed card reads', () => {
  it('a thread opens with every other field as it was', () => {
    const thread = {
      id: 'th-0000000000a1', title: 'Which hinge oil', state: 'needs', needs: 'decide', summary: 'Pick the oil for the gate.',
      createdAt: AT, updatedAt: AT, by: 'task:bed-a', messages: [{ id: 'tm-000000000001', at: AT, text: 'Fix the gate', via: 'chat' }],
    }
    const marks = { fullTold: { count: 2, sigs: ['ab12'], gaps: ['cut'], at: AT }, askRead: { sig: 'ab12', ask: true, at: AT } }
    const clean = normalizeThreads({ threads: [thread] }, 'bed-a').threads
    expect(clean).toHaveLength(1)
    expect(clean[0]).toMatchObject({ id: thread.id, summary: thread.summary, state: 'needs' })
    expect(normalizeThreads({ threads: [{ ...thread, ...marks }] }, 'bed-a').threads).toEqual(clean)
    // A card in the database is read as it was written: a thread read drops the marks instead.
    expect(withoutOwnMarks({ threads: [{ ...thread, ...marks }] })).toEqual({ threads: [thread] })
  })

  it('a letter opens with every other field as it was', () => {
    const letter = {
      id: 'lt-0123456789-ab12', subject: 'Which hinge oil', type: 'action_required', bodyFormat: 'markdown', textPreview: 'Pick one',
      sender: { kind: 'task', taskId: 'bed-a' }, createdAt: Date.parse(AT), read: false, thread: [],
    }
    const clean = normalizeLetterRecord(letter)
    expect(clean?.subject).toBe(letter.subject)
    expect(normalizeLetterRecord({ ...letter, askRead: { sig: 'ab12', ask: false, at: AT } })).toEqual(clean)
  })

  it('the check file opens with the kept pairs of its node', () => {
    const judged = { 'th-0000000000a1|th-0000000000a2': { sig: 's1', at: AT, same: false } }
    const clean = normalizeAudit({ version: 1, nodes: { 'bed-a': { judged } }, days: {} })
    expect(normalizeAudit({ version: 1, nodes: { 'bed-a': { judged, whole: { x: { sig: 's', at: AT } }, told: [{ at: AT }] } }, days: {} })).toEqual(clean)
    expect(Object.keys(clean.nodes)).toEqual(['bed-a'])
  })
})
