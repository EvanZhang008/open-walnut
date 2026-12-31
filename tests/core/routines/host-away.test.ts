/**
 * A trigger or routine whose host is out of reach tells its team once per outage
 * (src/core/routines/host-away.ts).
 *
 * When a host goes offline, the checks it runs stop and nothing fails (no host, no report), so
 * without a notice the silence goes unseen.
 * The guard at the end reads src/core/cron/types.ts: a new field that puts
 * a job on a host has to join JOB_HOST_FIELDS, so this sweep covers it too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import {
  HOST_AWAY_TELL_MS, JOB_HOST_FIELDS, POD_ASLEEP_GRACE_MS, STAYS_ON_TELL_MS, hostAwayNotice, hostAwayOf, jobHostOf, noticeHostAwayOnce,
  type HostAwayClock, type HostAwayDeps,
} from '../../../src/core/routines/host-away.js'
import type { CronJob } from '../../../src/core/cron/types.js'

const MIN = 60_000
const HOUR = 60 * MIN
const DOWN = Date.UTC(2030, 0, 1, 0, 5, 0)
const LAST = DOWN - 2 * MIN
const AWAY = DOWN + HOST_AWAY_TELL_MS + MIN

function trigger(over: Partial<CronJob> = {}, state: Partial<CronJob['state']> = {}): CronJob {
  return {
    id: 'trg-beds-1', name: 'Water the beds', enabled: true, createdAtMs: DOWN - 30 * 24 * HOUR, updatedAtMs: 0,
    sessionTarget: 'isolated', wakeMode: 'now', payload: { kind: 'agentTurn', message: 'x' },
    schedule: { kind: 'every', everyMs: 2 * MIN },
    executor: { type: 'session', config: { target: 't-keeper', prompt: 'p' } },
    check: { run: 'sh check.sh', host: 'box-two' },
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
    ownerTaskId: 't-garden',
    state: { clockHost: 'box-two', lastRunAtMs: DOWN - 20 * HOUR, ...state },
    ...over,
  } as CronJob
}

/** The link to box-two down since DOWN (or the given intervals); this Walnut awake the whole time unless `awake` says less. */
function clock(opts: { down?: Record<string, number>; intervals?: Array<{ start: number; end: number }>; awake?: (from: number, to: number) => number } = {}): HostAwayClock {
  const down = opts.down ?? { 'box-two': DOWN }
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
      host: 'box-two', silentSinceMs: LAST, downSinceMs: DOWN, awayMs: AWAY - DOWN, kind: 'trigger',
    })
  })

  it('a laptop host shut for a night is not away: the span is a day', () => {
    expect(HOST_AWAY_TELL_MS).toBe(24 * HOUR)
    expect(hostAwayOf(trigger(), DOWN + 14 * HOUR, clock())).toBeNull()
  })

  it('a link that keeps coming back for moments adds its down time up over the silence', () => {
    // Up for a minute every hour, the checks never reported: 59 of every 60 minutes count.
    const intervals = Array.from({ length: 30 }, (_, i) => ({ start: DOWN + i * HOUR, end: DOWN + (i + 1) * HOUR - MIN }))
    const flapping = clock({ down: { 'box-two': DOWN + 29 * HOUR }, intervals })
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
    // The 04:00Z run came due about 4 hours into the outage.
    expect(hostAwayOf(clockRoutine(), AWAY, clock())).toMatchObject({ host: 'box-two', kind: 'routine', silentSinceMs: DOWN - 20 * HOUR })
    // A weekly routine (Fridays 04:00Z) that ran right before the link dropped: its next run is days away.
    const weekly = clockRoutine({ schedule: { kind: 'cron', expr: '0 4 * * 5', tz: 'UTC' } } as Partial<CronJob>, { lastRunAtMs: DOWN - MIN })
    expect(hostAwayOf(weekly, AWAY, clock())).toBeNull()
  })
})

describe('a trigger whose last check came shortly before the link dropped', () => {
  // The last check and the start of the outage are separate times, less than one check interval apart.
  const lastCheck = DOWN - 100_000
  const linkDown = DOWN + 2_000 // the start of the ledger's open interval for the host
  const sample = () => trigger({ id: 'abcd0000-0000', check: { run: 'bash check.sh', host: 'box-two' } }, { lastCheck: { atMs: lastCheck, outcome: 'quiet', durationMs: 100 } })
  const ledger = clock({ down: { 'box-two': linkDown } })

  it('is not away in the first day, and is away a day after the link dropped', () => {
    expect(hostAwayOf(sample(), linkDown + 20 * HOUR, ledger)).toBeNull()
    expect(hostAwayOf(sample(), linkDown + HOST_AWAY_TELL_MS + 5 * MIN, ledger)).toMatchObject({ host: 'box-two', silentSinceMs: lastCheck })
  })

  it('is still away when the outage goes on for days', () => {
    expect(hostAwayOf(sample(), linkDown + 60 * HOUR, ledger)).not.toBeNull()
  })
})

