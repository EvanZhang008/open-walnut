/**
 * A host's stop that left an old CLI's processes running (they were not proven the session's own) is
 * said once in the leader's log and in the answer of the restart that asked for it
 * (core/sessions/stop-leftovers.ts, remote-session-manager.ts stop, session-lifecycle.ts restartSession).
 */
import { describe, expect, it } from 'vitest'
import { leftoverOfStopAnswer, noteStopLeftover, stopLeftoverLine, takeStopLeftover } from '../../../src/core/sessions/stop-leftovers.js'

describe('stop leftovers', () => {
  it('reads the stop answer that left processes, and only that one', () => {
    expect(leftoverOfStopAnswer({ ok: true, stopped: true, noop: true, reason: 'leftover_group_not_proven', detail: 'pgid_file_mismatch', leftoverPids: [501, 'x'] }))
      .toEqual({ reason: 'leftover_group_not_proven', detail: 'pgid_file_mismatch', pids: [501] })
    expect(leftoverOfStopAnswer({ ok: true, stopped: true, reason: 'leftover_group_ended', endedPids: [501] })).toBeNull()
    expect(leftoverOfStopAnswer({ ok: true, stopped: true, noop: true, reason: 'already_exited' })).toBeNull()
  })

  it('a restart takes the note of the stop it asked for, once; an older note is not its', () => {
    noteStopLeftover('s1', { reason: 'leftover_group_not_proven', pids: [501] }, 1_000)
    expect(takeStopLeftover('s1', 2_000, 2_000)).toBeNull()
    noteStopLeftover('s1', { reason: 'leftover_group_not_proven', pids: [501] }, 3_000)
    expect(takeStopLeftover('s1', 2_000, 3_500)).toMatchObject({ pids: [501] })
    expect(takeStopLeftover('s1', 2_000, 3_500)).toBeNull()
  })

  it('says it in one plain line naming the pids', () => {
    expect(stopLeftoverLine({ reason: 'leftover_group_not_proven', pids: [501] })).toBe('The old CLI was gone, but one process it started is still running (pid 501): the host could not prove it this session\'s own, so it left it alone')
    expect(stopLeftoverLine({ reason: 'leftover_group_not_proven', pids: [501, 502] })).toContain('2 processes it started are still running (pid 501, 502)')
  })

  it('says a proven group that outlived its signals was signalled, not left alone', () => {
    const line = stopLeftoverLine({ reason: 'leftover_group_survived', pids: [501] })
    expect(line).toContain('signalled it to stop, but it did not exit in time')
    expect(line).not.toContain('left it alone')
  })
})
