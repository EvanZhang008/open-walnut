/**
 * A trigger's history of checks and fires (checkLog, fireLog) is written apart from its state
 * (src/core/cron/store.ts: cron-audit.json beside cron-state.json), and seldom.
 *
 * 2026-12-12, the live server: cron-state.json was written whole 1159 times in a day, 1.33 MB
 * each (1.5 GB), for 267 jobs whose history was 94% of the bytes, while each write changed one
 * job's state. Pinned here: a state change writes a state file with no history in it; the history
 * is written at most once per CRON_AUDIT_WRITE_GAP_MS, when it changed, and when the engine stops;
 * readers in the process see it at once; a restart reads it back row for row and does not write it
 * again before its gap is over; a crash loses rows of history and no state; a file an older build
 * wrote (history inside the state) is read and moved out; and what an older build reads of the new
 * state file is a state with no history.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cron-audit-file'))

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { applyTriggerChecked, flushRoutineChecks } from '../../../src/core/cron/trigger-apply.js'
import { CRON_AUDIT_WRITE_GAP_MS, cronAuditPath, cronAuditWriteRun, cronStatePath, ensureLoaded, flushCronAudit } from '../../../src/core/cron/store.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js'
import type { CronAuditFile, CronJobState, CronServiceState, CronStateFile } from '../../../src/core/cron/types.js'
import type { TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'
import { _resetJsonIoForTesting, jsonIoTop } from '../../../src/core/observability/json-io.js'

const MIN = 60_000
const now = { value: Date.UTC(2026, 11, 12, 9, 0, 0) }
const storePath = () => path.join(WALNUT_HOME, 'cron-jobs.json')

/** One server process over the home's files; a second one is the server after a restart. */
function makeState(): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    deps: {
      nowMs: () => now.value, log, storePath: storePath(), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
      onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

async function addTriggers(state: CronServiceState, n: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    tick(1)
    const job = await ops.add(state, {
      name: `Watch ${i}`, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: MIN },
      executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
      check: { run: 'true', host: '__local__' },
    } as any)
    ids.push(job.id)
  }
  expect(new Set(ids).size, 'every trigger has its own id').toBe(ids.length)
  return ids
}

const quiet = (id: string, atMs: number): TriggerCheckedEvent =>
  ({ type: 'trigger.checked', id, atMs, outcome: 'quiet', reason: 'all-seen', durationMs: 120, nextRunAtMs: atMs + MIN, consecutiveErrors: 0 }) as TriggerCheckedEvent

/** Test data: a fire row with a preview about as long as the live ones (about 1 KB a row). */
const fireRow = (atMs: number, seq: number) => ({
  atMs, outcome: 'fired', seq, items: 1, durationMs: 200, limitSeconds: 30,
  delivery: { status: 'ok', summary: 'sent to session Watcher [abcd1234]', sessionId: 'abcd1234-0000-4000-8000-000000000000' },
  injected: { chars: 1900, preview: `fired at ${atMs}: ${'x'.repeat(800)}` },
})

/**
 * What a fire does to the store, through the engine's own ops: a row in the trigger's history
 * (ops.recordRunOutcome) and a change of its state that must reach the disk at once (here a failed
 * check's error count, which trigger-apply.ts writes at once as it does a fire's mark).
 */
async function fire(state: CronServiceState, id: string, seq: number): Promise<void> {
  await ops.recordRunOutcome(state, id, fireRow(now.value, seq) as never, '')
  await applyTriggerChecked(state, { ...quiet(id, now.value), outcome: 'error', error: `exit ${seq}`, reason: undefined, consecutiveErrors: seq } as TriggerCheckedEvent)
}

const stateFile = (): CronStateFile => JSON.parse(fsSync.readFileSync(cronStatePath(storePath()), 'utf8'))
const auditFile = (): CronAuditFile => JSON.parse(fsSync.readFileSync(cronAuditPath(storePath()), 'utf8'))
const auditExists = () => fsSync.existsSync(cronAuditPath(storePath()))
const writesOf = (file: string) => jsonIoTop(50).find((r) => r.file === file)?.writes ?? 0
/** Writes asked of the shared writer that found the file holding the text already (utils/fs.ts). */
const skippedOf = (file: string) => jsonIoTop(50).find((r) => r.file === file)?.skipped ?? 0
const stateOf = (state: CronServiceState, id: string): CronJobState => state.store!.jobs.find((j) => j.id === id)!.state

