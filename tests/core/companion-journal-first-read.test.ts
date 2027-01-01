/**
 * The Mac's first read of the companion's journal, which tells the companion what the Mac takes
 * (src/core/companion-journal.ts): one that broke off is asked for again at the next sweep, also with no
 * record waiting. 2027-01-01: it broke off while the Mac's server was starting, nobody asked again, and every
 * write of the next time away went the older way.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-first-read', { CLOUD_MODE: true }))

const asked: string[] = []
vi.mock('../../src/web/routes/v1-control-relay.js', () => ({
  callPrimaryControl: async (action: string) => { asked.push(action); return { ok: true, result: {} } },
}))
let connected: (() => void) | undefined
vi.mock('../../src/web/ws/bridge-registry.js', () => ({
  addPrimaryBridgeConnectedHandler: (fn: () => void) => { connected = fn; return () => {} },
  addPrimaryBridgeActivityHandler: () => () => {},
}))

import { JOURNAL_DUE_SWEEP_MS, drainCompanionJournal, macDrains, startCompanionJournalDue } from '../../src/core/companion-journal.js'

afterEach(() => { vi.useRealTimers() })

it('a first read that broke off is asked for again at each sweep until the Mac read the journal', async () => {
  vi.useFakeTimers()
  const due = startCompanionJournalDue()
  try {
    await vi.waitFor(() => expect(connected).toBeDefined())
    await vi.advanceTimersByTimeAsync(JOURNAL_DUE_SWEEP_MS)
    expect(asked).toEqual([]) // never connected: nothing is owed
    connected!()
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(JOURNAL_DUE_SWEEP_MS)
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    expect((await drainCompanionJournal(['task-create'])).ok).toBe(true)
    expect(macDrains('task-create')).toBe(true)
    await vi.advanceTimersByTimeAsync(3 * JOURNAL_DUE_SWEEP_MS)
    expect(asked).toHaveLength(2)
  } finally { due.stop() }
})