describe('hostAwayNotice', () => {
  const away = () => hostAwayOf(trigger(), AWAY, clock())!

  it('tells the owner which host, since when, and how to keep it working', () => {
    const text = hostAwayNotice(trigger(), away(), { kind: 'owner' })
    expect(text).toContain('The trigger "Water the beds" (trg-beds-1) has reported no check since')
    expect(text).toContain('may still be running it')
    expect(text).toContain('box-two')
    expect(text).toContain(new Date(DOWN).toISOString())
    expect(text).toContain(new Date(LAST).toISOString())
    expect(text).toContain('first task of its owner chain')
    expect(text).toContain(`trigger_pause '{"id":"trg-beds-1"}'`)
  })

  it('tells a lead whose task it is and why the lead hears it', () => {
    const text = hostAwayNotice(trigger(), away(), { kind: 'lead', owner: { id: 't-keeper', title: 'Garden Upkeep', phase: 'WAITING', status: 'in_progress' } as never })
    expect(text).toContain('The trigger of task "Garden Upkeep" (t-keeper)')
    expect(text).toContain('cannot be reached')
  })
})

function deps(jobs: CronJob[], opts: { now: number; reached?: (taskId: string) => boolean; settled?: boolean; down?: Record<string, number> }) {
  const told: Array<{ taskId: string; jobId: string }> = []
  let file: Record<string, number> = {}
  const d: HostAwayDeps & { told: typeof told; at: { now: number }; file: () => Record<string, number>; down: Record<string, number> } = {
    told,
    at: { now: opts.now },
    down: opts.down ?? { 'box-two': DOWN },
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
    mainTaskId: async () => 'main-task',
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
    expect(d.told).toEqual([{ taskId: 't-keeper', jobId: 'trg-beds-1' }])
    expect(d.file()).toEqual({ 'trg-beds-1': LAST })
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
    d.down = { 'box-two': back + MIN }
    d.at.now = back + MIN + HOST_AWAY_TELL_MS + MIN
    expect(await noticeHostAwayOnce(d)).toBe(1)
    expect(d.told).toHaveLength(2)
  })

  it('the record is written before anyone is told: a notice that throws is not told again', async () => {
    const d = deps([trigger({ ownerTaskId: 't-keeper' })], { now: AWAY })
    d.tellTeam = vi.fn(async () => { throw new Error('session store unreadable') })
    await expect(noticeHostAwayOnce(d)).rejects.toThrow('unreadable')
    expect(d.file()).toEqual({ 'trg-beds-1': LAST })
    d.tellTeam = vi.fn(async () => true)
    expect(await noticeHostAwayOnce(d)).toBe(0)
    expect(d.tellTeam).not.toHaveBeenCalled()
  })

  it('walks the owner chain until one is reached: the owner, the task it wakes, then Main', async () => {
    const d = deps([trigger({ ownerTaskId: 't-lead' })], { now: AWAY, reached: (t) => t === 'main-task' })
    expect(await noticeHostAwayOnce(d)).toBe(1)
    expect(d.told.map((t) => t.taskId)).toEqual(['t-lead', 't-keeper', 'main-task'])
  })

  it('judges nothing right after this machine woke or a server started', async () => {
    const d = deps([trigger()], { now: AWAY, settled: false })
    expect(await noticeHostAwayOnce(d)).toBe(0)
    expect(d.told).toEqual([])
  })

  it('a trigger and a clock routine on the same away host are each told', async () => {
    const d = deps([trigger(), clockRoutine()], { now: AWAY })
    expect(await noticeHostAwayOnce(d)).toBe(2)
    expect(d.told.map((t) => t.jobId).sort()).toEqual(['rt-nightly', 'trg-beds-1'])
  })
})

describe('a pod that sleeps, and a machine that stays on', () => {
  it('a check in a pod that sleeps is told as soon as one was missed, once for the trigger and not once per sleep', async () => {
    const j = trigger({ ownerTaskId: 't-keeper' })
    const d = deps([j], { now: LAST + 2 * MIN + POD_ASLEEP_GRACE_MS - 1000, down: {} })
    d.hostKinds = async () => () => 'asleep'
    expect(await noticeHostAwayOnce(d)).toBe(0)
    d.at.now += 2000
    expect(await noticeHostAwayOnce(d)).toBe(1)
    // The pod woke, checked and sleeps again.
    d.hostKinds = async () => () => 'other'
    j.state.lastCheck = { atMs: d.at.now + HOUR, outcome: 'quiet', durationMs: 1 }
    d.at.now += 2 * HOUR
    expect(await noticeHostAwayOnce(d)).toBe(0)
    d.hostKinds = async () => () => 'asleep'
    expect(await noticeHostAwayOnce(d)).toBe(0)
    expect(d.told).toHaveLength(1)
  })

  it('says how the check goes on, to the task above and to its own', () => {
    const away = hostAwayOf(trigger(), LAST + HOUR, { downSince: () => undefined, downIntervals: () => [], awakeBetween: () => 0 }, 'asleep')!
    expect(away).toMatchObject({ asleep: true, silentSinceMs: LAST })
    const text = hostAwayNotice(trigger(), away, { kind: 'lead', owner: { id: 't-keeper', title: 'Garden Upkeep', phase: 'WAITING', status: 'in_progress' } })
    expect(text).toContain('task "Garden Upkeep" (t-keeper)')
    expect(text).toContain('sleeps')
    expect(text).toContain('have the task arm it again without a host')
    expect(text).not.toContain('unreachable')
  })

  it('a machine that stays on is told after an hour, a laptop still after a day', async () => {
    const d = deps([trigger({ ownerTaskId: 't-keeper' })], { now: DOWN + STAYS_ON_TELL_MS + MIN })
    d.hostKinds = async () => () => 'other'
    expect(await noticeHostAwayOnce(d)).toBe(0)
    d.hostKinds = async () => () => 'stays-on'
    expect(await noticeHostAwayOnce(d)).toBe(1)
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