function tick(ms: number): void {
  now.value += ms
  vi.setSystemTime(now.value)
}

/**
 * Time passes with the timers running (the test clock drives every timer), and what they started
 * ends: the ops in order, and a write of the history a timer began (it is never started here).
 */
async function pass(state: CronServiceState, ms: number): Promise<void> {
  now.value += ms
  await vi.advanceTimersByTimeAsync(ms)
  await state.op.catch(() => {})
  // The write a timer began, to its end: its failure is logged by then.
  await cronAuditWriteRun(state)
}

beforeEach(async () => {
  // The store's timers (the routine write, the history's) never end on their own on a slow host.
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(now.value)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetJsonIoForTesting()
})

afterEach(() => {
  resumeLeaderClocks()
  vi.useRealTimers()
})

describe('a state change does not write the history again', () => {
  it('fires inside one gap: the state file is written each time with no history in it, the history file not at all', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 8)
    for (const id of ids) for (let k = 0; k < 6; k++) { tick(1000); await applyTriggerChecked(state, quiet(id, now.value)) }
    for (const [i, id] of ids.entries()) for (let s = 1; s <= 12; s++) { tick(1000); await fire(state, id, s + i * 100) }
    await flushRoutineChecks(state)
    await flushCronAudit(state)
    const audit = cronAuditPath(storePath())
    const sidecar = cronStatePath(storePath())
    const auditBytes = fsSync.statSync(audit).size
    expect(auditBytes).toBeGreaterThan(80_000)
    _resetJsonIoForTesting()

    // Twenty more fires in the next five minutes.
    for (let s = 0; s < 20; s++) { tick(15_000); await fire(state, ids[s % ids.length]!, 1000 + s) }
    // Each fire changed the state twice (when it last fired, then its failed check): two writes.
    expect(writesOf(sidecar)).toBe(40)
    expect(writesOf(audit)).toBe(0)
    // No history in the state file, whose bytes are a small part of what the two hold.
    for (const s of Object.values(stateFile().states)) {
      expect(s.checkLog).toBeUndefined()
      expect(s.fireLog).toBeUndefined()
    }
    expect(fsSync.statSync(sidecar).size).toBeLessThan(auditBytes * 0.1)
    // What decides a run is on disk at once.
    // (the engine's own count of that trigger's failed checks: twelve before, three in these twenty)
    expect(stateFile().states[ids[3]!]!.consecutiveErrors).toBe(15)
    expect(stateFile().states[ids[3]!]!.lastCheck).toMatchObject({ outcome: 'error', error: 'exit 1019' })
    // Readers in the process see the newest row at once.
    const listed = (await ops.list(state, { includeDisabled: true })).find((j) => j.id === ids[3])!
    expect(listed.state.fireLog?.[0]?.seq).toBe(1019)

    // The gap ends: the history is written once, by its own timer, with every row.
    await pass(state, CRON_AUDIT_WRITE_GAP_MS)
    expect(writesOf(audit)).toBe(1)
    expect(auditFile().audit[ids[3]!]!.fireLog?.[0]?.seq).toBe(1019)
    expect(auditFile().audit[ids[0]!]!.checkLog?.length).toBeGreaterThan(0)
  })

  it('a history that did not change is not written again, and a store with no trigger history makes no file', async () => {
    const state = makeState()
    const job = await ops.add(state, {
      name: 'Nightly', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 60 * MIN },
      executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
    } as any)
    await ops.stop(state)
    expect(auditExists()).toBe(false)

    const next = makeState()
    const [id] = await addTriggers(next, 1)
    await fire(next, id!, 1)
    await flushCronAudit(next)
    const audit = cronAuditPath(storePath())
    _resetJsonIoForTesting()
    for (let k = 0; k < 3; k++) {
      await pass(next, CRON_AUDIT_WRITE_GAP_MS + 1000)
      await ops.update(next, job.id, { description: `edit ${k}` } as never)
    }
    expect(writesOf(audit)).toBe(0)
    // Not asked of the shared writer either: this store compares the text itself.
    expect(skippedOf(audit)).toBe(0)
  })

  it('a removed trigger leaves the history file at its next write', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 2)
    await fire(state, ids[0]!, 1)
    await fire(state, ids[1]!, 2)
    await flushCronAudit(state)
    expect(Object.keys(auditFile().audit).sort()).toEqual([...ids].sort())
    await ops.remove(state, ids[0]!)
    await flushCronAudit(state)
    expect(Object.keys(auditFile().audit)).toEqual([ids[1]])
  })
})

