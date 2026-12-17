/**
 * A trigger or routine whose host is out of reach tells its team once per outage
 * (src/core/routines/host-away.ts).
 *
 * 2026-12-17: the "TestFlight from main" trigger ran on a laptop host that went offline at
 * 12-15 00:04Z. Its checks stopped, nothing failed (no host, no report), and for two and a half
 * days nobody heard of it. The guard at the end reads src/core/cron/types.ts: a new field that puts
 * a job on a host has to join JOB_HOST_FIELDS, so this sweep covers it too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import {
  HOST_AWAY_TELL_MS, JOB_HOST_FIELDS, hostAwayNotice, hostAwayOf, jobHostOf, noticeHostAwayOnce,
  type HostAwayClock, type HostAwayDeps,
} from '../../../src/core/routines/host-away.js'
import type { CronJob } from '../../../src/core/cron/types.js'

const MIN = 60_000
const HOUR = 60 * MIN
const DOWN = Date.UTC(2026, 11, 15, 0, 4, 0)
const LAST = DOWN - 2 * MIN
const AWAY = DOWN + HOST_AWAY_TELL_MS + MIN

function trigger(over: Partial<CronJob> = {}, state: Partial<CronJob['state']> = {}): CronJob {
  return {
    id: 'trg-tf-1', name: 'TestFlight from main', enabled: true, createdAtMs: DOWN - 30 * 24 * HOUR, updatedAtMs: 0,
    sessionTarget: 'isolated', wakeMode: 'now', payload: { kind: 'agentTurn', message: 'x' },
    schedule: { kind: 'every', everyMs: 2 * MIN },
    executor: { type: 'session', config: { target: 't-keeper', prompt: 'p' } },
    check: { run: 'sh check.sh', host: 'laptop-b' },
    state: { lastCheck: { atMs: LAST, outcome: 'quiet', durationMs: 100 }, ...state },
    ...over,
  } as CronJob
}

function clockRoutine(over: Partial<CronJob> = {}, state: Partial<CronJob['state']> = {}): CronJob {
  return {
    id: 'rt-nightly', name: 'Nightly reflection', enabled: true, createdAtMs: DOWN - 30 * 24 * HOUR, updatedAtMs: 0,
    sessionTarget: 'isolated', wakeMode: 'now', payload: { kind: 'agentTurn', message: 'x' },
    schedule: { kind: 'cron', expr: '0 4 * * *', tz: 'UTC' },
    executor: { type: 'claude-code', config: {} },
    ownerTaskId: 't-vp',
    state: { clockHost: 'laptop-b', lastRunAtMs: DOWN - 20 * HOUR, ...state },
    ...over,
  } as CronJob
}

/** The link to laptop-b down since DOWN (or the given intervals); this Walnut awake the whole time unless `awake` says less. */
function clock(opts: { down?: Record<string, number>; intervals?: Array<{ start: number; end: number }>; awake?: (from: number, to: number) => number } = {}): HostAwayClock {
  const down = opts.down ?? { 'laptop-b': DOWN }
  return {
    downSince: (h) => down[h],
    downIntervals: (h, from, to) => (down[h] === undefined ? [] : (opts.intervals ?? [{ start: down[h], end: to }]))
      .map((d) => ({ start: Math.max(from, d.start), end: Math.min(to, d.end) })).filter((d) => d.end > d.start),
    awakeBetween: opts.awake ?? ((from, to) => to - from),
  }
}

