/**
 * A routine whose clock a host holds is judged missed only once that host's runs can have been
 * reported (src/core/routines/missed-runs.ts hostReportsIn).
 *
 * A sleeping machine can wake briefly and run the missed-run sweep while its link to the host is
 * still down. The host may have run the slot on time, with its report arriving only after the full
 * wake. Judging the slot during the brief wake reports a missed run that did happen, and the
 * dismiss offered by that notice is then refused with a 409 ("has no missed run at").
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CronJob } from '../../../src/core/cron/types.js'
import { __resetHostLinkLedgerForTest, noteHostLinkDown, noteHostLinkUp } from '../../../src/providers/host-link-ledger.js'
import { noteHostSignal, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'

const MIN = 60_000
const HOUR = 60 * MIN
const SLOT = Date.UTC(2030, 0, 15, 12, 0, 0)
const DARK_WAKE = SLOT + 25 * MIN
const SWEEP = DARK_WAKE + 2_000

const svc = vi.hoisted(() => ({ jobs: [] as unknown[], told: [] as unknown[] }))
vi.mock('../../../src/web/routes/cron.js', () => ({
  getCronService: () => ({
    list: async () => svc.jobs,
    markMissed: async (id: string, mark: { told?: number[] }) => {
      const j = (svc.jobs as CronJob[]).find((x) => x.id === id)!
      j.state.missedToldMs = [...(mark.told ?? []), ...(j.state.missedToldMs ?? [])]
      return j
    },
  }),
}))
vi.mock('../../../src/core/routines/trigger-health.js', () => ({
  tellTriggerTeam: async (input: { taskId: string }) => { svc.told.push(input.taskId); return { to: input.taskId } },
}))
vi.mock('../../../src/core/routines/routine-owner.js', () => ({ currentMainTaskId: async () => 'main-task' }))

const { HOST_REPORTS_SETTLE_MS, hostReportsIn, noticeMissedRunsOnce } = await import('../../../src/core/routines/missed-runs.js')

function dailyRoutine(over: Partial<CronJob['state']> = {}): CronJob {
  return {
    id: 'mxhost00-0001', name: 'Daily seed list', enabled: true, createdAtMs: SLOT - 30 * 24 * HOUR, updatedAtMs: 0,
    sessionTarget: 'isolated', wakeMode: 'now', payload: { kind: 'agentTurn', message: 'x' },
    schedule: { kind: 'cron', expr: '0 12 * * *', tz: 'UTC' },
    executor: { type: 'session', config: { target: 'lead-task' } },
    ownerTaskId: 'lead-task',
    state: {
      clockHost: 'box-one',
      expectFromMs: SLOT - 30 * HOUR,
      runLogSinceMs: SLOT - 30 * HOUR,
      runLog: [{ atMs: SLOT - 24 * HOUR + 400, slotMs: SLOT - 24 * HOUR, status: 'ok', durationMs: 400, summary: 'box-one sent it to session x' }],
      ...over,
    },
  } as CronJob
}

/** The host link as a sleeping machine sees it: up for hours, then down from before the slot until the full wake. */
function linkDownOverSlot(): void {
  noteHostLinkUp('box-one', SLOT - 12 * HOUR)
  noteHostLinkDown('box-one', SLOT - 30 * MIN)
}

afterEach(() => {
  __resetHostLinkLedgerForTest()
  resetHostSignalForTest()
  svc.jobs = []
  svc.told = []
})

describe('a host-held clock is judged only once its host can have reported', () => {
  it('the dark wake judges nothing, and after the real wake the late report covers the slot', async () => {
    linkDownOverSlot()
    noteHostSignal(DARK_WAKE)
    const job = dailyRoutine()
    svc.jobs = [job]
    vi.useFakeTimers({ now: SWEEP, toFake: ['Date'] })
    try {
      expect(await noticeMissedRunsOnce()).toBe(0)
      expect(svc.told).toEqual([])
      expect(job.state.missedToldMs ?? []).toEqual([])

      // The real wake: the link is back, and the host sends the run it made at the slot.
      const wake = SLOT + 50 * MIN
      noteHostSignal(wake)
      noteHostLinkUp('box-one', wake + 6_000)
      job.state.runLog = [{ atMs: SLOT + 500, slotMs: SLOT, status: 'ok', durationMs: 3_006_000, summary: 'box-one sent it to session x' }, ...job.state.runLog!]
      vi.setSystemTime(wake + HOST_REPORTS_SETTLE_MS + 5 * MIN)
      expect(await noticeMissedRunsOnce()).toBe(0)
      expect(svc.told).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a run the host really missed is still told, once its link has been up a while', async () => {
    noteHostLinkUp('box-one', SLOT - 12 * HOUR)
    const job = dailyRoutine()
    svc.jobs = [job]
    vi.useFakeTimers({ now: SLOT + 20 * MIN, toFake: ['Date'] })
    try {
      expect(await noticeMissedRunsOnce()).toBe(1)
      expect(svc.told).toEqual(['lead-task'])
      expect(job.state.missedToldMs).toEqual([SLOT])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a deferred slot is not marked told: the sweep after the host is back tells it if it is still missed', async () => {
    linkDownOverSlot()
    noteHostSignal(DARK_WAKE)
    const job = dailyRoutine()
    svc.jobs = [job]
    vi.useFakeTimers({ now: SWEEP, toFake: ['Date'] })
    try {
      expect(await noticeMissedRunsOnce()).toBe(0)
      const back = SLOT + 50 * MIN + 6_000
      noteHostLinkUp('box-one', back)
      vi.setSystemTime(back + HOST_REPORTS_SETTLE_MS + MIN)
      expect(await noticeMissedRunsOnce()).toBe(1)
      expect(svc.told).toEqual(['lead-task'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a routine whose clock this server holds is judged as before, whatever any host link does', async () => {
    noteHostSignal(SLOT + 19 * MIN)
    const job = dailyRoutine({ clockHost: undefined })
    svc.jobs = [job]
    vi.useFakeTimers({ now: SLOT + 20 * MIN, toFake: ['Date'] })
    try {
      expect(await noticeMissedRunsOnce()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('hostReportsIn', () => {
  const now = SLOT + HOUR
  it('is true only for a link up the whole settle window with no wake on this machine', () => {
    expect(hostReportsIn('box-one', now)).toBe(false) // never seen up in this process
    noteHostLinkUp('box-one', now - HOST_REPORTS_SETTLE_MS - 1)
    expect(hostReportsIn('box-one', now)).toBe(true)
    noteHostSignal(now - MIN)
    expect(hostReportsIn('box-one', now)).toBe(false) // this machine just woke
  })

  it('is false while the link is down, and for a while after it comes back', () => {
    noteHostLinkUp('box-one', now - HOUR)
    noteHostLinkDown('box-one', now - 10 * MIN)
    expect(hostReportsIn('box-one', now)).toBe(false)
    noteHostLinkUp('box-one', now - MIN)
    expect(hostReportsIn('box-one', now)).toBe(false)
    expect(hostReportsIn('box-one', now - MIN + HOST_REPORTS_SETTLE_MS + 1)).toBe(true)
  })
})