describe('the history survives a restart, and a crash loses rows of it only', () => {
  it('a stop writes what waits; the next start reads every row back and does not write the file again before its gap is over', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 3)
    for (const id of ids) { tick(1000); await applyTriggerChecked(state, quiet(id, now.value)) }
    await fire(state, ids[0]!, 1)
    await flushCronAudit(state)
    tick(MIN)
    await fire(state, ids[1]!, 2)
    tick(1000)
    await applyTriggerChecked(state, quiet(ids[2]!, now.value))
    const before = Object.fromEntries(ids.map((id) => [id, structuredClone(stateOf(state, id))]))
    await ops.stop(state)

    const audit = cronAuditPath(storePath())
    // The file's time is the real clock's: put it on the test clock, as a stop just now.
    fsSync.utimesSync(audit, new Date(now.value), new Date(now.value))
    _resetJsonIoForTesting()
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    for (const id of ids) {
      expect(stateOf(next, id).fireLog, id).toEqual(before[id]!.fireLog)
      expect(stateOf(next, id).checkLog, id).toEqual(before[id]!.checkLog)
      expect(stateOf(next, id).consecutiveErrors, id).toBe(before[id]!.consecutiveErrors)
    }
    // The new process changes a state two minutes later: the history waits out the file's gap.
    tick(2 * MIN)
    await fire(next, ids[2]!, 3)
    expect(writesOf(audit)).toBe(0)
    await pass(next, CRON_AUDIT_WRITE_GAP_MS)
    expect(writesOf(audit)).toBe(1)
    expect(auditFile().audit[ids[2]!]!.fireLog?.[0]?.seq).toBe(3)
  })

  it('a crash keeps every state and the history as last written', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 2)
    await fire(state, ids[0]!, 1)
    await flushCronAudit(state)
    tick(MIN)
    await fire(state, ids[0]!, 2)
    await fire(state, ids[1]!, 3)
    // No stop: the process is gone.
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    expect(stateOf(next, ids[0]!).consecutiveErrors).toBe(2)
    expect(stateOf(next, ids[0]!).lastCheck).toMatchObject({ outcome: 'error', error: 'exit 2' })
    expect(stateOf(next, ids[1]!).consecutiveErrors).toBe(1)
    expect(stateOf(next, ids[1]!).lastCheck).toMatchObject({ outcome: 'error', error: 'exit 3' })
    expect(stateOf(next, ids[0]!).fireLog?.map((e) => e.seq)).toEqual([1])
    expect(stateOf(next, ids[1]!).fireLog).toBeUndefined()
    // When each last fired is state, written with the fire: a trigger whose row was lost still says it.
    expect(stateOf(next, ids[1]!).lastFiredAtMs).toBe(now.value)
    expect(stateOf(next, ids[0]!).lastFiredAtMs).toBe(now.value)
  })

  it('lists that are no lists are not taken from the history file', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 2)
    await fire(state, ids[0]!, 1)
    await ops.stop(state)
    const good = auditFile().audit[ids[0]!]!
    fsSync.writeFileSync(cronAuditPath(storePath()), JSON.stringify({ version: 1, audit: { [ids[0]!]: { ...good, checkLog: 'x' }, [ids[1]!]: { fireLog: { atMs: 1 } } } }) + '\n')
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    expect(stateOf(next, ids[0]!).fireLog).toEqual(good.fireLog)
    expect(stateOf(next, ids[0]!).checkLog).toBeUndefined()
    expect(stateOf(next, ids[1]!).fireLog).toBeUndefined()
    // The next check of each records its row as on a trigger with no history.
    tick(1000)
    await applyTriggerChecked(next, quiet(ids[0]!, now.value))
    expect(stateOf(next, ids[0]!).checkLog?.map((e) => e.atMs)).toEqual([now.value])
  })

  it('a write that failed is made by the stop', async () => {
    const state = makeState()
    const [id] = await addTriggers(state, 1)
    await fire(state, id!, 1)
    await flushCronAudit(state)
    await fire(state, id!, 2)
    // The gap ends while the file cannot be written (a folder stands in its place).
    const audit = cronAuditPath(storePath())
    fsSync.renameSync(audit, `${audit}.aside`)
    fsSync.mkdirSync(audit)
    await pass(state, CRON_AUDIT_WRITE_GAP_MS)
    expect((state.deps.log.warn as ReturnType<typeof vi.fn>).mock.calls.some((c) => String(c[0]).includes('audit sidecar not written'))).toBe(true)
    fsSync.rmdirSync(audit)
    await ops.stop(state)
    expect(auditFile().audit[id!]!.fireLog?.map((e) => e.seq)).toEqual([2, 1])
  })

  it('a leader switch\'s stop holds the waiting write back; the engine\'s own stop makes it', async () => {
    const state = makeState()
    const [id] = await addTriggers(state, 1)
    await fire(state, id!, 1)
    await flushCronAudit(state)
    await fire(state, id!, 2)
    _resetJsonIoForTesting()
    stopLeaderClocks()
    await pass(state, CRON_AUDIT_WRITE_GAP_MS)
    expect(writesOf(cronAuditPath(storePath()))).toBe(0)
    expect(auditFile().audit[id!]!.fireLog?.map((e) => e.seq)).toEqual([1])
    await ops.stop(state)
    expect(auditFile().audit[id!]!.fireLog?.map((e) => e.seq)).toEqual([2, 1])
  })

  it('a history file that cannot be read is no history: every state loads, and the next write replaces it', async () => {
    const state = makeState()
    const [id] = await addTriggers(state, 1)
    await fire(state, id!, 1)
    await ops.stop(state)
    fsSync.writeFileSync(cronAuditPath(storePath()), '{"version":1,"audit":{"x":{"fireLog":[{"atMs"')
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    expect(stateOf(next, id!).consecutiveErrors).toBe(1)
    expect(stateOf(next, id!).fireLog).toBeUndefined()
    expect((next.deps.log.warn as ReturnType<typeof vi.fn>).mock.calls.some((c) => String(c[0]).includes('audit sidecar unreadable'))).toBe(true)
    // The file is as young as a written one, so its next write waits for the gap or the stop.
    await fire(next, id!, 2)
    await ops.stop(next)
    expect(auditFile().audit[id!]!.fireLog?.map((e) => e.seq)).toEqual([2])
  })
})

