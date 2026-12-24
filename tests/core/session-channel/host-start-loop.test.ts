/**
 * A host replica's session side, at its start, holds its loop thread no longer than the loop budget
 * in the emitter's whole rows and the fact log's read and compaction, on the rows of a busy dev
 * host (tests/helpers/real-size-home.ts fillHostReplicaSessions: 8,300 sessions, 872 of them the
 * sessions it judges, the rows its emitter keeps).
 *
 * 2026-12-14, startHostSessions on that fixture, by turn of the loop (a CPU profile split at a probe
 * timer's turns): the emitter's start wrote every own row whole in one turn, 116 ms of loop CPU
 * (123 ms at a restart; its JSON copy and the log's record each row), and at a restart the fact
 * log's compaction of what the first start left read, parsed and wrote it back in one turn, 157 ms.
 * The clouddev host server's start (its CPU profile, 2026-12-14T09:55Z) held its loop 1,948 ms with
 * these among its samples. The store's own read at that start (session-tracker.ts) is not judged here.
 *
 * Here: the own rows as host-boot.ts ownRows reads them, a real FactLog in a directory of its own,
 * the real emitter; then the log closed and opened again, as a restart finds it, compacted, and the
 * emitter started over it, which sends only the rows the leader does not have (said-rows.ts). A
 * probe timer reads the loop thread's CPU clock (tests/helpers/thread-cpu.ts) at each turn; the
 * longest turn of each step is held to the loop budget (src/core/sqlite-loop-budget.ts, 25 ms).
 *
 * Linux only, as the other real-size guards (the fixture's store).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-start-loop', { CLOUD_MODE: false }))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { LOOP_SQLITE_BUDGET_MS } from '../../../src/core/sqlite-loop-budget.js'
import type { SessionRecord } from '../../../src/core/types.js'
import { fillHostReplicaSessions, HOST_JUDGED_ROWS, REPLICA_HOST } from '../../helpers/real-size-home.js'
import { threadCpuIsPrecise, threadCpuMs } from '../../helpers/thread-cpu.js'

const ENV = ['WALNUT_ROLE', 'WALNUT_HOST_KEY'] as const
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
let own: SessionRecord[] = []
let dir = ''

/**
 * The longest turn of the loop, in its thread's CPU, while `run` runs. The heap is collected first:
 * the fixture leaves 150 MB or more behind, and its full collection, when it fell in a part measured
 * here, was counted as the work's (2026-12-24, on a busy host: the longest turn of 60 parts, 16.4 ms
 * of an 8 ms slice, held one; collected first, 12.4 ms). What `run` allocates is still collected in it.
 */
async function longestTurn<T>(run: () => Promise<T>): Promise<{ value: T; turnMs: number; turns: number }> {
  (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true)
  let last = threadCpuMs()!
  let turnMs = 0
  let turns = 0
  const tick = () => { const now = threadCpuMs()!; turnMs = Math.max(turnMs, now - last); last = now; turns++ }
  const probe = setInterval(tick, 1)
  try {
    const value = await run()
    tick()
    return { value, turnMs, turns }
  } finally {
    clearInterval(probe)
  }
}

beforeAll(async () => {
  if (process.platform !== 'linux') return
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = REPLICA_HOST
  _resetServerRoleForTesting()
  await fillHostReplicaSessions()
  // As host-boot.ts ownRows reads them: whole, prompts included.
  const { listSessions, withPromptFields } = await import('../../../src/core/session-tracker.js')
  const { rowOwnedHere } = await import('../../../src/core/sessions/session-row-owner.js')
  own = (await listSessions()).filter((r) => rowOwnedHere(r, REPLICA_HOST)).map(withPromptFields)
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-host-start-loop-'))
}, 600_000)

afterAll(async () => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
})

describe.skipIf(process.platform !== 'linux')('a host replica\'s session side at its start, on a busy dev host\'s rows', () => {
  // Run once, whatever --retry the run was given.
  it.runIf(threadCpuIsPrecise)('the emitter\'s whole rows and the fact log\'s read and compaction each hold the loop no longer than the budget', { timeout: 300_000, retry: 0 }, async () => {
    // The rows this host judges (sessions/session-row-owner.ts rowOwnedHere): its own sessions.
    expect(own.length).toBe(HOST_JUDGED_ROWS)
    const { FactLog } = await import('../../../src/core/session-channel/fact-log.js')
    const { createHostEmitter } = await import('../../../src/core/session-channel/host-emitter.js')
    const { HEAL_ROWS, SaidRows } = await import('../../../src/core/session-channel/said-rows.js')
    const walnutId = '0f1e2d3c4b5a69788796a5b4c3d2e1f0'
    const bus = { subscribe: () => {}, unsubscribe: () => {} }

    // The first start: every own row whole, then written out.
    const log = await FactLog.open({ dir, walnutId, durable: false })
    const side = { channel: null, hostKey: REPLICA_HOST, ownRows: async () => own, bus, rowListener: () => {}, liveListener: () => {} }
    const emitter = createHostEmitter({ ...side, log, said: await SaidRows.open({ dir, walnutId, logId: log.logId, head: log.head }) })
    const start = await longestTurn(async () => { await emitter.start(); await log.flush() })
    emitter.stop()
    const save = await longestTurn(() => emitter.saveSaid())
    const head = log.head
    await log.close()

    // A restart: the log opened again (its file read whole), and compacted.
    const reopen = await longestTurn(() => FactLog.open({ dir, walnutId, durable: false }))
    const again = reopen.value
    const compact = await longestTurn(() => again.compact())
    const kept = await again.read(0)
    const second = createHostEmitter({ ...side, log: again, said: await SaidRows.open({ dir, walnutId, logId: again.logId, head: again.head }) })
    const restart = await longestTurn(async () => { await second.start(); await again.flush() })
    second.stop()
    await second.saveSaid()
    const sentAgain = again.head - head
    await again.close()

    const report = `[host start] whole rows: ${start.turnMs.toFixed(1)} ms longest of ${start.turns} turns; open: ${reopen.turnMs.toFixed(1)} ms of ${reopen.turns}; compaction: ${compact.turnMs.toFixed(1)} ms of ${compact.turns}; what was said: ${save.turnMs.toFixed(1)} ms of ${save.turns}; restart: ${restart.turnMs.toFixed(1)} ms of ${restart.turns}, ${sentAgain} rows (${own.length} own rows, ${head} records, ${kept.length} kept)`
    console.info(report)
    // What the start wrote: each own row whole once, and the compaction kept them.
    expect(head).toBe(own.length)
    expect(kept.length).toBe(own.length)
    // The restart, with nothing changed: the few rows each start sends again, and no other.
    expect(sentAgain).toBe(HEAL_ROWS)
    expect(start.turnMs, `${report}: the emitter's whole rows`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
    expect(reopen.turnMs, `${report}: the log's open`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
    expect(compact.turnMs, `${report}: the log's compaction`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
    expect(save.turnMs, `${report}: writing down what was said`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
    expect(restart.turnMs, `${report}: the restart's rows`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
  })
})
