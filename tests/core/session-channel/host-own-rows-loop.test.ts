/**
 * A host replica's read of its own rows whole (host-boot.ts ownSessionRows: the emitter's start, its
 * resync, the channel, the judged lines and the stale repair read them) holds its loop thread no
 * longer than the loop budget, on the rows of a busy dev host with their spawn prompts.
 *
 * 2026-12-15T14:49Z, clouddev's host replica's start (build 68ba6d054, its stall records): the read
 * held the loop 458 and 232 ms in one go (ownRows < withPromptFields: a whole record read and parsed
 * for each own row with a prompt, every row in one turn). The busy dev host's fixture
 * (tests/helpers/real-size-home.ts fillHostReplicaSessions) holds no prompts, so the start's guard
 * (host-start-loop.test.ts) never saw it: here each row this host judges gets a spawn prompt, about
 * 20 KB (the prompts were 78% of the Mac's payload bytes on 2026-11-25, session-prompts.ts, so about
 * 3.5 times this fixture's own payloads of 7.5 KB). They are written as a host's writer writes a
 * new prompt, in the row's payload; a row whose prompt the split moved to its own table reads it
 * from there instead, a shape not measured here.
 *
 * A probe timer reads the loop thread's CPU clock (tests/helpers/thread-cpu.ts) at each turn; the
 * longest turn is held to the loop budget (src/core/sqlite-loop-budget.ts, 25 ms). Linux only, as the
 * other real-size guards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-own-rows-loop', { CLOUD_MODE: false }))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { LOOP_SQLITE_BUDGET_MS } from '../../../src/core/sqlite-loop-budget.js'
import { fillHostReplicaSessions, HOST_JUDGED_ROWS, REPLICA_HOST, rng, size, text } from '../../helpers/real-size-home.js'
import { threadCpuIsPrecise, threadCpuMs } from '../../helpers/thread-cpu.js'

const ENV = ['WALNUT_ROLE', 'WALNUT_HOST_KEY'] as const
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const PROMPT_CHARS = 20_000

/** The longest turn of the loop, in its thread's CPU, while `run` runs. */
async function longestTurn<T>(run: () => Promise<T>): Promise<{ value: T; turnMs: number; turns: number }> {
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
  const { judged } = await fillHostReplicaSessions()
  // Each own row's spawn prompt, as this host's own writer stores it (in its own rows of the file).
  const sdb = await import('../../../src/core/session-db.js')
  const { getSessionByClaudeIdSync, _dropSessionStoreCacheForTesting } = await import('../../../src/core/session-tracker.js')
  const r = rng(73)
  for (let b = 0; b < judged.length; b += 100) {
    const rows = judged.slice(b, b + 100).map((sid) => getSessionByClaudeIdSync(sid)!)
    sdb._asCopyWriterForTesting((handle) => {
      for (const row of rows) sdb.putSessionRow(handle, row, { appliedAppendSystemPrompt: text(r, size(r, PROMPT_CHARS)) })
    })
  }
  _dropSessionStoreCacheForTesting()
}, 600_000)

afterAll(async () => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.skipIf(process.platform !== 'linux')('a host replica\'s read of its own rows whole, on a busy dev host\'s rows with their prompts', () => {
  // Run once, whatever --retry the run was given.
  it.runIf(threadCpuIsPrecise)('holds the loop no longer than the budget', { timeout: 300_000, retry: 0 }, async () => {
    const { ownSessionRows } = await import('../../../src/core/session-channel/host-boot.js')
    const { listSessions } = await import('../../../src/core/session-tracker.js')
    await listSessions() // The store's own load is not judged here.
    const first = await longestTurn(() => ownSessionRows(REPLICA_HOST))
    const again = await longestTurn(() => ownSessionRows(REPLICA_HOST))
    const report = `[own rows] ${first.value.length} own rows whole: ${first.turnMs.toFixed(1)} ms longest of ${first.turns} turns, again ${again.turnMs.toFixed(1)} ms of ${again.turns}`
    console.info(report)
    // Every row this host judges, each whole: its prompt in it.
    expect(first.value).toHaveLength(HOST_JUDGED_ROWS)
    expect(first.value.every((row) => (row.appliedAppendSystemPrompt?.length ?? 0) > 0)).toBe(true)
    expect(first.turnMs, report).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
    expect(again.turnMs, report).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
  })
})