describe('a reload of the files keeps the history this process holds', () => {
  it('another writer changed the definitions while the history waited: its rows stay', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 2)
    await fire(state, ids[0]!, 1)
    await flushCronAudit(state)
    tick(MIN)
    await fire(state, ids[0]!, 2)
    // Another writer (the data sync) rewrites the definitions: the stamp changes, the files are read again.
    const jobs = JSON.parse(fsSync.readFileSync(storePath(), 'utf8'))
    jobs.jobs[1].name = 'Renamed elsewhere'
    fsSync.writeFileSync(storePath(), JSON.stringify(jobs, null, 2))
    const listed = await ops.list(state, { includeDisabled: true })
    expect(listed.find((j) => j.id === ids[1])!.name).toBe('Renamed elsewhere')
    expect(listed.find((j) => j.id === ids[0])!.state.fireLog?.map((e) => e.seq)).toEqual([2, 1])
    await ops.stop(state)
    expect(auditFile().audit[ids[0]!]!.fireLog?.map((e) => e.seq)).toEqual([2, 1])
  })

  it('an op that threw reads the files again: the history stays too', async () => {
    const state = makeState()
    const [id] = await addTriggers(state, 1)
    await fire(state, id!, 1)
    await flushCronAudit(state)
    tick(MIN)
    await fire(state, id!, 2)
    await expect(ops.update(state, 'no-such-job', { description: 'x' } as never)).rejects.toThrow()
    const listed = await ops.list(state, { includeDisabled: true })
    expect(listed[0]!.state.fireLog?.map((e) => e.seq)).toEqual([2, 1])
  })
})