describe('hostAwayOf', () => {
  it('a trigger whose host is down past the quiet span, with nothing reported since, is away', () => {
    expect(hostAwayOf(trigger(), AWAY, clock())).toEqual({
      host: 'laptop-b', silentSinceMs: LAST, downSinceMs: DOWN, awayMs: AWAY - DOWN, kind: 'trigger',
    })
  })

  it('a laptop host shut for a night is not away: the span is a day', () => {
    expect(HOST_AWAY_TELL_MS).toBe(24 * HOUR)
    expect(hostAwayOf(trigger(), DOWN + 14 * HOUR, clock())).toBeNull()
  })

  it('a link that keeps coming back for moments adds its down time up over the silence', () => {
    // Up for a minute every hour, the checks never reported: 59 of every 60 minutes count.
    const intervals = Array.from({ length: 30 }, (_, i) => ({ start: DOWN + i * HOUR, end: DOWN + (i + 1) * HOUR - MIN }))
    const flapping = clock({ down: { 'laptop-b': DOWN + 29 * HOUR }, intervals })
    expect(hostAwayOf(trigger(), DOWN + 30 * HOUR, flapping)).toMatchObject({ silentSinceMs: LAST, awayMs: 30 * 59 * MIN })
  })

  it('within the quiet span, or with the host up, it is not away', () => {
    expect(hostAwayOf(trigger(), DOWN + HOST_AWAY_TELL_MS - MIN, clock())).toBeNull()
    expect(hostAwayOf(trigger(), AWAY, clock({ down: {} }))).toBeNull()
  })

  it('time this machine slept or no server ran does not count as the host away', () => {
    // Asleep for all but 2 hours of the outage.
    expect(hostAwayOf(trigger(), AWAY, clock({ awake: () => 2 * HOUR }))).toBeNull()
  })

  it('one that reported lately, a paused one, or one this server runs is not away', () => {
    expect(hostAwayOf(trigger({}, { lastCheck: { atMs: AWAY - HOUR, outcome: 'quiet', durationMs: 1 } }), AWAY, clock())).toBeNull()
    // A trigger's lastRunAtMs is this server's own (a Run now): it is no report from the host.
    expect(hostAwayOf(trigger({}, { lastRunAtMs: AWAY - HOUR }), AWAY, clock())).toMatchObject({ silentSinceMs: LAST })
    expect(hostAwayOf(trigger({ enabled: false }), AWAY, clock())).toBeNull()
    expect(hostAwayOf(trigger({ check: undefined }), AWAY, clock())).toBeNull()
    expect(hostAwayOf(trigger({ check: { run: 'x', host: '__local__' } }), AWAY, clock({ down: { __local__: DOWN } }))).toBeNull()
  })

  it('a clock routine a host holds is away once a run came due while the host was', () => {
    // 04:00Z on 12-15 came due 4 hours into the outage.
    expect(hostAwayOf(clockRoutine(), AWAY, clock())).toMatchObject({ host: 'laptop-b', kind: 'routine', silentSinceMs: DOWN - 20 * HOUR })
    // A weekly routine (Fridays 04:00Z) that ran right before the link dropped: its next run is days away.
    const weekly = clockRoutine({ schedule: { kind: 'cron', expr: '0 4 * * 5', tz: 'UTC' } } as Partial<CronJob>, { lastRunAtMs: DOWN - MIN })
    expect(hostAwayOf(weekly, AWAY, clock())).toBeNull()
  })
})

describe('replay: the 12-15 TestFlight trigger, from its real record', () => {
  // trigger_list mwufsh1x-d2e7 and the production link ledger, read 2026-12-17.
  const lastCheck = 1797292955647 // 2026-12-15T00:02:35.647Z
  const linkDown = 1797293057820 // the ledger's open interval for the laptop host
  const real = () => trigger({ id: 'mwufsh1x-d2e7', check: { run: 'bash check.sh', host: 'laptop-b' } }, { lastCheck: { atMs: lastCheck, outcome: 'quiet', durationMs: 779 } })
  const ledger = clock({ down: { 'laptop-b': linkDown } })

  it('was not told in its first day, and was told a day after the link dropped', () => {
    expect(hostAwayOf(real(), linkDown + 20 * HOUR, ledger)).toBeNull()
    expect(hostAwayOf(real(), linkDown + HOST_AWAY_TELL_MS + 5 * MIN, ledger)).toMatchObject({ host: 'laptop-b', silentSinceMs: lastCheck })
  })

  it('on 12-17, when another task found it, it is away', () => {
    expect(hostAwayOf(real(), Date.UTC(2026, 11, 17, 10, 30), ledger)).not.toBeNull()
  })
})

describe('hostAwayNotice', () => {
  const away = () => hostAwayOf(trigger(), AWAY, clock())!

  it('tells the owner which host, since when, and how to keep it working', () => {
    const text = hostAwayNotice(trigger(), away(), { kind: 'owner' })
    expect(text).toContain('The trigger "TestFlight from main" (trg-tf-1) has reported no check since')
    expect(text).toContain('may still be running it')
    expect(text).toContain('laptop-b')
    expect(text).toContain(new Date(DOWN).toISOString())
    expect(text).toContain(new Date(LAST).toISOString())
    expect(text).toContain('first task of its owner chain')
    expect(text).toContain(`trigger_pause '{"id":"trg-tf-1"}'`)
  })

  it('tells a lead whose task it is and why the lead hears it', () => {
    const text = hostAwayNotice(trigger(), away(), { kind: 'lead', owner: { id: 't-keeper', title: 'Release Automation', phase: 'WAITING', status: 'in_progress' } as never })
    expect(text).toContain('The trigger of task "Release Automation" (t-keeper)')
    expect(text).toContain('cannot be reached')
  })
})

