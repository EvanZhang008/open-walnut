/**
 * The thread reminder never starts on an ephemeral server, by its own check (thread-recheck.ts
 * startThreadRecheck), not only by where the server starts it.
 *
 * 2026-12-17: the header said "never on an ephemeral server", and nothing in the file held it: the
 * start sat inside the server's block for a server that is not ephemeral. On a copy of real data a
 * copied node's session is the real one's id, so one pass there would start turns in real sessions.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('thread-recheck-ephemeral', { IS_EPHEMERAL: true }))
import { startThreadRecheck } from '../../../src/core/org/thread-recheck.js'

afterEach(() => { vi.restoreAllMocks(); delete process.env.WALNUT_THREAD_RECHECK })

describe('the thread reminder on an ephemeral server', () => {
  it('starts no clock, whatever the environment asks', () => {
    const clocks = [vi.spyOn(globalThis, 'setInterval'), vi.spyOn(globalThis, 'setTimeout')]
    for (const env of [undefined, '1', 'count']) {
      if (env === undefined) delete process.env.WALNUT_THREAD_RECHECK
      else process.env.WALNUT_THREAD_RECHECK = env
      startThreadRecheck().stop()
    }
    for (const clock of clocks) expect(clock).not.toHaveBeenCalled()
  })
})