describe('two servers of one home', () => {
  it('the server before this one stops after this one started: its last rows are taken in, not written over', async () => {
    const old = makeState()
    const ids = await addTriggers(old, 2)
    await fire(old, ids[0]!, 1)
    await flushCronAudit(old)
    tick(MIN)
    await fire(old, ids[0]!, 2)
    // The new server starts and reads the files before the old one's stop wrote its last rows.
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    expect(stateOf(next, ids[0]!).fireLog?.map((e) => e.seq)).toEqual([1])
    await ops.stop(old)
    expect(auditFile().audit[ids[0]!]!.fireLog?.map((e) => e.seq)).toEqual([2, 1])
    // The new server's own rows, then its write.
    tick(MIN)
    await fire(next, ids[0]!, 3)
    await fire(next, ids[1]!, 4)
    await flushCronAudit(next)
    expect(auditFile().audit[ids[0]!]!.fireLog?.map((e) => e.seq)).toEqual([3, 2, 1])
    expect(auditFile().audit[ids[1]!]!.fireLog?.map((e) => e.seq)).toEqual([4])
    expect(stateOf(next, ids[0]!).fireLog?.map((e) => e.seq)).toEqual([3, 2, 1])
  })

  it('a fire whose row this server changed since (its run ended) is not taken in again as a second fire', async () => {
    const old = makeState()
    const [id] = await addTriggers(old, 1)
    await fire(old, id!, 1)
    await flushCronAudit(old)
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    // The old server's last fire and its stop; then the run of fire 1 ends on the new one, which moves that row's time.
    tick(MIN)
    await fire(old, id!, 2)
    await ops.stop(old)
    tick(MIN)
    await ops.recordRunOutcome(next, id!, { atMs: now.value, outcome: 'fired', delivery: { status: 'ok', summary: 'ended ok' } } as never, 'abcd1234')
    await flushCronAudit(next)
    const rows = auditFile().audit[id!]!.fireLog!
    expect(rows.map((e) => e.seq)).toEqual([1, 2])
    expect(rows[0]).toMatchObject({ atMs: now.value, delivery: { summary: 'ended ok' } })
  })
})

