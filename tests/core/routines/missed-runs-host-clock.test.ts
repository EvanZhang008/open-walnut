/**
 * A routine whose clock a host holds is judged missed only once that host's runs can have been
 * reported (src/core/routines/missed-runs.ts hostReportsIn).
 *
 * 2026-12-11: the Mac's lid was shut from 03:23Z to 04:49Z. A dark wake at 04:21:46Z ran the
 * missed-run sweep two seconds in, with the link to clouddev down, and judged the 04:00Z slot of
 * a daily reflection missed. clouddev had run it at 04:00:35Z; its report came at 04:49:18Z, after
 * the real wake. The owner's session was told of a missed run that had happened, and the dismiss
 * the notice offered was refused with a 409 ("has no missed run at").
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CronJob } from '../../../src/core/cron/types.js'
import { __resetHostLinkLedgerForTest, noteHostLinkDown, noteHostLinkUp } from '../../../src/providers/host-link-ledger.js'
import { noteHostSignal, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'

const MIN = 60_000
const HOUR = 60 * MIN
const SLOT = Date.UTC(2026, 11, 11, 4, 0, 0)
const DARK_WAKE = Date.UTC(2026, 11, 11, 4, 21, 46)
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

function reflection(over: Partial<CronJob['state']> = {}): CronJob {
  return {
    id: 'mxhost00-0001', name: 'Daily reflection', enabled: true, createdAtMs: SLOT - 30 * 24 * HOUR, updatedAtMs: 0,
    sessionTarget: 'isolated', wakeMode: 'now', payload: { kind: 'agentTurn', message: 'x' },
    schedule: { kind: 'cron', expr: '0 20 * * *', tz: 'America/Los_Angeles' },
    executor: { type: 'session', config: { target: 'lead-task' } },
    ownerTaskId: 'lead-task',
    state: {
      clockHost: 'clouddev',
      expectFromMs: SLOT - 30 * HOUR,
      runLogSinceMs: SLOT - 30 * HOUR,
      runLog: [{ atMs: SLOT - 24 * HOUR + 400, slotMs: SLOT - 24 * HOUR, status: 'ok', durationMs: 400, summary: 'clouddev sent it to session x' }],
      ...over,
    },
  } as CronJob
}

/** The link to clouddev as the Mac saw it that night: up all day, down from the lid close, back at the real wake. */
function linkThatNight(): void {
  noteHostLinkUp('clouddev', SLOT - 12 * HOUR)
  noteHostLinkDown('clouddev', Date.UTC(2026, 11, 11, 3, 23, 50))
}

afterEach(() => {
  __resetHostLinkLedgerForTest()
  resetHostSignalForTest()
  svc.jobs = []
  svc.told = []
})

describe('a host-held clock is judged only once its host can have reported', () => {
  it('the dark wake judges nothing, and after the real wake the late report covers the slot', async () => {
    linkThatNight()
    noteHostSignal(DARK_WAKE)
    const job = reflection()
    svc.jobs = [job]
    vi.useFakeTimers({ now: SWEEP, toFake: ['Date'] })
    try {
      expect(await noticeMissedRunsOnce()).toBe(0)
      expect(svc.told).toEqual([])
      expect(job.state.missedToldMs ?? []).toEqual([])

      // The real wake: the link is back, clouddev sends the run it made at 04:00:35Z.
      const wake = Date.UTC(2026, 11, 11, 4, 49, 12)
      noteHostSignal(wake)
      noteHostLinkUp('clouddev', wake + 6_000)
      job.state.runLog = [{ atMs: SLOT + 707, slotMs: SLOT, status: 'ok', durationMs: 2_957_520, summary: 'clouddev sent it to session x' }, ...job.state.runLog!]
      vi.setSystemTime(wake + HOST_REPORTS_SETTLE_MS + 5 * MIN)
      expect(await noticeMissedRunsOnce()).toBe(0)
      expect(svc.told).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a run the host really missed is still told, once its link has been up a while', async () => {
    noteHostLinkUp('clouddev', SLOT - 12 * HOUR)
    const job = reflection()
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
    linkThatNight()
    noteHostSignal(DARK_WAKE)
    const job = reflection()
    svc.jobs = [job]
    vi.useFakeTimers({ now: SWEEP, toFake: ['Date'] })
    try {
      expect(await noticeMissedRunsOnce()).toBe(0)
      const back = Date.UTC(2026, 11, 11, 4, 49, 18)
      noteHostLinkUp('clouddev', back)
      vi.setSystemTime(back + HOST_REPORTS_SETTLE_MS + MIN)
      expect(await noticeMissedRunsOnce()).toBe(1)
      expect(svc.told).toEqual(['lead-task'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a routine whose clock this server holds is judged as before, whatever any host link does', async () => {
    noteHostSignal(SLOT + 19 * MIN)
    const job = reflection({ clockHost: undefined })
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
    expect(hostReportsIn('clouddev', now)).toBe(false) // never seen up in this process
    noteHostLinkUp('clouddev', now - HOST_REPORTS_SETTLE_MS - 1)
    expect(hostReportsIn('clouddev', now)).toBe(true)
    noteHostSignal(now - MIN)
    expect(hostReportsIn('clouddev', now)).toBe(false) // this machine just woke
  })

  it('is false while the link is down, and for a while after it comes back', () => {
    noteHostLinkUp('clouddev', now - HOUR)
    noteHostLinkDown('clouddev', now - 10 * MIN)
    expect(hostReportsIn('clouddev', now)).toBe(false)
    noteHostLinkUp('clouddev', now - MIN)
    expect(hostReportsIn('clouddev', now)).toBe(false)
    expect(hostReportsIn('clouddev', now - MIN + HOST_REPORTS_SETTLE_MS + 1)).toBe(true)
  })
})
