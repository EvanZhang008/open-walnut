/**
 * A test run's write is never held on its host for the Mac (core/test-run.ts): the record has no label, so
 * the Mac's replay would make an ordinary one on the user's own Walnut (read 2026-12-28).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-offline-host-test-run-hold'))

import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { ANY_SAMPLES, ASK_SAMPLES, heldPayload } from '../helpers/held-samples.js'
import { JHOME, SID_A, TASK_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

describe("a test run's write on a host whose Mac is away", () => {
  it.each(Object.entries({ ...ANY_SAMPLES, ...ASK_SAMPLES, task_complete: { id: TASK_A } }))('%s is held for a session, and not for a test run', (name, args) => {
    const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-28T19:00:00Z') }, { drains: [...MAC_DRAINS] })
    h.host.configure(jslice())
    const hold = (extra: Record<string, unknown>) => h.host.holdWrite(JHOME, SID_A, 'tools.call', { ...heldPayload(name, args, 'oc-testrunhold_0001'), ...extra })
    expect(hold({ testRun: 'production:gulls' })).toBeNull()
    expect(h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { ...heldPayload(name, args, 'oc-testrunhold_0001'), testRun: 'gulls' })).toBeNull()
    expect(h.journal.records(JHOME)).toEqual([])
    expect(hold({})).toMatchObject({ ok: true, result: { held: true } })
  })
})
