/**
 * The server's side of a check the machine failed (trigger-apply.ts applyTriggerChecked): a
 * `trigger.checked` error that carries `fault` is shown on the card and in the audit trail, and
 * nothing else: no count toward the five that stop a trigger, no "Trigger check failed" to the
 * owner's session, no "keeps failing" after 3 checks or 30 minutes, no stop. Past 6 hours the
 * owner hears it once for the outage, still with no count and no stop. A script's error still does
 * all of that, before, between and after the machine's.
 *
 * One machine fault, such as a full disk, can fail many triggers' checks at once, and must not wake
 * every task's session. The loop over MACHINE_FAULT_KINDS makes a new kind meet the same rule.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { MACHINE_FAULT_QUIET_MAX_MS, applyTriggerChecked, type TriggerCheckedApplied } from '../../../src/core/cron/trigger-apply.js'
import type { CronServiceState } from '../../../src/core/cron/types.js'
import { HOST_WAKE_SETTLE_MS, MACHINE_FAULT_KINDS, MAX_CONSECUTIVE_CHECK_ERRORS, STRAIN_FAULT_KINDS, STRAIN_RECHECK_MS, type TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'
import { serverMachineRecord } from '../../../src/core/cron/server-machine-record.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../../src/lib/sleep-ledger.js'
import { _resetMachineStarvedLedgerForTesting, noteMachineStarvedHold, starvedEpisodes } from '../../../src/core/machine-starved-ledger.js'
import { MACHINE_FAULT_WORDS, buildCheckFailureNotice, buildMachineFaultNotice } from '../../../src/core/routines/trigger-health.js'
import { _resetStrainRechecksForTest, scheduleStrainRecheck } from '../../../src/core/routines/trigger-events.js'

const MIN = 60_000
const now = { value: Date.UTC(2026, 10, 16, 11, 0, 0) }
let counter = 0

function makeState(opts: { machineRecord?: boolean } = {}): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    deps: {
      nowMs: () => now.value, log, storePath: path.join(WALNUT_HOME, `cron-fault-${++counter}.json`), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
      onEvent: vi.fn(),
      // This file's own starved spans (the setup keeps the test machine's out: server-machine-record.ts).
      ...(opts.machineRecord ? { machineRecord: (f: number, t: number) => serverMachineRecord(f, t, starvedEpisodes) } : {}),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

async function addTrigger(state: CronServiceState, opts: { host?: string; everyMs?: number; name?: string } = {}) {
  return await ops.add(state, {
    name: opts.name ?? 'Northwind seed list mail', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: opts.everyMs ?? 5 * MIN },
    executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
    check: { run: `walnut trigger-check mail:new-mail '{"from":"northwind"}'`, host: opts.host ?? '__local__' },
  } as any)
}

function checked(id: string, extra: Partial<TriggerCheckedEvent>): TriggerCheckedEvent {
  now.value += 5 * MIN
  return { type: 'trigger.checked', id, atMs: now.value, outcome: 'error', durationMs: 208, nextRunAtMs: now.value + 5 * MIN, consecutiveErrors: 0, ...extra }
}

/** Every notice reportTriggerHealth sends, read off what the apply returned (trigger-health.ts). */
function told(a: TriggerCheckedApplied): string[] {
  return [
    ...(a.disabled ? ['disabled'] : []), ...(a.tellSessionError ? ['failed'] : []), ...(a.tellFailing ? ['failing'] : []),
    ...(a.warningsToTell?.length ? ['repaired'] : []), ...(a.budgetHeld ? ['budget'] : []), ...(a.tellMachineFault ? ['machine'] : []),
  ]
}

const DISK_ERROR = 'exit 1: walnut trigger-check mail:new-mail: Walnut API error (507): Data disk is critically full (99% used)'

