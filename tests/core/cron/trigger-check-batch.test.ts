/**
 * Trigger checks that queue while the store's lock is busy share one locked section
 * (src/core/cron/trigger-check-batch.ts). 2026-12-01: each check was its own section, about 13
 * filesystem round trips in a row; with a slow filesystem and checks at about 0.8 a second the
 * lock's queue grew, and a trigger_create waited 17 s behind it (its caller heard `lost` at 10 s).
 *
 * The class: any check bookkeeping a user write can queue behind. Guards: N checks take one
 * section and never rewrite the definitions file; an add during a steady stream of checks over a
 * slow lock waits a bounded number of sections, however long the stream; the lock's order holds.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

// A slow filesystem: taking the store's lock costs `lockDelay.ms` (each section pays it in turn).
// `sections`: how many sections have entered the lock so far, counted on entry.
const lockDelay = vi.hoisted(() => ({ ms: 0, sections: 0 }))
vi.mock('../../../src/utils/file-lock.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/utils/file-lock.js')>()
  return {
    ...real,
    withFileLock: async <T>(p: string, fn: () => Promise<T>, o?: { timeoutMs?: number }) => {
      if (lockDelay.ms > 0) await new Promise((r) => setTimeout(r, lockDelay.ms))
      return await real.withFileLock(p, () => { lockDelay.sections++; return fn() }, o)
    },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { applyTriggerChecked, flushRoutineChecks } from '../../../src/core/cron/trigger-apply.js'
import { cronStatePath } from '../../../src/core/cron/store.js'
import { locked } from '../../../src/core/cron/timer.js'
import type { CronServiceState } from '../../../src/core/cron/types.js'
import type { TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'
import { _resetJsonIoForTesting, jsonIoTop } from '../../../src/core/observability/json-io.js'

const MIN = 60_000
const now = { value: Date.UTC(2026, 11, 1, 12, 40, 0) }

function makeState(): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    deps: {
      nowMs: () => now.value, log, storePath: path.join(WALNUT_HOME, 'cron-check-batch.json'), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
      onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

function checked(id: string, extra: Partial<TriggerCheckedEvent> = {}): TriggerCheckedEvent {
  now.value += 1000
  return { type: 'trigger.checked', id, atMs: now.value, outcome: 'quiet', durationMs: 20, nextRunAtMs: now.value + 5 * MIN, consecutiveErrors: 0, ...extra } as TriggerCheckedEvent
}

async function trigger(state: CronServiceState, name = 'New mail') {
  return await ops.add(state, {
    name, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 5 * MIN },
    executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
    check: { run: 'true', host: '__local__' },
  } as any)
}

const writesOf = (file: string) => jsonIoTop(50).find((r) => r.file === file)?.writes ?? 0

/** Hold the store's lock until the returned function is called (a slow op ahead of the checks). */
function holdLock(state: CronServiceState): { release: () => void; done: Promise<void> } {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  return { release, done: locked(state, async () => { await gate }) }
}

beforeEach(async () => {
  lockDelay.ms = 0
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetJsonIoForTesting()
})

