/**
 * A leader's start holds the loop with no synchronous SQLite call on the session store's file past
 * the loop budget (src/core/sqlite-loop-budget.ts) but the one-session calls BASELINE names, each
 * under its cap, on a store of a real user's size whose file is cold, as a start finds it. The host replica's start: session-store-boot-budget-host.test.ts.
 *
 * 2026-12-13: the store's one full scan held a host's loop 3,729 ms 6 s after it listened (8,317
 * rows, 45 MB of payload, its file cold) and the Mac's 398 ms at +3 s; the orphan scan by status
 * held the Mac's 282 ms at +33 s. This starts the real server (startServer, only the Claude CLI and
 * the local daemon's file reader stood in for) over a home of the Mac's size
 * (tests/helpers/real-size-home.ts fillSessions), its sessions file dropped from the OS cache, and
 * judges EVERY outermost SQLite call on that file on the loop thread, whoever makes it, by the test
 * clocks (CPU, bytes read, bytes fetched from storage): through the start, the store's first load
 * (whichever reader asks first; the test asks too, in case no boot step did), the start's later steps
 * (its heal chain, the leader side of the session channels and the runtime seed they arm), the health
 * monitor's first tick (the real one), the prompt maintenance the start arms 2 minutes out
 * (session-prompt-jobs.ts runPromptJob, run by the drive and never by the start's timer) and whatever lands until the server stops
 * (tests/helpers/session-store-boot-drive.ts). BASELINE names what is still over, with its reason and
 * a cap on one call; it may only shrink. The guard judged calls, or it proves nothing: it counts them.
 *
 * Linux only (the clocks read /proc/thread-self/io; the file is dropped with posix_fadvise).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-store-boot-budget'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// The health monitor's tick, the real one: each periodic job's function as the start scheduled it.
const ticks = vi.hoisted(() => new Map<string, (ctx: import('../../src/core/periodic-task.js').TickContext) => Promise<void> | void>())
vi.mock('../../src/core/periodic-task.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/periodic-task.js')>()
  return { ...real, runPeriodic: (...a: Parameters<typeof real.runPeriodic>) => { ticks.set(a[0], a[3]); return real.runPeriodic(...a) } }
})

// The prompt maintenance the start arms PROMPT_JOB_DELAY_MS (2 min) out runs once, in the drive (below),
// where this guard judges it: the start's timer is noted, never run. The timer is wall time, and the
// drive's last step comes when the start's steps are done: 2 min 34 s to 6 min 54 s after the store's
// open on clouddev (2026-12-15, main's tree and this one alike), so the timer swept the rows first
// and the drive's own run found none.
const armedPromptJobs = vi.hoisted(() => [] as number[])
vi.mock('../../src/core/session-prompt-jobs.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/session-prompt-jobs.js')>()
  return { ...real, armPromptJob: (delayMs: number = real.PROMPT_JOB_DELAY_MS) => { armedPromptJobs.push(delayMs) } }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _countLoopSqliteCallsForTesting, _loopSqliteCountedForTesting, _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting } from '../../src/core/sqlite-loop-budget.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import { callsOnFile, longestLoopHold, loopDriver, loopVerdict, type LoopBaseline, type LoopHold } from '../helpers/loop-sqlite-verdict.js'
import { evictFromOsCache, fillSessions, SESSION_ROWS } from '../helpers/real-size-home.js'
import { sessionStoreBootDrive } from '../helpers/session-store-boot-drive.js'

/**
 * Calls on the session store's file still over the budget in a leader's start, all of one session
 * each (no scan, no payload read for nothing): its B-tree and text pages fetched from a cold file,
 * over the storage clock's 32 KB, each call under its cap. DO NOT raise a number or a cap, or add a caller.
 */
const BASELINE: LoopBaseline = {
  // Each cap: the entry's heaviest call when the cap was set (2026-12-14), bytes read x2 and CPU
  // max(x3, 50 ms) (HeaviestCap); bytes from storage are reported, not capped.
  'runLocked session-db.ts': [35, 'one session\'s write section, or a batch of the health monitor\'s orphan drain (session-health-monitor.ts ORPHAN_DRAIN_BATCH rows): its rows and the pages of their indexes, from a cold file', { cpuMs: 72, readKb: 136 }],
  'decodePrompts session-db.ts': [22, 'one session\'s whole record, once a start (the decode cache holds it after): its prompt hashes from their covering index (4 KB read, up to 72 KB fetched from the cold file) and its texts (24 KB read, 92 KB fetched), 2026-12-14', { cpuMs: 50, readKb: 128 }],
}

const driver = loopDriver(/session-store-boot-budget\.test/)
/** Rows whose prompt_text_refs the prompt maintenance fills, and sessions whose prompt rows it sweeps (evidence/sess-boot/prompt-job-copy-counts.txt). */
const NULL_REFS_ROWS = Math.round(SESSION_ROWS * 7_427 / 8_330)
const ORPHAN_PROMPT_SESSIONS = 300