function deps(jobs: CronJob[], opts: { now: number; reached?: (taskId: string) => boolean; settled?: boolean; down?: Record<string, number> }) {
  const told: Array<{ taskId: string; jobId: string }> = []
  let file: Record<string, number> = {}
  const d: HostAwayDeps & { told: typeof told; at: { now: number }; file: () => Record<string, number>; down: Record<string, number> } = {
    told,
    at: { now: opts.now },
    down: opts.down ?? { 'laptop-b': DOWN },
    file: () => file,
    jobs: async () => jobs,
    clock: {
      downSince: (h) => d.down[h],
      downIntervals: (h, from, to) => (d.down[h] === undefined ? [] : [{ start: Math.max(from, d.down[h]), end: to }]),
      awakeBetween: (from, to) => to - from,
    },
    settled: () => opts.settled ?? true,
    tellTeam: vi.fn(async ({ taskId, job }) => {
      told.push({ taskId, jobId: job.id })
      return opts.reached ? opts.reached(taskId) : true
    }),
    mainTaskId: async () => 'main-ceo',
    readTold: async () => ({ ...file }),
    writeTold: async (t) => { file = { ...t } },
    now: () => d.at.now,
  }
  return d
}

describe('noticeHostAwayOnce', () => {
  it('tells the owner once per outage, kept across a restart', async () => {
    const d = deps([trigger({ ownerTaskId: 't-keeper' })], { now: AWAY })
    expect(await noticeHostAwayOnce(d)).toBe(1)
    expect(d.told).toEqual([{ taskId: 't-keeper', jobId: 'trg-tf-1' }])
    expect(d.file()).toEqual({ 'trg-tf-1': LAST })
    // Later sweeps, a restart included (the record is read from disk each pass), tell nothing more.
    d.at.now = AWAY + 24 * HOUR
    expect(await noticeHostAwayOnce(d)).toBe(0)
    expect(d.told).toHaveLength(1)
  })

  it('a new silence after the trigger reported again is told again', async () => {
    const j = trigger({ ownerTaskId: 't-keeper' })
    const d = deps([j], { now: AWAY })
    await noticeHostAwayOnce(d)
    // Back up: it reports, and the record is dropped.
    d.down = {}
    const back = AWAY + HOUR
    j.state.lastCheck = { atMs: back, outcome: 'quiet', durationMs: 1 }
    d.at.now = back + MIN
    expect(await noticeHostAwayOnce(d)).toBe(0)
    expect(d.file()).toEqual({})
    // Down again right after, for over a day.
    d.down = { 'laptop-b': back + MIN }
    d.at.now = back + MIN + HOST_AWAY_TELL_MS + MIN
    expect(await noticeHostAwayOnce(d)).toBe(1)
    expect(d.told).toHaveLength(2)
  })

  it('the record is written before anyone is told: a notice that throws is not told again', async () => {
    const d = deps([trigger({ ownerTaskId: 't-keeper' })], { now: AWAY })
    d.tellTeam = vi.fn(async () => { throw new Error('session store unreadable') })
    await expect(noticeHostAwayOnce(d)).rejects.toThrow('unreadable')
    expect(d.file()).toEqual({ 'trg-tf-1': LAST })
    d.tellTeam = vi.fn(async () => true)
    expect(await noticeHostAwayOnce(d)).toBe(0)
    expect(d.tellTeam).not.toHaveBeenCalled()
  })

  it('walks the owner chain until one is reached: the owner, the task it wakes, then Main', async () => {
    const d = deps([trigger({ ownerTaskId: 't-lead' })], { now: AWAY, reached: (t) => t === 'main-ceo' })
    expect(await noticeHostAwayOnce(d)).toBe(1)
    expect(d.told.map((t) => t.taskId)).toEqual(['t-lead', 't-keeper', 'main-ceo'])
  })

  it('judges nothing right after this machine woke or a server started', async () => {
    const d = deps([trigger()], { now: AWAY, settled: false })
    expect(await noticeHostAwayOnce(d)).toBe(0)
    expect(d.told).toEqual([])
  })

  it('a trigger and a clock routine on the same away host are each told', async () => {
    const d = deps([trigger(), clockRoutine()], { now: AWAY })
    expect(await noticeHostAwayOnce(d)).toBe(2)
    expect(d.told.map((t) => t.jobId).sort()).toEqual(['rt-nightly', 'trg-tf-1'])
  })
})

describe('guard: every field that puts a job on a host is covered', () => {
  it('JOB_HOST_FIELDS names every host field of CronJob and its state, and jobHostOf reads each', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/core/cron/types.ts'), 'utf8')
    // Property declarations whose name says host (`host:`, `clockHost?:`, ...).
    const found = [...src.matchAll(/^\s+([A-Za-z_]*[Hh]ost[A-Za-z_]*)\??\s*:/gm)].map((m) => m[1]).sort()
    const listed = JOB_HOST_FIELDS.map((f) => f.split('.').pop()!).sort()
    expect(found, 'a new host field in cron/types.ts: add it to JOB_HOST_FIELDS and jobHostOf (host-away.ts)').toEqual(listed)
    expect(jobHostOf({ check: { run: 'x', host: 'h1' }, state: {} } as CronJob)).toBe('h1')
    expect(jobHostOf({ state: { clockHost: 'h2' } } as CronJob)).toBe('h2')
    expect(jobHostOf({ state: {} } as CronJob)).toBeUndefined()
  })
})
