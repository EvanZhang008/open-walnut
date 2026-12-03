/**
 * A card's badge reads the group its list draws it in, a thread whose task is working included
 * (experiment threads_working_by_task; web/src/components/org/thread-badge.ts, at-work-switch.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { setWorkingByTaskRead } from '../../src/core/org/thread-groups.js'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import type { OrgThread } from '../../web/src/api/org-threads'

const NOW = Date.parse('2026-12-03T12:00:00.000Z')
const handed = { id: 'th-bbbbbbbbbbbb', title: 'Water the beds', state: 'pending', createdAt: new Date(NOW - 9e6).toISOString(), updatedAt: new Date(NOW - 1e6).toISOString(), messages: [], tasks: ['t-1'] } as unknown as OrgThread

afterEach(() => setWorkingByTaskRead(() => false))

describe('the card badge of a thread handed to a task', () => {
  it('reads Working while the task works and Waiting otherwise, with the switch on', () => {
    setWorkingByTaskRead(() => true)
    expect(threadBadge(handed, false, NOW, new Set(['t-1'])).label).toBe('Working')
    expect(threadBadge(handed, false, NOW, new Set()).label).toBe('Waiting')
    expect(threadBadge(handed, false, NOW).label).toBe('Waiting')
  })

  it('reads Waiting with the switch off', () => {
    setWorkingByTaskRead(() => false)
    expect(threadBadge(handed, false, NOW, new Set(['t-1'])).label).toBe('Waiting')
  })
})
