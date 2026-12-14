/**
 * A host replica's start holds the loop with no synchronous SQLite call on the session store's file
 * past the loop budget (src/core/sqlite-loop-budget.ts), on a store of a busy dev host's size whose file is cold,
 * as a start finds it. The leader's start: session-store-boot-budget.test.ts, whose header says what
 * is driven and judged; here the same, as a host replica (the program clouddev runs: its role a
 * replica, placed on a host, running its own sessions), over clouddev's counts
 * (tests/helpers/real-size-home.ts fillHostReplicaSessions), plus the sessions copy's first round
 * after the start (the manifest step, whose local keys read every id and the host's own).
 *
 * 2026-12-13, clouddev's restart: the store's one full scan held its loop 3,729 ms 6 s after it
 * listened (8,317 rows, 45 MB of payload; a copy never gets the text-rows index nor the strip, so
 * the scan reads every row through the guarded SQL), and the copy round's id read 54 ms.
 *
 * Linux only, as that test.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-store-boot-budget-host', { CLOUD_MODE: false }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// The health monitor's tick, the real one: each periodic job's function as the start scheduled it.
const ticks = vi.hoisted(() => new Map<string, (ctx: import('../../src/core/periodic-task.js').TickContext) => Promise<void> | void>())
vi.mock('../../src/core/periodic-task.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/periodic-task.js')>()
  return { ...real, runPeriodic: (...a: Parameters<typeof real.runPeriodic>) => { ticks.set(a[0], a[3]); return real.runPeriodic(...a) } }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _countLoopSqliteCallsForTesting, _loopSqliteCountedForTesting, _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting } from '../../src/core/sqlite-loop-budget.js'
import { _resetServerRoleForTesting } from '../../src/core/server-role.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import type { SessionRecord } from '../../src/core/types.js'
import { callsOnFile, longestLoopHold, loopDriver, loopVerdict, type LoopBaseline, type LoopHold } from '../helpers/loop-sqlite-verdict.js'
import { evictFromOsCache, fillHostReplicaSessions, HOST_SESSION_ROWS, REPLICA_HOST } from '../helpers/real-size-home.js'
import { sessionStoreBootDrive } from '../helpers/session-store-boot-drive.js'

/** Calls on the session store's file still over the budget in a host replica's start. DO NOT raise a number or add a caller. */
const BASELINE: LoopBaseline = {}

const ENV = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY', 'WALNUT_DAEMON_DIR', 'WALNUT_WALNUT_ID', 'OPEN_WALNUT_HOME'] as const
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
/** The replica's own run dir (replica/boot-guard.ts: never the machine's own Walnut's). */
let runDir = ''
const driver = loopDriver(/session-store-boot-budget-host\.test/)
/** Every row as stored after the fill (the leader's manifest is made of them). */
let stored: SessionRecord[] = []

/** The longest gap between two turns of the loop while the fixture was built (reported). */
let fillHold: LoopHold | null = null

beforeAll(async () => {
  if (process.platform !== 'linux') return
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const k of ENV) delete process.env[k]
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = REPLICA_HOST
  _resetServerRoleForTesting()
  // The fill's own hold of the loop, the test harness's, reported apart from the start's (BootRun.importHold, driveHold).
  fillHold = (await longestLoopHold(async () => fillHostReplicaSessions(), () => 'fillHostReplicaSessions')).longest
  const tracker = await import('../../src/core/session-tracker.js')
  stored = await tracker.listSessions()
  // The host replica program (it keeps the copies and runs its own sessions), with what its boot
  // guard asks of it: a run dir and a data dir of its own, and the id of the Walnut it follows.
  process.env.WALNUT_PLACEMENT = 'host'
  process.env.WALNUT_HOST_SERVER = '1'
  runDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-boot-run-')))
  process.env.WALNUT_DAEMON_DIR = runDir
  process.env.WALNUT_WALNUT_ID = '0f1e2d3c4b5a69788796a5b4c3d2e1f0'
  process.env.OPEN_WALNUT_HOME = WALNUT_HOME
  _resetServerRoleForTesting()
  const { buildLateIndexesNow } = await import('../../src/lib/sqlite-late-index.js')
  await buildLateIndexesNow()
  const sdb = await import('../../src/core/session-db.js')
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  const { _resetSessionsCopyForTesting } = await import('../../src/core/replication/kinds/sessions.js')
  _resetSessionsCopyForTesting()
}, 600_000)

afterAll(async () => {
  _resetBlockingCallsForTesting()
  setWalCheckpointsOffLoop(false)
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (runDir) await fsp.rm(runDir, { recursive: true, force: true }).catch(() => {})
})

/** Run once, whatever --retry the run was given (main's CI runs the slow tier with --retry=2): a start over the budget one run in three is over it. */
const RUN_ONCE = { timeout: 600_000, retry: 0 }

describe.skipIf(process.platform !== 'linux')('a host replica\'s start, on a session store of a busy dev host\'s size, its file cold', () => {
  it('no synchronous SQLite call on the session store\'s file holds the loop past the budget', RUN_ONCE, async () => {
    const sdb = await import('../../src/core/session-db.js')
    const { projectSession, sessionCopyHash, sessionsFollower } = await import('../../src/core/replication/kinds/sessions.js')
    const manifest = stored.map((r) => ({ k: r.claudeSessionId, h: sessionCopyHash(projectSession(r)) }))
    expect(await evictFromOsCache([sdb.SESSION_DB_PATH, `${sdb.SESSION_DB_PATH}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
    setWalCheckpointsOffLoop(true)
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
    _setLoopSqliteStorageClockForTesting()
    _countLoopSqliteCallsForTesting(sdb.SESSION_DB_PATH)
    let removed = -1
    const run = await sessionStoreBootDrive(driver, 'host start', ticks, null, async () => {
      // The copy's first round after the start: the leader's manifest of every row as it stands.
      const r = await sessionsFollower().sync({ entries: manifest, keep: [], leftOut: [] }) as { ok: boolean; removed?: number }
      expect(r.ok).toBe(true)
      removed = r.removed ?? 0
    })
    expect(run.rows).toBe(HOST_SESSION_ROWS)
    expect(removed).toBe(0)
    const judged = _loopSqliteCountedForTesting()
    // Self-check: the file filter matched the store's calls (an empty BASELINE alone proves nothing). Their
    // bytes are not asserted here: a host replica's loop reads its file off the loop now, its few calls
    // there read 0 to 4 KB in all (2026-12-14); the leader's guard asserts them.
    expect(judged.calls, 'calls counted on the session store\'s file').toBeGreaterThan(0)
    // Every call on the store's file, whoever made it; the calls on other files are the other guards'.
    const { problems, report } = loopVerdict(callsOnFile(driver.seenByFile, sdb.SESSION_DB_PATH), BASELINE)
    console.info(`[host start] ${JSON.stringify({ ...run, fillHold, judged })}\n${report}`)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])
  })
})