describe('files of an older build', () => {
  /** What a build before this file wrote: each state with its history inside cron-state.json. */
  async function olderBuildFiles(): Promise<{ ids: string[]; states: Record<string, CronJobState> }> {
    const state = makeState()
    const ids = await addTriggers(state, 2)
    for (const id of ids) { tick(1000); await applyTriggerChecked(state, quiet(id, now.value)) }
    await fire(state, ids[0]!, 7)
    await ops.stop(state)
    const states = Object.fromEntries(ids.map((id) => [id, structuredClone(stateOf(state, id))]))
    fsSync.writeFileSync(cronStatePath(storePath()), JSON.stringify({ version: 1, states } satisfies CronStateFile) + '\n')
    return { ids, states }
  }

  it('history inside the state file and no history file: read, then moved out at once', async () => {
    const { ids, states } = await olderBuildFiles()
    fsSync.rmSync(cronAuditPath(storePath()))
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    for (const id of ids) expect(stateOf(next, id), id).toEqual(states[id])
    expect(stateFile().states[ids[0]!]!.fireLog).toBeUndefined()
    expect(stateFile().states[ids[0]!]!.lastCheck).toMatchObject({ outcome: 'error', error: 'exit 7' })
    expect(auditFile().audit[ids[0]!]!.fireLog).toEqual(states[ids[0]!]!.fireLog)
    expect(auditFile().audit[ids[1]!]!.checkLog).toEqual(states[ids[1]!]!.checkLog)
  })

  it('back from an older build (its rows inside the state file, an older history file beside it): the state file\'s rows win', async () => {
    const { ids, states } = await olderBuildFiles()
    // The history file is the one this build wrote before the older build ran: it lacks the last fire.
    const stale = { version: 1, audit: { [ids[0]!]: { fireLog: [fireRow(now.value - 60 * MIN, 1)] } } }
    fsSync.writeFileSync(cronAuditPath(storePath()), JSON.stringify(stale) + '\n')
    fsSync.utimesSync(cronAuditPath(storePath()), new Date(now.value), new Date(now.value))
    const next = makeState()
    await ops.list(next, { includeDisabled: true })
    expect(stateOf(next, ids[0]!).fireLog).toEqual(states[ids[0]!]!.fireLog)
    // Written at once, though the file's gap is not over: neither file may be without the rows.
    expect(auditFile().audit[ids[0]!]!.fireLog).toEqual(states[ids[0]!]!.fireLog)
    expect(stateFile().states[ids[0]!]!.fireLog).toBeUndefined()
  })

  it('on a host replica (which writes no routine) such a file is read as it is, and nothing is written', async () => {
    const { ids, states } = await olderBuildFiles()
    const before = fsSync.readFileSync(cronStatePath(storePath()), 'utf8')
    const env = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER'] as const
    const saved = env.map((k) => process.env[k])
    Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
    _resetServerRoleForTesting()
    try {
      const next = makeState()
      await ensureLoaded(next, { skipRecompute: true })
      expect(stateOf(next, ids[0]!).fireLog).toEqual(states[ids[0]!]!.fireLog)
      expect(fsSync.readFileSync(cronStatePath(storePath()), 'utf8')).toBe(before)
    } finally {
      env.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i] })
      _resetServerRoleForTesting()
    }
  })

  it('what an older build reads of the new state file is every state, with no history', async () => {
    const state = makeState()
    const [id] = await addTriggers(state, 1)
    await fire(state, id!, 4)
    await ops.stop(state)
    // An older build reads cron-state.json alone, as a map of states.
    const read = stateFile()
    expect(read.version).toBe(1)
    expect(read.states[id!]!.consecutiveErrors).toBe(1)
    expect(read.states[id!]!.lastCheck).toMatchObject({ outcome: 'error', error: 'exit 4' })
    expect(Object.keys(read.states[id!]!).some((k) => k === 'fireLog' || k === 'checkLog')).toBe(false)
  })
})

describe('the history file has one writer', () => {
  const ROOT = path.resolve(__dirname, '../../..')
  function sources(dir: string): string[] {
    const out: string[] = []
    for (const e of fsSync.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) out.push(...sources(p))
      else if (e.name.endsWith('.ts')) out.push(p)
    }
    return out
  }

  it('only the known files name cron-audit.json', () => {
    const found = sources(path.join(ROOT, 'src'))
      .filter((f) => fsSync.readFileSync(f, 'utf-8').includes("'cron-audit.json'"))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .sort()
    expect(found).toEqual([
      'src/core/cron/store.ts', // cronAuditPath: the one reader and writer
      'src/core/home-manifest/home-entries.ts', // names it in the home manifest
      'src/core/leader/switch/home-path-rules.ts', // a leader switch keeps it machine-local
      'src/integrations/git-sync.ts', // never synced
    ].sort())
  })

  it('every list a trigger keeps of what happened is history or is named here as state', () => {
    // A new list in a job's state (a field ending in Log) is written with every state change
    // unless store.ts AUDIT_FIELDS names it: decide which it is, then record it here.
    const types = fsSync.readFileSync(path.join(ROOT, 'src/core/cron/types.ts'), 'utf-8')
    const body = types.slice(types.indexOf('export type CronJobState'), types.indexOf('export type CronStoreFile'))
    const logs = [...body.matchAll(/^\s{2}(\w+Log)\??:/gm)].map((m) => m[1]).sort()
    expect(logs).toEqual(['checkLog', 'fireLog', 'runLog'])
    const store = fsSync.readFileSync(path.join(ROOT, 'src/core/cron/store.ts'), 'utf-8')
    // runLog stays in the state file: timer.ts counts a slot's runs in it.
    expect(store).toContain("const AUDIT_FIELDS = ['checkLog', 'fireLog'] as const")
  })
})
