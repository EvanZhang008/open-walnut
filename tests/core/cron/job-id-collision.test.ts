/**
 * A new routine never takes the id of one already in the store.
 *
 * generateId() is base36(now) + 2 random bytes, so ids minted in the same millisecond collide
 * (tests/core/generate-id-collision.test.ts). cron-state.json keys each job's runtime state by id, so
 * two jobs with one id shared one entry and the next write kept only the second's: the first one's
 * latest check, history rows and next run were gone. 2026-12-10: the write-budget test's 200
 * triggers, added on a frozen clock, collided about one run in four and failed when the pair were
 * both remote-host triggers (a row from before the restart missing).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cron-id-collision'))

// The ids the generator hands out next, before it falls back to the real one.
const minted: string[] = []
vi.mock('../../../src/utils/format.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/utils/format.js')>()
  return { ...actual, generateId: () => minted.shift() ?? actual.generateId() }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { applyTriggerChecked } from '../../../src/core/cron/trigger-apply.js'
import { cronStatePath } from '../../../src/core/cron/store.js'
import type { CronServiceState } from '../../../src/core/cron/types.js'
import type { TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'

const MIN = 60_000
const NOW = Date.UTC(2026, 11, 10, 12, 0, 0)

function makeState(): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    deps: {
      nowMs: () => NOW, log, storePath: path.join(WALNUT_HOME, 'cron-id-collision.json'), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
      onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

const trigger = (name: string) => ({
  name, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: MIN },
  executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
  check: { run: 'true', host: '__local__' },
}) as any

const quiet = (id: string): TriggerCheckedEvent =>
  ({ type: 'trigger.checked', id, atMs: NOW, outcome: 'quiet', reason: 'all-seen', durationMs: 50, nextRunAtMs: NOW + MIN, consecutiveErrors: 0 }) as TriggerCheckedEvent

beforeEach(async () => {
  minted.length = 0
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(() => {
  minted.length = 0
})

describe('a routine minted with an id the store holds gets another', () => {
  it('two adds that draw the same id keep two jobs, each with its own state on disk', async () => {
    const state = makeState()
    // The second add draws the first one's id twice, then a free one.
    minted.push('mx0aaaaa-1111', 'mx0aaaaa-1111', 'mx0aaaaa-1111', 'mx0aaaaa-2222')
    const first = await ops.add(state, trigger('Watch A'))
    const second = await ops.add(state, trigger('Watch B'))
    expect(first.id).toBe('mx0aaaaa-1111')
    expect(second.id).toBe('mx0aaaaa-2222')

    // Only the first one checks: its record must survive the write the second's state rides.
    await applyTriggerChecked(state, quiet(first.id))
    await ops.stop(state)
    const onDisk = JSON.parse(await fs.readFile(cronStatePath(state.deps.storePath), 'utf-8')) as {
      states: Record<string, { lastCheck?: { atMs: number } }>
    }
    expect(Object.keys(onDisk.states).sort()).toEqual([first.id, second.id].sort())
    expect(onDisk.states[first.id]?.lastCheck?.atMs).toBe(NOW)
    expect(onDisk.states[second.id]?.lastCheck).toBeUndefined()
  })

  it('a given id that is taken still returns the job that holds it', async () => {
    const state = makeState()
    const first = await ops.add(state, trigger('Watch A'), { id: 'mx0aaaaa-3333' })
    const again = await ops.add(state, trigger('Watch A again'), { id: 'mx0aaaaa-3333' })
    expect(again.id).toBe(first.id)
    expect(again.name).toBe(first.name)
    expect((await ops.list(state, { includeDisabled: true })).length).toBe(1)
  })
})