/** The longest gap between two turns of the loop while the fixture was built (reported). */
let fillHold: LoopHold | null = null

beforeAll(async () => {
  if (process.platform !== 'linux') return
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  // The fill's own hold of the loop, the test harness's, reported apart from the start's (BootRun.importHold, driveHold).
  fillHold = (await longestLoopHold(async () => fillSessions(), () => 'fillSessions')).longest
  // The fill's pids are made up: no process of this machine is named by a row the start reads.
  const tracker = await import('../../src/core/session-tracker.js')
  await tracker.scrubInheritedSessionPids(() => false, { home: WALNUT_HOME, productionHomes: [] })
  // The scrub leaves every running and idle row of this machine with no pid: what a host start finds after
  // a restart (every pid of the last run dead). The health monitor's first tick drains them (the orphan
  // dead-pool, session-health-monitor.ts) inside the drive, where this guard judges it.
  const sdb = await import('../../src/core/session-db.js')
  // What the prompt maintenance finds to do (it runs in the drive): rows written before the prompt
  // split, their prompt_text_refs NULL, at a real store's share (a host's copy, 2026-12-14: 7,427 of
  // 8,330, its oldest), and the prompt rows of sessions since deleted, so its fill and its sweep run
  // their batches here (that copy had none of those; 300 sessions of them).
  const handle = sdb.getDb()!
  handle.prepare(`UPDATE sessions SET ${sdb.PROMPT_TEXT_REFS_COLUMN} = NULL WHERE rowid IN (SELECT rowid FROM sessions ORDER BY rowid LIMIT ?)`).run(NULL_REFS_ROWS)
  const ghost = handle.prepare("INSERT INTO session_prompts (claude_session_id, field, body, sha256, updated_at) VALUES (?, 'appliedAppendSystemPrompt', ?, ?, '2026-11-01T00:00:00.000Z')")
  handle.transaction(() => { for (let i = 0; i < ORPHAN_PROMPT_SESSIONS; i++) ghost.run(`deleted-${i}`, 'x'.repeat(2_000 + (i % 7) * 300), `sha-${i}`) })()
  // The indexes a store gets after its open (sqlite-late-index.ts): every start after the first two
  // minutes of a build finds them.
  const { buildLateIndexesNow } = await import('../../src/lib/sqlite-late-index.js')
  await buildLateIndexesNow()
  sdb.getDb()!.pragma('wal_checkpoint(TRUNCATE)')
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
}, 600_000)

afterAll(async () => {
  _resetBlockingCallsForTesting()
  setWalCheckpointsOffLoop(false)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** Run once, whatever --retry the run was given (main's CI runs the slow tier with --retry=2): a start over the budget one run in three is over it. */
const RUN_ONCE = { timeout: 600_000, retry: 0 }

describe.skipIf(process.platform !== 'linux')('a leader\'s start, on a session store of a real user\'s size, its file cold', () => {
  it('no synchronous SQLite call on the session store\'s file holds the loop past the budget, but the one-session calls BASELINE names', RUN_ONCE, async () => {
    const sdb = await import('../../src/core/session-db.js')
    const { sessionRunner } = await import('../../src/providers/claude-code-session.js')
    vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
    expect(await evictFromOsCache([sdb.SESSION_DB_PATH, `${sdb.SESSION_DB_PATH}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
    setWalCheckpointsOffLoop(true)
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
    _setLoopSqliteStorageClockForTesting()
    _countLoopSqliteCallsForTesting(sdb.SESSION_DB_PATH)
    armedPromptJobs.length = 0
    const run = await sessionStoreBootDrive(driver, 'leader start', ticks, 'health-monitor.check', async () => {
      // The leader's prompt maintenance, which the start arms PROMPT_JOB_DELAY_MS (2 min) out
      // (session-prompt-jobs.ts armPromptJob): run here as the timer runs it, the armed one never run.
      const jobs = await import('../../src/core/session-prompt-jobs.js')
      expect(armedPromptJobs, 'the start armed its prompt maintenance').toContain(jobs.PROMPT_JOB_DELAY_MS)
      jobs.disarmPromptJob()
      const job = await jobs.runPromptJob()
      expect(job.swept, 'prompt rows the sweep removed').toBe(ORPHAN_PROMPT_SESSIONS)
    })
    expect(run.rows).toBe(SESSION_ROWS)
    const judged = _loopSqliteCountedForTesting()
    // Self-check: calls on the store's file were seen (bytes from storage are reported, not asserted:
    // they hang on the device's readahead).
    expect(judged.calls, 'calls counted on the session store\'s file').toBeGreaterThan(0)
    // Every call on the store's file, whoever made it; the calls on other files are the other guards'.
    const { problems, report } = loopVerdict(callsOnFile(driver.seenByFile, sdb.SESSION_DB_PATH), BASELINE)
    console.info(`[leader start] ${JSON.stringify({ ...run, fillHold, judged })}\n${report}`)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])
  })
})