describe('trigger checks queued together share one locked section', () => {
  it('N checks queued behind a busy lock: one section, no rewrite of the definitions file', async () => {
    const state = makeState()
    const jobs = [await trigger(state, 'a'), await trigger(state, 'b'), await trigger(state, 'c')]
    _resetJsonIoForTesting()
    const held = holdLock(state)
    const seqBefore = state.lockSeq ?? 0
    const N = 60
    const events = Array.from({ length: N }, (_, i) => checked(jobs[i % jobs.length]!.id))
    const results = events.map((e) => applyTriggerChecked(state, e))
    held.release()
    await held.done
    const applied = await Promise.all(results)
    expect(applied.every((a) => a.found && !a.ignored)).toBe(true)
    // One locked section for all N (it queued once).
    expect((state.lockSeq ?? 0) - seqBefore).toBe(1)
    // Every check is recorded, the last of each job is its latest.
    for (const job of jobs) {
      const last = events.filter((e) => e.id === job.id).at(-1)!
      expect(state.store!.jobs.find((j) => j.id === job.id)!.state.lastCheck?.atMs).toBe(last.atMs)
      expect(state.store!.jobs.find((j) => j.id === job.id)!.state.checkLog?.length).toBeGreaterThan(0)
    }
    expect(writesOf(state.deps.storePath)).toBe(0)
    await flushRoutineChecks(state)
    expect(writesOf(state.deps.storePath)).toBe(0)
    expect(writesOf(cronStatePath(state.deps.storePath))).toBe(1)
    const onDisk = JSON.parse(await fs.readFile(cronStatePath(state.deps.storePath), 'utf-8'))
    expect(onDisk.states[jobs[0]!.id].lastCheck.atMs).toBe(events.filter((e) => e.id === jobs[0]!.id).at(-1)!.atMs)
  })

  it('a check never jumps ahead of an op queued before it', async () => {
    const state = makeState()
    const job = await trigger(state)
    const held = holdLock(state)
    const seqBefore = state.lockSeq ?? 0
    const first = applyTriggerChecked(state, checked(job.id))
    const paused = ops.update(state, job.id, { enabled: false })
    const later = checked(job.id)
    const second = applyTriggerChecked(state, later)
    // Three sections behind the hold: the first check, the pause, then the later check.
    expect((state.lockSeq ?? 0) - seqBefore).toBe(3)
    held.release()
    await Promise.all([held.done, first, paused, second])
    const stored = state.store!.jobs.find((j) => j.id === job.id)!
    // The later check ran after the pause, so it shows no next run (the daemon disarmed it).
    expect(stored.enabled).toBe(false)
    expect(stored.state.lastCheck?.atMs).toBe(later.atMs)
    expect(stored.state.nextRunAtMs).toBeUndefined()
  })

  it('an error check in a batch still writes before its caller hears back', async () => {
    const state = makeState()
    const jobs = [await trigger(state, 'a'), await trigger(state, 'b')]
    _resetJsonIoForTesting()
    const held = holdLock(state)
    const quiet = applyTriggerChecked(state, checked(jobs[0]!.id))
    const err = checked(jobs[1]!.id, { outcome: 'error', error: 'boom' })
    const failed = applyTriggerChecked(state, err)
    held.release()
    await Promise.all([held.done, quiet, failed])
    expect(writesOf(cronStatePath(state.deps.storePath))).toBe(1)
    expect(state.routineWriteDue).toBe(false)
    const onDisk = JSON.parse(await fs.readFile(cronStatePath(state.deps.storePath), 'utf-8'))
    expect(onDisk.states[jobs[1]!.id].lastCheck).toMatchObject({ atMs: err.atMs, outcome: 'error' })
    expect(onDisk.states[jobs[0]!.id].lastCheck.outcome).toBe('quiet')
  })

  it('an add during a steady stream of checks over a slow lock waits a bounded number of sections', async () => {
    const state = makeState()
    const jobs = [await trigger(state, 'a'), await trigger(state, 'b'), await trigger(state, 'c'), await trigger(state, 'd')]
    // Each section pays 40 ms for the lock; a check arrives every 5 ms, 8 per section. One section
    // each would queue them without end: the add, 300 ms into the stream, would wait seconds.
    lockDelay.ms = 40
    const pending: Promise<unknown>[] = []
    let n = 0
    const stream = setInterval(() => { pending.push(applyTriggerChecked(state, checked(jobs[n++ % jobs.length]!.id))) }, 5)
    try {
      await vi.waitFor(() => expect(n).toBeGreaterThanOrEqual(60), { timeout: 5_000, interval: 5 })
      const before = lockDelay.sections
      const added = await trigger(state, 'created during the stream')
      const sectionsEntered = lockDelay.sections - before
      expect(added.id).toBeTruthy()
      // Counted in sections, not milliseconds: at most the batch queued before the add and the add's
      // own enter the lock meanwhile. Without batching every check queued ahead is a section (n/8+).
      expect(sectionsEntered).toBeLessThanOrEqual(3)
    } finally {
      clearInterval(stream)
    }
    await Promise.all(pending)
    expect(state.store!.jobs.some((j) => j.name === 'created during the stream')).toBe(true)
    lockDelay.ms = 0
    await flushRoutineChecks(state)
  })
})