beforeEach(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

describe('a check the machine failed', () => {
  // A fault read off a machine's own record gets one excuse per run of failures (tested below); every other kind, for good.
  it.each(MACHINE_FAULT_KINDS.filter((k) => !STRAIN_FAULT_KINDS.includes(k)))('%s: shown, never counted, told or stopped, however long it lasts', async (fault) => {
    const state = makeState()
    const job = await addTrigger(state)
    // Longer than both "keeps failing" thresholds (3 checks, 30 minutes) and the stop at five.
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS * 3; i++) {
      const a = await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault }))
      expect(a.found).toBe(true)
      expect(told(a), `check ${i + 1}`).toEqual([])
      expect(a.consecutiveErrors).toBe(0)
      expect(a.fault).toBe(fault)
      expect(a.notCounted).toBe(fault)
    }
    const stored = (await ops.list(state, { includeDisabled: true, recompute: false })).find((j) => j.id === job.id)!
    expect(stored.enabled).toBe(true)
    expect(stored.state.consecutiveErrors ?? 0).toBe(0)
    expect(stored.state.nextRunAtMs).toBe(now.value + 5 * MIN)
    expect(stored.state.lastCheck).toMatchObject({ outcome: 'error', fault })
    expect(stored.state.lastCheck?.error).toContain('507')
    expect(stored.state.lastError).toContain('507')
    expect(stored.state.checkLog?.[0]).toMatchObject({ outcome: 'error', fault })
  })

  it('past its quiet window it is told once for the outage, and still never counts or stops', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const first = await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' }))
    expect(told(first)).toEqual([])
    const since = now.value
    now.value += MACHINE_FAULT_QUIET_MAX_MS
    const late = await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' }))
    expect(told(late)).toEqual(['machine'])
    expect(late.tellMachineFault).toEqual({ sinceMs: since })
    expect(late.consecutiveErrors).toBe(0)
    // The rest of the outage: told no more, and the trigger is never stopped.
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS * 2; i++) {
      const a = await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' }))
      expect(told(a)).toEqual([])
    }
    expect((await ops.list(state, { includeDisabled: true, recompute: false })).find((j) => j.id === job.id)!.enabled).toBe(true)
    // A check that works ends the outage: the next one starts quiet, and is told again past its own window.
    await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false' }))
    expect(told(await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' })))).toEqual([])
    now.value += MACHINE_FAULT_QUIET_MAX_MS
    expect(told(await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' })))).toEqual(['machine'])
  })

  it('a replayed status neither starts nor ends a run of faults', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' }))
    const since = (await ops.list(state, { includeDisabled: true, recompute: false })).find((j) => j.id === job.id)!.state.machineFaultSinceMs
    expect(since).toBe(now.value)
    await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false', replay: true }))
    expect((await ops.list(state, { includeDisabled: true, recompute: false })).find((j) => j.id === job.id)!.state.machineFaultSinceMs).toBe(since)
  })

  it('checks reported after the server was away are not counted and say so; the ones that fail with a server there still stop it', async () => {
    // 2026-12-23 14:40Z to 16:09Z: 24 of 25 timeouts ran while the server's Mac slept, and their rows gave no reason.
    const state = makeState()
    const job = await addTrigger(state, { host: 'clouddev' })
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS + 3; i++) {
      const late = await applyTriggerChecked(state, checked(job.id, { error: 'check timed out after 60s', replay: true }))
      expect(late).toMatchObject({ notCounted: 'reported_late', consecutiveErrors: 0, disabled: false })
    }
    const rows = () => state.store!.jobs.find((j) => j.id === job.id)!.state.checkLog!
    expect(rows().every((r) => r.reportedLate === true)).toBe(true)
    expect(state.store!.jobs.find((j) => j.id === job.id)!.state.lastCheck).toMatchObject({ outcome: 'error', reportedLate: true })
    for (let i = 1; i <= MAX_CONSECUTIVE_CHECK_ERRORS; i++) {
      const live = await applyTriggerChecked(state, checked(job.id, { error: 'check timed out after 60s' }))
      expect(live.notCounted).toBeUndefined()
      expect(live).toMatchObject({ consecutiveErrors: i, disabled: i === MAX_CONSECUTIVE_CHECK_ERRORS })
      expect(rows()[0]!.reportedLate).toBeUndefined()
    }
  })

  it('an unknown fault from a newer daemon is a plain error, counted as before', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const a = await applyTriggerChecked(state, checked(job.id, { error: 'exit 1', fault: 'cosmic_ray' as never }))
    expect(a.consecutiveErrors).toBe(1)
    expect(a.fault).toBeUndefined()
    expect(told(a)).toEqual(['failed'])
  })
})

