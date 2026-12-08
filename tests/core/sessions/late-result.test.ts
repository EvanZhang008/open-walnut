/**
 * What the server's result handler may do for a turn's result heard late (src/core/sessions/late-result.ts;
 * review round 1 of Part A, S8): never a notice, and no phase move behind a newer end. The phase's
 * own stale-result gate (phase.ts `superseded-turn`) reads only a session this server's runner
 * holds, so it does not stop a host-run session's late result: this does. The real server walks it
 * in tests/e2e/reply-card-late-host.test.ts (S8). Invented data.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-late-result'))

import { lateResultSteps } from '../../../src/core/sessions/late-result.js'
import { noteTurnEnd, resetTurnEnds, SAME_END_MS } from '../../../src/core/sessions/turn-ends.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'

const SID = '5e55104a-0000-4000-8000-0000000a7e04'
const T = Date.parse('2026-12-08T01:47:00.000Z')

beforeEach(() => resetTurnEnds())

describe('a late result: no notice, and no phase move behind a newer end', () => {
  it('heard live: every step, as before', async () => {
    noteTurnEnd(SID, T)
    expect(await lateResultSteps({ timestamp: T - 60_000 }, SID)).toEqual({ phase: true, notify: true, clear: true })
  })

  it('heard late with a newer end known: neither the phase nor a notice', async () => {
    noteTurnEnd(SID, T)
    expect(await lateResultSteps({ late: true, timestamp: T - 12 * 60_000 }, SID)).toEqual({ phase: false, notify: false, clear: false, why: 'newer_end' })
    expect(await lateResultSteps({ late: true, timestamp: T - SAME_END_MS }, SID)).toEqual({ phase: false, notify: false, clear: false, why: 'newer_end' })
  })

  it('heard late with no newer end (it is the newest, or one heard twice): the phase moves, still no notice', async () => {
    expect(await lateResultSteps({ late: true, timestamp: T }, SID)).toEqual({ phase: true, notify: false, clear: false })
    noteTurnEnd(SID, T)
    expect(await lateResultSteps({ late: true, timestamp: T - SAME_END_MS + 1 }, SID)).toEqual({ phase: true, notify: false, clear: false })
    expect(await lateResultSteps({ late: true, timestamp: T }, undefined)).toEqual({ phase: true, notify: false, clear: false })
  })

  it('a late error result clears the session\'s slot only when its record says the process ended (T3: the host\'s next turn may run)', async () => {
    const sid = `${SID.slice(0, -2)}05`
    await createSessionRecord(sid, 'garden-task', 'Garden', '/tmp')
    await updateSessionRecord(sid, { process_status: 'running' })
    expect(await lateResultSteps({ late: true, timestamp: T }, sid)).toEqual({ phase: true, notify: false, clear: false })
    await updateSessionRecord(sid, { process_status: 'idle' })
    expect((await lateResultSteps({ late: true, timestamp: T }, sid)).clear).toBe(false)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    expect((await lateResultSteps({ late: true, timestamp: T }, sid)).clear).toBe(true)
    await updateSessionRecord(sid, { process_status: 'error' })
    expect((await lateResultSteps({ late: true, timestamp: T }, sid)).clear).toBe(true)
  })
})
