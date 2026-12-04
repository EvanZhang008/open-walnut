/**
 * A check routine whose `check.host` is the leading machine's own host row (leader/switch/own-host-row.ts) is armed on this
 * machine's own daemon: it is in the push for `__local__`, never for the row (the row never connects, so no push for it ever
 * happens, and before the own row was left undialled it was armed through the ssh link to itself). A clock is not
 * moved onto the row: its holder stays this server, or the stranded-clock sweep would take it back every round.
 * With the experiment off the row is an ordinary host and its checks wait for its own push.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { placeClocks, revertClocks, settleClocks } from '../../../src/core/cron/clock-handover.js'
import { __setClockPlacementDepsForTesting, _resetClockPlacementForTest } from '../../../src/core/routines/clock-placement.js'
import { compileTriggersForHost } from '../../../src/core/routines/trigger-push.js'
import { setCronService } from '../../../src/web/routes/cron.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import type { CronJobCreate, CronServiceState } from '../../../src/core/cron/types.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

const T0 = Date.UTC(2026, 11, 4, 12, 0, 1)
let state: CronServiceState
let counter = 0

function makeState(): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as never
  return {
    deps: {
      nowMs: () => T0, log, storePath: path.join(WALNUT_HOME, `cron-${++counter}.json`), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn().mockResolvedValue(undefined),
      runIsolatedAgentJob: vi.fn().mockResolvedValue({ status: 'ok' }), runExecutor: vi.fn().mockResolvedValue({ status: 'ok' }), onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  }
}

const check = (name: string, host?: string): CronJobCreate => ({
  name, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 300_000 },
  check: { run: `./watch-${name}.sh`, ...(host ? { host } : {}) },
  executor: { type: 'session', config: { target: 'task-watch', prompt: 'Read what changed' } },
})

let ids: { own: string; local: string; other: string }

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ hosts: { 'cloud-box': { hostname: 'cloud-box.invalid' }, devbox: { hostname: 'dev.invalid' } }, ...OWN_ROW_ON } as never)
  state = makeState()
  setCronService({
    list: (o: Parameters<typeof ops.list>[1]) => ops.list(state, o),
    placeClocks: (host: string, o: Parameters<typeof placeClocks>[2]) => placeClocks(state, host, o),
    settleClocks: (host: string, reply: Parameters<typeof settleClocks>[2]) => settleClocks(state, host, reply),
    revertClocks: (host: string, handed: readonly string[]) => revertClocks(state, host, handed),
  } as never)
  __setClockPlacementDepsForTesting({
    hosts: async () => new Set(['cloud-box', 'devbox']),
    getTask: async (id) => ({ id, phase: 'IN_PROGRESS' }),
    sessionsForTask: async () => [], connected: async () => true, routineStart: undefined, portable: undefined, offline: undefined,
  })
  ids = {
    own: (await ops.add(state, check('own-watch', 'cloud-box'))).id,
    local: (await ops.add(state, check('local-watch'))).id,
    other: (await ops.add(state, check('dev-watch', 'devbox'))).id,
  }
})

afterEach(async () => {
  setCronService(null)
  __setClockPlacementDepsForTesting(null)
  _resetClockPlacementForTest()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

const idsOf = (c: Awaited<ReturnType<typeof compileTriggersForHost>>) => (c?.payload.triggers ?? []).map((t) => t.id).sort()

describe('a check routine on the own row', () => {
  it('is armed in the push for `__local__`, with the local checks and never another host\'s', async () => {
    const set = await asMachine('machine-b', () => compileTriggersForHost('__local__', { clock: 'yes' }))
    expect(idsOf(set)).toEqual([ids.own, ids.local].sort())
  })

  it('the row\'s own push (it never connects) is not what arms it, and a push for another host takes none of it', async () => {
    const other = await asMachine('machine-b', () => compileTriggersForHost('devbox', { clock: 'yes' }))
    expect(idsOf(other)).toEqual([ids.other])
  })

  it('stays out of the push for `__local__` on the machine whose row it is not, and with the experiment off', async () => {
    const a = await asMachine('machine-a', () => compileTriggersForHost('__local__', { clock: 'yes' }))
    expect(idsOf(a)).toEqual([ids.local])
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    const off = await asMachine('machine-b', () => compileTriggersForHost('__local__', { clock: 'yes' }))
    expect(idsOf(off)).toEqual([ids.local])
  })
})
