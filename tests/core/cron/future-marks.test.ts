/**
 * A job's record of the past never lies ahead of now (src/core/cron/future-marks.ts).
 * 2026-12-28: a process with a moved clock ran 93 triggers; their latest check was then five days
 * ahead, so every real check until then was ignored as older, and a run of failures told nobody.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { applyTriggerChecked, flushRoutineChecks } from '../../../src/core/cron/trigger-apply.js'
import { cronStatePath, flushCronAudit } from '../../../src/core/cron/store.js'
import { FUTURE_MARK_SLACK_MS, NEXT_MARKS, clampFutureMarks } from '../../../src/core/cron/future-marks.js'
import type { CronJobState, CronServiceState } from '../../../src/core/cron/types.js'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 28, 23, 0, 0)

function makeState(): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() }
  return {
    deps: {
      nowMs: () => NOW, log, storePath: path.join(WALNUT_HOME, 'cron-future.json'), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(), onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(WALNUT_HOME, { recursive: true }) })

describe('clampFutureMarks', () => {
  it('sets every mark of the past ahead of now to now, and keeps plans, past marks, logs and a clock slightly ahead', () => {
    const state = {
      nextRunAtMs: NOW + 5 * DAY, lastRunAtMs: NOW + 5 * DAY, lastFiredAtMs: NOW - DAY, unreadableToldAtMs: NOW + DAY, machineFaultSinceMs: NOW + FUTURE_MARK_SLACK_MS,
      consecutiveErrors: 2, lastCheck: { atMs: NOW + 5 * DAY, outcome: 'quiet' }, fireRetry: { seq: 4, attempts: 1, lastTryAtMs: NOW + DAY },
      dueFired: { a: NOW + DAY, b: NOW - DAY }, due: [{ id: 'x', atMs: NOW + DAY }],
      checkLog: [{ atMs: NOW + DAY }, { atMs: NOW - 1 }], fireLog: [{ atMs: NOW - 1 }],
    } as unknown as CronJobState
    expect(clampFutureMarks(state, NOW)).toBe(true)
    expect(state).toEqual({
      nextRunAtMs: NOW + 5 * DAY, lastRunAtMs: NOW, lastFiredAtMs: NOW - DAY, unreadableToldAtMs: NOW, machineFaultSinceMs: NOW + FUTURE_MARK_SLACK_MS,
      consecutiveErrors: 2, fireRetry: { seq: 4, attempts: 1, lastTryAtMs: NOW + DAY },
      dueFired: { a: NOW, b: NOW - DAY }, due: [{ id: 'x', atMs: NOW + DAY }],
      checkLog: [{ atMs: NOW + DAY }, { atMs: NOW - 1 }], fireLog: [{ atMs: NOW - 1 }],
    })
    expect(clampFutureMarks(state, NOW)).toBe(false)
  })

  it('every time a job\'s state keeps is a mark of the past by its name, or named here as something else', () => {
    // A new `...Ms` field that is none of these: name it `...AtMs` or `...SinceMs` when it says when something
    // happened, or add it here (and to NEXT_MARKS when its name reads as the past but it is a plan).
    const other = new Set(['lastDurationMs', 'clockFromMs', 'expectFromMs', 'missedDismissedMs', 'missedToldMs', 'retrySlotMs', 'owedFromMs'])
    const text = readFileSync(path.resolve(__dirname, '../../../src/core/cron/types.ts'), 'utf8')
    const at = text.search(/export (?:interface|type) CronJobState\b/)
    const body = text.slice(at, text.indexOf('\n}', at))
    const fields = [...body.matchAll(/^ {2}(\w+Ms)\?:/gm)].map((m) => m[1]!)
    expect(fields.length).toBeGreaterThan(15)
    expect(fields.filter((f) => !/(?:At|Since)Ms$/.test(f) && !other.has(f))).toEqual([])
    expect([...NEXT_MARKS].filter((f) => !fields.includes(f))).toEqual([])
  })
})

it('a trigger whose latest check lies days ahead records its next check, on disk too', async () => {
  const state = makeState()
  const job = await ops.add(state, {
    name: 'New mail', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 300_000 },
    executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } }, check: { run: 'true', host: '__local__' },
  } as never)
  await flushCronAudit(state)
  const file = cronStatePath(state.deps.storePath)
  const disk = JSON.parse(await fs.readFile(file, 'utf8')) as { states: Record<string, CronJobState> }
  disk.states[job.id] = { ...disk.states[job.id], lastCheck: { atMs: NOW + 5 * DAY, outcome: 'quiet' } } as CronJobState
  await fs.writeFile(file, JSON.stringify(disk))

  const next = makeState() // the server after its restart
  const applied = await applyTriggerChecked(next, { type: 'trigger.checked', id: job.id, atMs: NOW, outcome: 'error', error: 'boom', durationMs: 5, nextRunAtMs: NOW + 300_000, consecutiveErrors: 1 } as never)
  expect(applied).toMatchObject({ found: true })
  expect((applied as { ignored?: boolean }).ignored).toBeUndefined()
  await flushRoutineChecks(next)
  const after = JSON.parse(await fs.readFile(file, 'utf8')) as { states: Record<string, CronJobState> }
  expect(after.states[job.id]!.lastCheck).toMatchObject({ atMs: NOW, outcome: 'error' })
  expect(after.states[job.id]!.consecutiveErrors).toBe(1)
})

it('a fired row dated ahead of now does not bring the corrected time back, so the store is corrected once', async () => {
  const state = makeState()
  const job = await ops.add(state, {
    name: 'New mail', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 300_000 },
    executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } }, check: { run: 'true', host: '__local__' },
  } as never)
  await flushCronAudit(state)
  const file = cronStatePath(state.deps.storePath)
  const disk = JSON.parse(await fs.readFile(file, 'utf8')) as { states: Record<string, CronJobState> }
  const rows = [{ atMs: NOW + 5 * DAY, outcome: 'fired' }, { atMs: NOW - DAY, outcome: 'fired' }]
  disk.states[job.id] = { ...disk.states[job.id], lastFiredAtMs: NOW + 5 * DAY, fireLog: rows } as unknown as CronJobState
  await fs.writeFile(file, JSON.stringify(disk))

  const corrected = async (): Promise<number> => {
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    await ops.update(next, job.id, { name: `New mail ${Math.random()}` } as never) // a write
    return (next.deps.log.warn as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes('later than now')).length
  }
  expect(await corrected()).toBeGreaterThan(0)
  const after = JSON.parse(await fs.readFile(file, 'utf8')) as { states: Record<string, CronJobState> }
  expect(after.states[job.id]!.lastFiredAtMs).toBe(NOW)
  expect(await corrected()).toBe(0)
})