describe('a script error is told and counted as before', () => {
  it('the first tells the owner, the third tells again, the fifth stops it; machine faults between change nothing', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const script = () => applyTriggerChecked(state, checked(job.id, { error: 'exit 1: jq: parse error' }))
    const machine = () => applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' }))

    expect(told(await script())).toEqual(['failed'])
    expect(told(await machine())).toEqual([])
    const second = await script()
    expect(second.consecutiveErrors).toBe(2)
    expect(told(await machine())).toEqual([])
    const third = await script()
    expect(third.consecutiveErrors).toBe(3)
    expect(told(third)).toEqual(['failing'])
    expect(told(await script())).toEqual([])
    const fifth = await script()
    expect(fifth.consecutiveErrors).toBe(MAX_CONSECUTIVE_CHECK_ERRORS)
    expect(told(fifth)).toEqual(['disabled'])
  })

  it('a good check after machine faults clears nothing it should not, and a later script error starts a new run', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' }))
    const quiet = await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false' }))
    expect(told(quiet)).toEqual([])
    expect(quiet.recovered).toBeUndefined()
    const after = await applyTriggerChecked(state, checked(job.id, { error: 'exit 2' }))
    expect(after.consecutiveErrors).toBe(1)
  })
})

describe('the server\'s own machine: asleep, just awake, or starved (checkStrainOf over its own record)', () => {
  // 2026-12-21: the Mac (the server) woke at 04:16:03Z after 835 s asleep; clouddev's checks that read it
  // failed 99 s and 3 min 5 s after, with no fault of clouddev's own.
  const clocks = { wall: 0, mono: 1_000 }
  let wake = 0
  function sleepUntilNow(sleptMs: number) {
    clocks.wall = now.value - sleptMs
    __resetSleepLedgerForTest({ now: () => clocks.wall, monoNow: () => clocks.mono })
    clocks.wall += sleptMs
    noteSleepSinceLastLook()
    wake = now.value
  }
  const run = (id: string, afterWakeMs: number, extra: Partial<TriggerCheckedEvent> = {}): TriggerCheckedEvent => {
    const atMs = wake + afterWakeMs
    clocks.wall = atMs; clocks.mono += afterWakeMs
    return { type: 'trigger.checked', id, atMs, outcome: 'error', error: 'exit 1: the grep on the Mac did not end in 110 s', durationMs: 116_230,
      nextRunAtMs: atMs + 60 * MIN, consecutiveErrors: 0, ...extra }
  }
  afterEach(() => { __resetSleepLedgerForTest(null); _resetMachineStarvedLedgerForTesting(); _resetStrainRechecksForTest(); vi.useRealTimers() })

  it('a check on another host whose call to this server failed just after it woke: not counted, not told, run again after the window', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state, { host: 'clouddev', everyMs: 60 * MIN })
    sleepUntilNow(835_000)
    const a = await applyTriggerChecked(state, run(job.id, 185_000, { serverCallFailed: true }))
    expect(a.fault).toBe('host_woke')
    expect(told(a)).toEqual([])
    expect(a.consecutiveErrors).toBe(0)
    expect(a.strain?.woke).toEqual({ atMs: wake, sleptMs: 835_000, on: 'server' })
    expect(a.recheckInMs).toBe(STRAIN_RECHECK_MS)
    // Another trigger that failed 60 s after the wake: its re-run waits for the window to close (at 315 s, not 240 s), so its result counts.
    const other = await addTrigger(state, { host: 'clouddev', everyMs: 60 * MIN, name: 'other' })
    const early = await applyTriggerChecked(state, run(other.id, 60_000, { serverCallFailed: true }))
    expect(early.fault).toBe('host_woke')
    expect(early.recheckInMs).toBe(HOST_WAKE_SETTLE_MS + 15_000 - 60_000)
  })

  it('a check on another host that never waited on this server is its script\'s, however this machine slept', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state, { host: 'clouddev', everyMs: 60 * MIN })
    sleepUntilNow(835_000)
    const a = await applyTriggerChecked(state, run(job.id, 60_000))
    expect(a.fault).toBeUndefined()
    expect(a.consecutiveErrors).toBe(1)
    expect(told(a)).toEqual(['failed'])
  })

  it('a check on this server\'s own machine needs no call to it: the machine it ran on woke', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state, { everyMs: 60 * MIN })
    sleepUntilNow(835_000)
    const a = await applyTriggerChecked(state, run(job.id, 33_000))
    expect(a.fault).toBe('host_woke')
    expect(told(a)).toEqual([])
  })

  it('no re-run from the server when the host comes back sooner on its own', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state, { host: 'clouddev', everyMs: 2 * MIN })
    sleepUntilNow(835_000)
    const a = await applyTriggerChecked(state, run(job.id, 99_000, { nextRunAtMs: wake + 99_000 + 2 * MIN, serverCallFailed: true }))
    expect(a.fault).toBe('host_woke')
    expect(a.recheckInMs).toBeUndefined()
  })

  it('past the window it is the script\'s again: counted and told, with what the machine recorded', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state, { host: 'clouddev', everyMs: 60 * MIN })
    sleepUntilNow(835_000)
    const a = await applyTriggerChecked(state, run(job.id, HOST_WAKE_SETTLE_MS + 117_000, { load: { one: 3.2, cpus: 8 }, serverCallFailed: true }))
    expect(a.fault).toBeUndefined()
    expect(a.consecutiveErrors).toBe(1)
    expect(told(a)).toEqual(['failed'])
    expect(a.strain).toEqual({ load: { one: 3.2, cpus: 8 } })
    expect(a.recheckInMs).toBeUndefined()
  })

  it('a starved span of this server\'s machine inside the run is host_starved', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state, { everyMs: 60 * MIN })
    __resetSleepLedgerForTest({ now: () => now.value, monoNow: () => now.value })
    const atMs = now.value + 10 * MIN
    noteMachineStarvedHold(atMs - 26_000, atMs - 24_000, atMs)
    const a = await applyTriggerChecked(state, { type: 'trigger.checked', id: job.id, atMs, outcome: 'error', error: 'check timed out after 31s',
      durationMs: 30_500, nextRunAtMs: atMs + 60 * MIN, consecutiveErrors: 0 })
    expect(a.fault).toBe('host_starved')
    expect(a.strain?.starved).toEqual({ start: atMs - 26_000, end: atMs - 24_000, on: 'server' })
    expect(told(a)).toEqual([])
  })

  it('the host\'s own wake wins and is said as the host\'s; a replay is never put down to this server', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state, { host: 'clouddev' })
    sleepUntilNow(835_000)
    const own = await applyTriggerChecked(state, run(job.id, 30_000, { fault: 'host_woke', woke: { atMs: wake - 1_000, sleptMs: 60_000 } }))
    expect(own.strain?.woke).toEqual({ atMs: wake - 1_000, sleptMs: 60_000, on: 'host' })
    // A replay ran while no server took it: its time says nothing of this server's sleep, and it never counts.
    const replay = await applyTriggerChecked(state, run(job.id, 40_000, { replay: true }))
    expect(replay.fault).toBeUndefined()
  })

  it('a daemon\'s woke and load are read only in their own shape', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    __resetSleepLedgerForTest({ now: () => now.value, monoNow: () => now.value })
    const a = await applyTriggerChecked(state, checked(job.id, { error: 'x', fault: 'host_woke', woke: { atMs: 'soon', sleptMs: -1 } as never, load: { one: 1, cpus: 0 } }))
    expect(a.fault).toBe('host_woke')
    expect(a.strain).toBeUndefined()
  })

  it('a host that starved its daemon in the run (host-starved.ts): host_starved, said as that host\'s, once per run of failures', async () => {
    const state = makeState()
    const job = await addTrigger(state, { host: 'clouddev' })
    __resetSleepLedgerForTest({ now: () => now.value, monoNow: () => now.value })
    const span = { start: now.value - 20_000, end: now.value - 4_000 }
    const first = await applyTriggerChecked(state, checked(job.id, { error: 'check timed out after 31s', fault: 'host_starved', starved: span }))
    expect(first.fault).toBe('host_starved')
    expect(first.strain?.starved).toEqual({ ...span, on: 'host' })
    expect(first.consecutiveErrors ?? 0).toBe(0)
    // The excuse is spent: the next one counts and is told, with what the host recorded.
    const ev = checked(job.id, { error: 'check timed out after 31s', fault: 'host_starved', starved: span })
    const second = await applyTriggerChecked(state, ev)
    expect(second.fault).toBeUndefined()
    expect(second.consecutiveErrors).toBe(1)
    const text = buildCheckFailureNotice(ev, { ...second, found: true }, 'failed')
    expect(text).toContain('could not give its Walnut server time (its event loop starved)')
    expect(text).toContain('try the check now (trigger_test) before you change it')
    // A span in another shape says nothing.
    const other = await addTrigger(state, { host: 'clouddev', name: 'other' })
    const odd = await applyTriggerChecked(state, checked(other.id, { error: 'x', fault: 'host_starved', starved: { start: 'then', end: 1 } as never }))
    expect(odd.fault).toBe('host_starved')
    expect(odd.strain).toBeUndefined()
  })

  it('other triggers on the same host that failed with it are counted for the notice; another host\'s are not', async () => {
    const state = makeState()
    __resetSleepLedgerForTest({ now: () => now.value, monoNow: () => now.value })
    const jobs = [await addTrigger(state, { name: 'a' }), await addTrigger(state, { name: 'b' }), await addTrigger(state, { name: 'c' })]
    const other = await addTrigger(state, { name: 'd', host: 'clouddev' })
    const at0 = now.value + MIN
    const ev = (id: string, atMs: number): TriggerCheckedEvent => ({ type: 'trigger.checked', id, atMs, outcome: 'error', error: 'check timed out after 31s', durationMs: 30_500, nextRunAtMs: atMs + 5 * MIN, consecutiveErrors: 0 })
    await applyTriggerChecked(state, ev(other.id, at0))
    await applyTriggerChecked(state, ev(jobs[0]!.id, at0 + 1))
    await applyTriggerChecked(state, ev(jobs[1]!.id, at0 + 2))
    const third = await applyTriggerChecked(state, ev(jobs[2]!.id, at0 + 3))
    expect(third.failedNearby).toBe(2)
    const text = buildCheckFailureNotice(ev(jobs[2]!.id, at0 + 3), { ...third, found: true }, 'failed')
    expect(text).toContain('2 other trigger checks on')
    expect(text).toContain('try the check now (trigger_test) before you change it')
  })

  it('every kind has words for a notice, and the machine fault notice says what the machine recorded', () => {
    for (const kind of MACHINE_FAULT_KINDS) expect(MACHINE_FAULT_WORDS[kind], kind).toBeTruthy()
    const at = Date.UTC(2026, 11, 21, 10, 20)
    const event: TriggerCheckedEvent = { type: 'trigger.checked', id: 'trg-1', atMs: at, outcome: 'error', error: 'check timed out after 31s', durationMs: 30_500, nextRunAtMs: at + 15 * MIN, consecutiveErrors: 0 }
    const text = buildMachineFaultNotice(event, {
      found: true, disabled: false, jobName: 'Shelf label reply', host: '__local__', fault: 'host_woke', failedNearby: 6,
      strain: { woke: { atMs: at - 40_000, sleptMs: 835_000, on: 'host' }, load: { one: 486, cpus: 14 } },
      tellMachineFault: { sinceMs: at - 7 * 3_600_000 },
    })
    expect(text).toContain('the machine was asleep or had just woken')
    expect(text).toContain('after sleeping 14 min')
    expect(text).toContain('load of 486 on 14 CPUs')
    expect(text).toContain('6 other trigger checks')
    expect(text).toContain('nothing to fix in the check')
  })

  it('the server runs a trigger again once for a run of such failures, never twice at once', async () => {
    vi.useFakeTimers()
    const ran: string[] = []
    const go = async (id: string) => { ran.push(id) }
    expect(scheduleStrainRecheck('trg-1', STRAIN_RECHECK_MS, go)).toBe(true)
    expect(scheduleStrainRecheck('trg-1', STRAIN_RECHECK_MS, go)).toBe(false)
    expect(scheduleStrainRecheck('trg-2', STRAIN_RECHECK_MS, go)).toBe(true)
    await vi.advanceTimersByTimeAsync(STRAIN_RECHECK_MS - 1)
    expect(ran).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(ran.sort()).toEqual(['trg-1', 'trg-2'])
    expect(scheduleStrainRecheck('trg-1', STRAIN_RECHECK_MS, go)).toBe(true)
  })
})

