/**
 * A send that reached the runner before it stopped delivers nothing once it has stopped.
 *
 * The runner's SESSION_SEND handler awaits before it delivers (the Mac hold's import, an
 * interrupt in flight). A stop in that wait (destroy at a server's stop, destroyAndKill in a test)
 * unsubscribes the runner but did not end the handler already running: it went on to processNext
 * from a runner already stopped. 2026-12-11, cold-resume-cut-hold.test.ts: the "startup and strict
 * Retry" case's Retry send was still in the Mac hold's first import when the case ended, then took
 * the next case's rows ("revertToPending: message missing from store") and that case found none to
 * deliver. The rows of a dropped send stay queued for the next runner (a server's next start
 * drains them).
 *
 * What's real: SessionRunner (init's bus subscription, the SESSION_SEND handler, handleSend).
 * Stood in: the Mac hold (held open until the case lets it go) and processNext (only counted).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-runner-stop-drops-send'))
vi.mock('../../src/providers/session-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/session-manager.js')>()),
  ensureLocalDaemon: async () => {},
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { SessionRunner } from '../../src/providers/claude-code-session.js'
import { resetCache } from '../../src/core/session-message-queue.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import * as macHold from '../../src/core/sessions/mac-resume-hold.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const SID = '10000000-0000-4000-8000-000000000c09'

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  resetLineConsumption()
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await createSessionRecord(SID, 'stop-task', 'test', WALNUT_HOME, { initialProcessStatus: 'stopped' })
})

afterEach(async () => {
  await endKeptWork()
  bus.clear()
  resetLineConsumption()
  resetCache()
  closeDb()
  _resetSessionTrackerForTesting()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 })
})

describe('a send the runner took before it stopped', () => {
  it.each([
    { stops: true, name: 'stopped while the send waited: nothing is delivered' },
    { stops: false, name: 'control: not stopped, the same send is delivered' },
  ])('$name', async ({ stops }) => {
    const runner = new SessionRunner('/bin/true')
    const internals = runner as unknown as { processNext(sid: string): Promise<void>; stoppedSince(takenIn: number, sid: string): boolean }
    const delivered = vi.spyOn(internals, 'processNext').mockResolvedValue(undefined)
    const judged = vi.spyOn(internals, 'stoppedSince')
    let open!: () => void
    let entered!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const inHold = new Promise<void>((r) => { entered = r })
    vi.spyOn(macHold, 'macToolsResumeHeld').mockImplementation(async () => { entered(); await gate; return false })
    runner.init([])
    try {
      bus.emit(EventNames.SESSION_SEND, { sessionId: SID, taskId: 'stop-task', message: '' }, ['session-runner'], { source: 'retry' })
      await inHold
      if (stops) runner.destroyAndKill()
      open()
      // The handler judged the send after its wait: dropped when the runner stopped in it.
      await vi.waitFor(() => expect(judged).toHaveBeenCalled())
      expect(judged.mock.results[0]!.value).toBe(stops)
      if (stops) expect(delivered).not.toHaveBeenCalled()
      else await vi.waitFor(() => expect(delivered).toHaveBeenCalledWith(SID, undefined))
    } finally {
      runner.destroyAndKill()
    }
  })
})
