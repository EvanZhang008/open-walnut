/**
 * A team stop or resume changes about a hundred triggers at once. Each went through its own
 * patchRoutine, and each of those rewrote both whole cron files (1.2 MB and 0.94 MB): 123 and 137
 * writes (151 MB and 102 MB of JSON text) in the 70 seconds after a boot's team resume, the live
 * server's heap going from 0.5 GB to 2 GB (2026-11-30). A trigger CHECK was not the cause: quiet
 * checks already share one write (cron-state-write-budget.test.ts) and never touch the definitions
 * (trigger-check-leaves-definitions.test.ts).
 *
 * Guards: many patches in one call write each file once; an entry that fails leaves the others
 * written and itself untouched, even when its patch changed the job half way; nothing but the last
 * window of check lines is lost when the process dies; a stop writes what waits.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

const pushed: string[] = []
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>()),
  pushTriggersToHost: (host: string) => { pushed.push(host) },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { CronService } from '../../../src/core/cron/service.js'
import { applyTriggerChecked, flushRoutineChecks } from '../../../src/core/cron/trigger-apply.js'
import { cronStatePath } from '../../../src/core/cron/store.js'
import type { CronServiceState } from '../../../src/core/cron/types.js'
import type { TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'
import { _resetJsonIoForTesting, jsonIoTop } from '../../../src/core/observability/json-io.js'
import { setCronService } from '../../../src/web/routes/cron.js'
import { setRoutinesEnabled } from '../../../src/core/routines/routines-core.js'
// The push after a batch runs off the call, behind two dynamic imports: daemon-connection.js (the
// session stack, about 300 modules) and config-manager.js (asLocalIfOwnRow). Loaded cold inside the
// case, on a loaded test host they took longer than the case's wait for the push (2026-12-11, load
// 150 on 48 cores: no push in 5 s). Loaded here, the wait times the push, not the first transform.
import '../../../src/providers/daemon-connection.js'
import '../../../src/core/config-manager.js'

const MIN = 60_000
const now = { value: Date.UTC(2026, 10, 30, 1, 0, 0) }

function deps(storePath: string) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    nowMs: () => now.value, log, storePath, cronEnabled: false,
    broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
    onEvent: vi.fn(),
  }
}

function makeState(name = 'cron-many.json'): CronServiceState {
  return {
    deps: deps(path.join(WALNUT_HOME, name)),
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

async function addTriggers(state: CronServiceState, n: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const job = await ops.add(state, {
      name: `Watch ${i}`, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: MIN },
      executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
      check: { run: 'true', host: i % 2 ? 'host-a' : 'host-b' },
    } as any)
    ids.push(job.id)
  }
  return ids
}

const writesOf = (file: string) => jsonIoTop(50).find((r) => r.file === file)?.writes ?? 0
const readJobs = async (state: CronServiceState) => (JSON.parse(await fs.readFile(state.deps.storePath, 'utf-8')) as { jobs: Array<{ id: string; enabled: boolean; name: string }> }).jobs

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetJsonIoForTesting()
  pushed.length = 0
})

afterEach(() => { setCronService(null) })

describe('updateMany: one lock, one write of each file', () => {
  it('pausing 100 triggers writes each file once, where one update at a time wrote each file 100 times', async () => {
    const one = makeState('cron-one-by-one.json')
    const idsOne = await addTriggers(one, 100)
    _resetJsonIoForTesting()
    for (const id of idsOne) await ops.update(one, id, { enabled: false })
    expect(writesOf(one.deps.storePath)).toBe(100)
    expect(writesOf(cronStatePath(one.deps.storePath))).toBe(100)

    const state = makeState()
    const ids = await addTriggers(state, 100)
    _resetJsonIoForTesting()
    const results = await ops.updateMany(state, ids.map((id) => ({ id, patch: { enabled: false } })))
    expect(results.every((r) => 'job' in r)).toBe(true)
    expect(writesOf(state.deps.storePath)).toBe(1)
    expect(writesOf(cronStatePath(state.deps.storePath))).toBe(1)
    expect((await readJobs(state)).every((j) => j.enabled === false)).toBe(true)
    // Each job is changed exactly as a single update changes it.
    const kept = await ops.list(state, { includeDisabled: true, recompute: false })
    expect(kept.every((j) => j.state.nextRunAtMs === undefined && typeof j.state.pausedAtMs === 'number')).toBe(true)
    // And the resume is one write too, with every trigger armed again.
    _resetJsonIoForTesting()
    await ops.updateMany(state, ids.map((id) => ({ id, patch: { enabled: true } })))
    expect(writesOf(state.deps.storePath)).toBe(1)
    expect(writesOf(cronStatePath(state.deps.storePath))).toBe(1)
    expect((await readJobs(state)).every((j) => j.enabled)).toBe(true)
  })

  it('an entry that fails is answered with its error and left as it was; the others are written', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 4)
    const results = await ops.updateMany(state, [
      { id: ids[0]!, patch: { enabled: false } },
      { id: 'no-such-job', patch: { enabled: false } },
      // A patch that changes the name, then is refused (a check trigger takes no wake counter): the rename must not reach the file.
      { id: ids[1]!, patch: { name: 'Half done', wake: { events: ['x'], countField: 'count', threshold: 2 } } as any },
      { id: ids[2]!, patch: { enabled: false } },
      { id: ids[3]!, patch: { enabled: false }, opts: { expectedRevision: 'stale' } },
    ])
    expect(results.map((r) => ('job' in r ? 'ok' : 'error'))).toEqual(['ok', 'error', 'error', 'ok', 'error'])
    expect((results[1] as { error: Error }).error.message).toMatch(/unknown cron job id/)
    const jobs = await readJobs(state)
    expect(jobs).toHaveLength(4)
    expect(jobs.map((j) => j.enabled)).toEqual([false, true, false, true])
    expect(jobs.map((j) => j.name)).toEqual(['Watch 0', 'Watch 1', 'Watch 2', 'Watch 3'])
    const inMemory = await ops.list(state, { includeDisabled: true, recompute: false })
    expect(inMemory.map((j) => j.name)).toEqual(['Watch 0', 'Watch 1', 'Watch 2', 'Watch 3'])
  })

  it('answers an empty list, and writes nothing when every entry failed', async () => {
    const state = makeState()
    await addTriggers(state, 2)
    _resetJsonIoForTesting()
    expect(await ops.updateMany(state, [])).toEqual([])
    const out = await ops.updateMany(state, [{ id: 'nope', patch: { enabled: false } }])
    expect(out).toHaveLength(1)
    expect(writesOf(state.deps.storePath)).toBe(0)
    expect(writesOf(cronStatePath(state.deps.storePath))).toBe(0)
  })
})

describe('setRoutinesEnabled: the routines core pauses a team in one write and one push per host', () => {
  it('60 triggers on two hosts: each file written once, each host pushed once, a missing id answered', async () => {
    const state = makeState('cron-core.json')
    const service = new CronService(state.deps as any)
    setCronService(service)
    const ids = await addTriggers(state, 60)
    _resetJsonIoForTesting()
    const out = await setRoutinesEnabled([...ids, 'no-such-job'], false, 'team-stop')
    expect(out).toHaveLength(61)
    expect(out.slice(0, 60).every((r) => 'job' in r)).toBe(true)
    const missing = out[60]!
    expect('error' in missing && (missing.error as { statusCode?: number }).statusCode).toBe(404)
    expect(writesOf(state.deps.storePath)).toBe(1)
    expect(writesOf(cronStatePath(state.deps.storePath))).toBe(1)
    // The push runs off the call (a dynamic import first): each host once, not once per trigger.
    await vi.waitFor(() => expect([...pushed].sort()).toEqual(['host-a', 'host-b']), { timeout: 5000 })
    expect((await readJobs(state)).every((j) => !j.enabled)).toBe(true)
  })
})

describe('what a crash and a stop keep', () => {
  const quiet = (id: string, atMs: number): TriggerCheckedEvent =>
    ({ type: 'trigger.checked', id, atMs, outcome: 'quiet', reason: 'all-seen', durationMs: 120, nextRunAtMs: atMs + MIN, consecutiveErrors: 0 }) as TriggerCheckedEvent

  it('a failure of the whole batch is every id\'s answer, never a throw: a team stop still stops its sessions', async () => {
    setCronService(null)
    const out = await setRoutinesEnabled(['a', 'b'], false, 'team-stop')
    expect(out.map((r) => r.id)).toEqual(['a', 'b'])
    expect(out.every((r) => 'error' in r)).toBe(true)
  })

  it('a crash in the middle of the write window loses check lines of that window, never a job or an edit', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 30)
    await ops.updateMany(state, [{ id: ids[0]!, patch: { enabled: false } }])
    for (const id of ids) await applyTriggerChecked(state, quiet(id, now.value + MIN))
    expect(state.routineWriteDue).toBe(true)
    // The process dies here: a new one reads what the files hold.
    const after = makeState()
    await ops.list(after, { includeDisabled: true, recompute: false })
    const jobs = await ops.list(after, { includeDisabled: true, recompute: false })
    expect(jobs).toHaveLength(30)
    expect(jobs.find((j) => j.id === ids[0])!.enabled).toBe(false)
    expect(jobs.filter((j) => j.state.lastCheck).length).toBe(0) // only the last window's lines are gone
  })

  it('a stop writes the check lines still waiting', async () => {
    const state = makeState()
    const ids = await addTriggers(state, 5)
    for (const id of ids) await applyTriggerChecked(state, quiet(id, now.value + MIN))
    await ops.stop(state)
    const after = makeState()
    const jobs = await ops.list(after, { includeDisabled: true, recompute: false })
    expect(jobs.every((j) => j.state.lastCheck?.atMs === now.value + MIN)).toBe(true)
    await flushRoutineChecks(state)
  })
})

/** The class: a loop that pauses or resumes routines one patchRoutine at a time is a write of both files per id. */
describe('callers that change many routines at once use setRoutinesEnabled', () => {
  it.each(['src/core/sessions/team-stop.ts', 'src/core/routines/trigger-completion-pause.ts'])('%s never loops patchRoutine', (file) => {
    const text = fsSync.readFileSync(path.join(process.cwd(), file), 'utf-8')
    expect(text).not.toMatch(/\bpatchRoutine\(/)
    expect(text).toMatch(/\bsetRoutinesEnabled\(/)
  })
})