describe('one excuse per run of failures for a sleep, a wake or a starving', () => {
  afterEach(() => { __resetSleepLedgerForTest(null); _resetMachineStarvedLedgerForTesting() })

  it.each(STRAIN_FAULT_KINDS)('%s: the first is excused; the next with no good check between counts and is told, with what the machine recorded', async (fault) => {
    const state = makeState()
    const job = await addTrigger(state)
    const woke = { atMs: now.value, sleptMs: 835_000 }
    const first = await applyTriggerChecked(state, checked(job.id, { error: 'check timed out after 31s', fault, woke, load: { one: 486, fifteen: 300, cpus: 14 } }))
    expect(first.fault).toBe(fault)
    expect(told(first)).toEqual([])
    // A laptop that runs its checks only in dark wakes: the next failure comes right after a wake too.
    const second = await applyTriggerChecked(state, checked(job.id, { error: 'jq: parse error', fault, woke }))
    expect(second.fault).toBeUndefined()
    expect(second.consecutiveErrors).toBe(1)
    expect(told(second)).toEqual(['failed'])
    if (fault === 'host_woke') {
      const text = buildCheckFailureNotice(checked(job.id, { error: 'jq: parse error' }), { ...second, found: true }, 'failed')
      expect(text).toContain('woke at')
      expect(text).toContain('share a cause outside this script')
    }
    // A good check gives the next run of failures its excuse again.
    await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false' }))
    expect((await applyTriggerChecked(state, checked(job.id, { error: 'x', fault, woke }))).fault).toBe(fault)
  })

  it('a machine fault starts no run of unreadable checks (its clock would tell 30 minutes later of a blindness that never was)', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    await applyTriggerChecked(state, checked(job.id, { error: DISK_ERROR, fault: 'disk_full' }))
    const stored = (await ops.list(state, { includeDisabled: true, recompute: false })).find((j) => j.id === job.id)!
    expect(stored.state.unreadableSinceMs).toBeUndefined()
  })

  it('an unreadable check is its source\'s even inside this server\'s wake window', async () => {
    const state = makeState({ machineRecord: true })
    const job = await addTrigger(state)
    const c = { wall: now.value - 835_000, mono: 1 }
    __resetSleepLedgerForTest({ now: () => c.wall, monoNow: () => c.mono })
    c.wall += 835_000
    noteSleepSinceLastLook()
    const a = await applyTriggerChecked(state, { type: 'trigger.checked', id: job.id, atMs: now.value + 30_000, outcome: 'error', unreadable: true,
      error: 'could not read: the sign-in expired', durationMs: 900, nextRunAtMs: now.value + 10 * MIN, consecutiveErrors: 0 })
    expect(a.fault).toBeUndefined()
    expect(a.unreadable).toBe(true)
  })
})
