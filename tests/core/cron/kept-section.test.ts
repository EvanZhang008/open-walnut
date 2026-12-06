/**
 * Reads of the routines store take no file lock while the store in memory is what the files hold
 * (src/core/cron/timer.ts keptSection). 2026-12-06, the Mac: lists (each push of a host's
 * triggers, the status pass, the stranded sweep) and clock placements took the store's file lock
 * about 40 times a minute, a dozen file events each, which macOS's file event daemon kept while
 * one of its subscribers lagged (it grew past 10 GB).
 *
 * The class: a section that writes nothing yet takes the file lock. Guards: lists and placements
 * on a kept store take none; one that must write takes it once and writes; files another writer
 * changed are read again under the lock, never outside it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

// Counts the sections that enter the store's file lock.
const lockCount = vi.hoisted(() => ({ sections: 0, beforeEnter: undefined as undefined | (() => Promise<void>) }))
vi.mock('../../../src/utils/file-lock.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/utils/file-lock.js')>()
  return {
    ...real,
    withFileLock: async <T>(p: string, fn: () => Promise<T>, o?: { timeoutMs?: number }) => {
      // Another writer that held the lock first and changed the files.
      const before = lockCount.beforeEnter
      lockCount.beforeEnter = undefined
      if (before) await before()
      return await real.withFileLock(p, () => { lockCount.sections++; return fn() }, o)
    },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { placeClocks } from '../../../src/core/cron/clock-handover.js'
import { cronStatePath } from '../../../src/core/cron/store.js'
import type { CronServiceState } from '../../../src/core/cron/types.js'
import { _resetJsonIoForTesting, jsonIoTop } from '../../../src/core/observability/json-io.js'

const MIN = 60_000

function makeState(): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    deps: {
      nowMs: () => Date.now(), log, storePath: path.join(WALNUT_HOME, 'cron-kept.json'), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
      onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

async function routine(state: CronServiceState, name: string) {
  return await ops.add(state, {
    name, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 5 * MIN },
    executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
  } as any)
}

const writesOf = (file: string) => jsonIoTop(50).find((r) => r.file === file)?.writes ?? 0
const placeNothing = { wanted: new Set<string>(), handover: false, knownHosts: null, eligible: () => false }

beforeEach(async () => {
  lockCount.sections = 0
  lockCount.beforeEnter = undefined
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetJsonIoForTesting()
})

describe('reads of a kept routines store take no file lock', () => {
  it('N lists and placements that change nothing: no lock cycle, no write, the same answer', async () => {
    const state = makeState()
    const a = await routine(state, 'Marina digest')
    await routine(state, 'Acme report')
    const first = await ops.list(state)
    _resetJsonIoForTesting()
    const sections = lockCount.sections
    for (let i = 0; i < 20; i++) {
      const jobs = await ops.list(state, { recompute: i % 2 === 0 })
      expect(jobs.map((j) => j.id)).toEqual(first.map((j) => j.id))
      const placed = await placeClocks(state, 'clouddev', placeNothing)
      expect(placed).toEqual({ owned: [], handed: [], released: [] })
    }
    expect(lockCount.sections - sections).toBe(0)
    expect(writesOf(state.deps.storePath)).toBe(0)
    expect(state.store!.jobs.find((j) => j.id === a.id)).toBeTruthy()
  })

  it('a placement that hands a clock over takes the lock once and writes it', async () => {
    const state = makeState()
    const a = await routine(state, 'Marina digest')
    await ops.list(state)
    _resetJsonIoForTesting()
    const sections = lockCount.sections
    const placed = await placeClocks(state, 'clouddev', { wanted: new Set([a.id]), handover: true, knownHosts: null, eligible: () => true })
    expect(placed.handed).toEqual([a.id])
    expect(lockCount.sections - sections).toBe(1)
    const onDisk = JSON.parse(await fs.readFile(cronStatePath(state.deps.storePath), 'utf-8'))
    expect(onDisk.states[a.id].clockHost).toBe('clouddev')
  })

  it('files another writer changed are read again under the lock, then kept again', async () => {
    const state = makeState()
    await routine(state, 'Marina digest')
    await ops.list(state)
    // Another writer (git-sync, a second process) rewrites the definitions with a new routine.
    const file = JSON.parse(await fs.readFile(state.deps.storePath, 'utf-8'))
    file.jobs.push({ ...file.jobs[0], id: 'from-another-writer', name: 'Written elsewhere' })
    await new Promise((r) => setTimeout(r, 15))
    await fs.writeFile(state.deps.storePath, JSON.stringify(file, null, 2) + '\n')
    const sections = lockCount.sections
    const jobs = await ops.list(state, { recompute: false })
    expect(jobs.map((j) => j.id)).toContain('from-another-writer')
    expect(lockCount.sections - sections).toBe(1)
    await ops.list(state, { recompute: false })
    expect(lockCount.sections - sections).toBe(1)
  })

  it('a handover decided on the kept store, while another writer changes the files, is decided again on theirs', async () => {
    const state = makeState()
    const a = await routine(state, 'Marina digest')
    await ops.list(state)
    lockCount.beforeEnter = async () => {
      const file = JSON.parse(await fs.readFile(state.deps.storePath, 'utf-8'))
      file.jobs.push({ ...file.jobs[0], id: 'from-another-writer', name: 'Written elsewhere' })
      await new Promise((r) => setTimeout(r, 15))
      await fs.writeFile(state.deps.storePath, JSON.stringify(file, null, 2) + '\n')
    }
    const placed = await placeClocks(state, 'clouddev', { wanted: new Set([a.id]), handover: true, knownHosts: null, eligible: () => true })
    expect(placed.handed).toEqual([a.id])
    const jobs = JSON.parse(await fs.readFile(state.deps.storePath, 'utf-8')).jobs.map((j: { id: string }) => j.id)
    expect(jobs).toContain('from-another-writer')
    const onDisk = JSON.parse(await fs.readFile(cronStatePath(state.deps.storePath), 'utf-8'))
    expect(onDisk.states[a.id].clockHost).toBe('clouddev')
  })

  it('a clock held by a host no longer configured is taken back and written', async () => {
    const state = makeState()
    const a = await routine(state, 'Marina digest')
    await placeClocks(state, 'olddev', { wanted: new Set([a.id]), handover: true, knownHosts: null, eligible: () => true })
    const sections = lockCount.sections
    const placed = await placeClocks(state, 'clouddev', { ...placeNothing, knownHosts: new Set(['clouddev']) })
    expect(placed.released).toEqual([a.id])
    expect(lockCount.sections - sections).toBe(1)
    const onDisk = JSON.parse(await fs.readFile(cronStatePath(state.deps.storePath), 'utf-8'))
    expect(onDisk.states[a.id].clockHost).toBeUndefined()
  })
})
