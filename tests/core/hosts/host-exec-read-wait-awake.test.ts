/**
 * A job read that waits (a resumable poll) dials with its own wait as the time a link on its way back
 * may take (at most what a read may hold), and waits on the host for what is left of it counted in
 * awake time, as the dial counts it: a sleep during the dial takes none of the wait.
 *
 * 2026-12-17 review of the 17:33:46Z fix: the wait was cut by the wall clock's time in the dial, so
 * after an hour's sleep it read 0 and the read answered at once with no wait; and the dial was given
 * the uncapped wait_ms.
 *
 * MACHINE SAFETY: no process, file or network; the host, the dial and the clocks are stand-ins.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ waitBack: [] as number[], waits: [] as unknown[], sleepInDial: 0 }))
const clock = vi.hoisted(() => ({ wall: 0, mono: 0 }))
vi.mock('../../../src/core/hosts/host-exec.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/hosts/host-exec.js')>()),
  callerOf: async () => ({ sid: 'sid-read', taskId: 'task-read', taskTitle: 'Read', host: 'mac-b' }),
  targetHost: async (h: string) => h,
  grantFor: async () => undefined,
  // The machine sleeps while the dial waits for the link: the wall clock jumps, the monotonic one does not.
  dial: async (_host: string, _within: number, _cap: string, _what: string, waitBack: number) => {
    seen.waitBack.push(waitBack)
    clock.wall += seen.sleepInDial
    return {}
  },
  readJob: async (_c: unknown, _h: string, _t: string, params: Record<string, unknown>) => {
    seen.waits.push(params.wait)
    return { ok: true, running: true, output: '', offset: 0, nextOffset: 0 }
  },
  jobAnswer: async (_h: string, jobId: string, reply: Record<string, unknown>) => ({ jobId, ...reply }),
}))

import { readHostJob } from '../../../src/core/hosts/host-exec-jobs.js'
import { HOST_WAIT_MAX_MS } from '../../../src/core/hosts/host-exec.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'

afterEach(() => {
  vi.restoreAllMocks()
  __resetSleepLedgerForTest(null)
  seen.waitBack = []
  seen.waits = []
  seen.sleepInDial = 0
})

function fakeClocks(): void {
  const real = Date.now.bind(Date)
  const base = real()
  clock.wall = 0
  clock.mono = 0
  vi.spyOn(Date, 'now').mockImplementation(() => base + clock.wall + (real() - base))
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => performance.now() + clock.mono })
}

describe('a job read that waits, across a sleep in its dial', () => {
  it('waits on the host what is left of its wait in awake time, not 0 after an hour asleep', async () => {
    fakeClocks()
    seen.sleepInDial = 3_600_000
    await readHostJob({ host: 'devbox', job_id: 'hx-wait-1', wait_ms: 20_000 }, 'sid-read')
    expect(seen.waits).toHaveLength(1)
    expect(seen.waits[0]).toBeGreaterThan(15_000)
    expect(seen.waits[0]).toBeLessThanOrEqual(20_000)
  })

  it('gives its dial its wait, capped at what a read may hold', async () => {
    fakeClocks()
    await readHostJob({ host: 'devbox', job_id: 'hx-wait-2', wait_ms: 20_000 }, 'sid-read')
    await readHostJob({ host: 'devbox', job_id: 'hx-wait-3', wait_ms: 10 * 60_000 }, 'sid-read')
    expect(seen.waitBack).toEqual([20_000, HOST_WAIT_MAX_MS])
  })
})
