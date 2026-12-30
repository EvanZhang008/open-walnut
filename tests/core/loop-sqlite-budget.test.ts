/**
 * No synchronous SQLite call on the server's loop thread holds it past the loop budget
 * (src/core/sqlite-loop-budget.ts), on data of a real user's size.
 *
 * While one runs, every route waits. On the Mac on 2026-12-12 (load about 100): 50 loop stalls in
 * 130 minutes, 28.5 s in all, and the stall lines named 14.2 s of synchronous SQLite: a spelling
 * lookup's count over the whole vocabulary (1,494 ms in one call), the applied-ops ledger's prune
 * inside a write (1,000 ms), a task write fingerprinting all 8,930 rows (160 ms), a host's recent
 * sessions read with whole payloads (439 ms), the store's full scan (481 ms) and more.
 *
 * This builds a home of that size (tests/helpers/real-size-home.ts) and runs each store's calls as
 * the server runs them, with the blocking-call ledger judging every outermost call on this thread
 * by two clocks a loaded machine does not lengthen: its CPU time, and the bytes it read from its
 * files (Linux; a page the Mac's disk must fetch is what CPU time misses). A drive that models a
 * start drops its files from the OS cache first and adds a third clock, the bytes fetched from
 * storage (src/core/sqlite-loop-budget.ts). A caller over the budget fails the test unless BASELINE
 * names it, with at most that many calls.
 *
 * The verdict keeps a margin, because the clocks differ a little between machines (a CI runner, a
 * dev host at load 40 or 150): only bytes read are the same on every Linux machine, CPU time is not.
 *  - a caller not in BASELINE fails only when a call of it is over the budget;
 *  - a BASELINE caller fails when more of its calls reach half the budget than its number allows
 *    (the number is its calls from a quarter of the budget, as measured when it was set), and must
 *    leave BASELINE once its heaviest call is under half the budget on both clocks; between half
 *    and the budget it neither fails nor leaves;
 *  - the heaviest caller under the budget that BASELINE does not name is printed, with its headroom.
 * BASELINE may only shrink, but for one case: the commit that first drives a path this test never
 * drove may add the callers it finds over, each named with its reason (never a call that got
 * slower). A new caller, or more calls of one, means synchronous SQLite on the loop that needs a fix: a cheaper statement (an index, a bounded count, fewer columns), a read on a
 * worker (src/lib/sqlite-read-worker.ts), or smaller batches. Never a raised budget.
 *
 * Linux only: the bytes clock reads /proc/thread-self/io, and several callers are over the budget
 * on that clock alone (a full scan whose rows the CPU decodes quickly still waits for every page on
 * the Mac's disk), so on another OS the same BASELINE would not hold. It is skipped there.
 *
 * Time: building the home is most of it (about 140 s at load 80 and 220 s at load 130, in beforeAll,
 * whose timeout is for that build); each test's own timeout is about ten times what it takes at load 80.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-loop-sqlite-budget'))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting } from '../../src/core/sqlite-loop-budget.js'
import { loopDriver, loopVerdict, sectionsNotNamed, type LoopBaseline } from '../helpers/loop-sqlite-verdict.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import { BUSY_HOST, evictFromOsCache, fillLedger, fillSearchIndex, fillSessions, fillTasks, fillThreads } from '../helpers/real-size-home.js'

/**
 * Callers still over the budget in this scenario: how many of their calls may reach half of it, and
 * why they are slow (the family of the 2026-12-12 stall lines). DO NOT raise a number or add a caller.
 */
const BASELINE: LoopBaseline = {
  // Each cap: the entry's heaviest call when the cap was set (2026-12-14), bytes read x2 and CPU
  // max(x3, 50 ms) (HeaviestCap); bytes from storage are reported, not capped.
  // Sessions (session-db.ts, session-tracker.ts).
  'sessionCacheRows session-db.ts': [1, 'the store\'s load in place: a server\'s fallback once its load off the loop failed or gave up, and every load of a hook or the CLI (2026-12-14 here: 84 ms CPU, 20 MB read; on a host\'s cold copy 4.6 to 5.6 s)', { cpuMs: 250, readKb: 40_200 }],
  // Its cap set again 2026-12-18, once the prompt strip's batch stopped reading every payload (20 MB
  // on this home): the heaviest call is now the 300-row status batch below (1,008 KB read), the
  // section labelled tracker.batch-update (the verdict asserts the label).
  'runLocked session-db.ts': [1, 'write sections of hundreds of rows in one transaction (tracker.batch-update: a status batch of 300 sessions)', { cpuMs: 500, readKb: 2_100 }],
  // Tasks (task-manager.ts).
  'loadInPlace task-manager.ts': [1, 'the store\'s full load where it still reads on the loop (loadStore, or a reload\'s end): every reload outside a server (the CLI, a hook: this drive is not in server mode); in a server (tests/core/task-store-reload-off-loop.test.ts) only past CATCH_UP_IN_PLACE_ABOVE_ROWS rows changed or where the change log cannot answer, when a reload lost to commits, failed or ran out of RELOAD_BUDGET_MS, when a writer was first to the store (it loads inside its file lock) or waited out its bound there, and with WALNUT_TASK_BOOT_LOAD_OFF_LOOP=0 or WALNUT_TASK_RELOAD_OFF_LOOP=0', { cpuMs: 420, readKb: 110_000 }],
  'listTasksSlim task-manager.ts': [1, 'the slim list with the store cache cold (after another connection\'s commit): a full scan of every task row', { cpuMs: 300, readKb: 150_000 }],
  // Threads.
  'mutateNow threads-sync.ts': [3, 'each write parses the whole node and writes it in its transaction', { cpuMs: 190, readKb: 256 }],
  // The applied-ops ledger, its prune driven as a start finds the file (first driven cold
  // 2026-12-12): its rows are read ahead on a worker (287 batches over the budget before, max 196 KB
  // from storage), and what is left is a batch's b-tree rebalancing, which fetches neighbour pages
  // no row read names (about 15 in the heaviest batch).
  'pruneLedgerStep ledger.ts': [60, 'a batch\'s b-tree rebalancing fetches sibling and interior pages from storage', { cpuMs: 50, readKb: 900 }],
}

const { drive, seen } = loopDriver(/loop-sqlite-budget\.test/)

/** The search index file, beside the stores (the server's own lives at the home's top). */
let searchFile = ''
let sessionIds: string[] = []
let threads: { big: string; threadId: string }

beforeAll(async () => {
  if (process.platform !== 'linux') return
  process.env.WALNUT_THREADS_SQLITE = '1'
  sessionIds = await fillSessions()
  await fillTasks()
  threads = await fillThreads()
  await fillLedger(60_000, 600)
  searchFile = path.join(WALNUT_HOME, 'search.sqlite')
  await fillSearchIndex(searchFile)
  const { upsertAttachmentText } = await import('../../src/core/notes-index.js')
  const { rng, text, size } = await import('../helpers/real-size-home.js')
  const r = rng(13)
  for (let i = 0; i < 1500; i++) upsertAttachmentText({ path: `attachments/doc-${i}.pdf`, content_hash: `h${i}`, text: text(r, size(r, 20_000)), method: 'pdftotext', status: 'ok', mtime: new Date().toISOString(), size: 1000 + i })
  // As the server runs (src/core/sqlite-wal-checkpoint.ts): a commit never copies the WAL into the
  // file on this thread, so a call is judged by its own pages, never by a checkpoint it crossed.
  setWalCheckpointsOffLoop(true)
  installBlockingCallTiming()
  _setLoopSqliteBudgetForTesting({ testClocks: true })
}, 600_000)

afterAll(() => {
  _resetBlockingCallsForTesting()
  setWalCheckpointsOffLoop(false)
  delete process.env.WALNUT_THREADS_SQLITE
})

describe.skipIf(process.platform !== 'linux')('synchronous SQLite on the loop thread, on a home of a real user\'s size', () => {
  it('sessions: the store\'s reads and writes', async () => {
    const sdb = await import('../../src/core/session-db.js')
    const st = await import('../../src/core/session-tracker.js')
    const jobs = await import('../../src/core/session-prompt-jobs.js')
    // A restart: the connection and the store cache are new, and the server's store reads its full
    // loads off the loop (server.ts enterSessionStoreServerMode).
    sdb.closeDb()
    st._resetSessionTrackerForTesting()
    st.enterSessionStoreServerMode()
    const since = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    await drive('sessionCacheRows', () => st.listSessions())
    // The load in place, on the loop: a server's fallback once its load off the loop failed or gave
    // up, and every load of a process that never enters server mode (a hook, the CLI). Driven once.
    sdb.closeDb()
    st._resetSessionTrackerForTesting()
    await drive('scanInPlace', () => st.listSessions())
    st.enterSessionStoreServerMode()
    await drive('listRecentSessionsOnHost', () => st.listRecentSessionsOnHost(BUSY_HOST, since(30)))
    // Host learning, as each session's recap and the boot catch-up run it (host-learning.ts): the
    // hosts that reported overviews, each host's count, and the busy host's newest lines.
    await drive('hostsWithSessionOverviews', () => st.hostsWithSessionOverviews())
    for (const host of [BUSY_HOST, '__local__']) await drive('hostSessionOverviewCount', () => st.hostSessionOverviewCount(host))
    await drive('hostSessionsWithOverview', () => st.hostSessionsWithOverview(BUSY_HOST, 50))
    await drive('listOrphanCandidates', () => st.listOrphanCandidates())
    await drive('listRecentSessionRecords', () => st.listRecentSessionRecords(400))
    await drive('runLocked', () => st.batchUpdateSessionRecords(sessionIds.slice(0, 300), { activity: 'Checking the health of the session' }))
    // The leader's open of a stripped store: no batch.
    expect((await drive('promptBatch', () => jobs.runPromptPass('strip'))).batches).toBe(0)
    await drive('sweepSessionPrompts', () => jobs.sweepSessionPrompts())
    // The strip with rows to move: 400 rows a build before the split wrote, their texts in the
    // payload. Kept apart from the drives above and judged strictly: each batch under the budget on
    // every clock, not only under runLocked's cap (which a 300-row write section sets).
    sdb.keepPromptTextsInPayload()
    const { rng, text } = await import('../helpers/real-size-home.js')
    const r = rng(7)
    for (const id of sessionIds.filter((_, i) => i % 20 === 1).slice(0, 400)) await st.updateSessionRecord(id, { appliedAppendSystemPrompt: `older build\n${text(r, 3000)}` })
    sdb.letPromptTextsLeavePayload()
    const strip = loopDriver(/loop-sqlite-budget\.test/)
    const moved = await strip.drive('promptBatch', () => jobs.runPromptPass('strip'))
    expect(moved.rows, 'the strip moved the rows a build before the split wrote').toBe(400)
    expect(moved.batches).toBeGreaterThanOrEqual(16)
    const over = [...strip.seen.values()].filter((o) => o.n > 0)
    console.info(['the strip\'s batches from a quarter of the budget:', ...[...strip.seen.values()].map((o) => `${o.site} [${o.label ?? 'no section'}]: ${o.n} over, ${o.near ?? 0} from half, ${o.noted ?? 0} from a quarter; heaviest ${o.maxCpuMs ?? 0} ms CPU, ${o.maxReadKb ?? 0} KB read`)].join('\n'))
    // Each of its write sections names itself (session-prompt-jobs.ts): none the driver kept is
    // unlabelled. It keeps a batch only from a quarter of the budget, so where the batches are cheap
    // it keeps none, and that is not a failure (sectionsNotNamed, tests/helpers/loop-sqlite-verdict.ts).
    expect(sectionsNotNamed(strip.seen, 'runLocked ', 'prompt-jobs.pass-batch')).toEqual([])
    expect(over.map((o) => `${o.site}: ${o.n} over; heaviest ${o.maxCpuMs ?? 0} ms CPU, ${o.maxReadKb ?? 0} KB read (${o.what})`), 'a strip batch over the loop budget').toEqual([])
  }, 300_000)

  it('tasks: the store\'s reads and writes', async () => {
    const tm = await import('../../src/core/task-manager.js')
    const all = await tm.listTasksSlim({ minimal: true })
    const open = all.filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done').slice(0, 2)
    // A start, or another connection's commit: the store cache is cold. The slim list then scans
    // the table; the store's load fills the cache, and the slim lists after it read the cache.
    tm._dropTaskStoreCacheForTesting()
    await drive('listTasksSlim', () => tm.listTasksSlim({ minimal: true }))
    await drive('loadStore', () => tm.listTasks({}))
    await drive('listTasksSlim', () => tm.listTasksSlim({ minimal: true }))
    await drive('listTasksSlim', () => tm.listTasksSlim({}))
    await drive('listTasksSlim', () => tm.listTasksSlim({ status: 'todo' }))
    // Whole-store writes after the load, the first of them included: a turn's log line, a pin.
    await drive('writeStore', () => tm.appendConversationLog(open[0]!.id, '### 2026-12-12 10:00\n**User:** hi\n**AI:** done'))
    await drive('writeStore', () => tm.togglePin(open[1]!.id))
    await drive('writeStore', () => tm.appendConversationLog(open[1]!.id, '### 2026-12-12 10:01\n**User:** and\n**AI:** done'))
    // A status pass's write of one full chunk (user-status-sync.ts STATUS_WRITE_CHUNK, updateTasksRaw): one
    // transaction of that many rows, which must stay under the budget on this board.
    const { STATUS_WRITE_CHUNK } = await import('../../src/core/user-status-sync.js')
    const chunk = all.filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done').slice(2, 2 + STATUS_WRITE_CHUNK)
    expect(chunk).toHaveLength(STATUS_WRITE_CHUNK)
    await drive('updateTasksRaw', () => tm.updateTasksRaw(
      chunk.map((t) => ({ id: t.id, patch: { user_status: { state: 'waiting', kind: 'outside', waitingOn: 'A reply from the vendor' } } })),
      { emitEvent: true, source: 'user-status' },
    ))
  }, 300_000)

  it('the applied-ops ledger: a write after a start, with an hour of rows past the cutoff, and their prune', async () => {
    const ledger = await import('../../src/core/offline-merge/ledger.js')
    const file = path.join(WALNUT_HOME, 'cache', 'applied-ops.sqlite')
    ledger._setLedgerFileForTesting(file)
    await drive('recordApplied', () => ledger.recordApplied({ hostKey: 'local', home: '/home/u/.open-walnut', opId: 'after-start' }, { outcome: 'applied', status: 200, source: 'http' }))
    await drive('recordApplied', () => ledger.recordApplied({ hostKey: 'local', home: '/home/u/.open-walnut', opId: 'next' }, { outcome: 'applied', status: 200, source: 'http' }))
    // The prune's batches, as its timer runs them, until no row is due. Its first pass comes a minute
    // after a start, and the rows it deletes are a month old: their pages are not in the OS cache
    // (production 2026-12-12: 104 to 114 ms of wall time after each start, for about 3 ms of CPU here).
    // The drive runs the steps itself: the module's own first pass (armed by the open) must not race it.
    ledger._stopPruneTimerForTesting()
    expect(await evictFromOsCache([file, `${file}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
    _setLoopSqliteStorageClockForTesting()
    let steps = 0
    try {
      while (await drive('pruneLedgerStep', () => ledger.runPruneStep()) === 'more') steps++
    } finally {
      _setLoopSqliteStorageClockForTesting(null)
    }
    expect(steps).toBeGreaterThan(0)
    const { default: Database } = await import('../../src/lib/sqlite.js')
    const left = new Database(file, { readonly: true })
    try {
      expect(left.prepare('SELECT count(*) AS n FROM applied_ops WHERE applied_at < ?').get(Date.now() - ledger.LEDGER_TTL_MS)).toEqual({ n: 0 })
    } finally { left.close() }
  }, 120_000)

  it('threads: a write to a lead\'s node', async () => {
    const store = await import('../../src/core/org/threads-store.js')
    for (let i = 0; i < 3; i++) await drive('mutateNow', () => store.markNeedsBuzzed(threads.big, threads.threadId, new Date().toISOString()))
  }, 120_000)

  it('threads: one change made on every thread of a lead\'s node, as an upgrade makes it', async () => {
    const { dbPutOnThreads } = await import('../../src/core/org/threads-sync.js')
    const { readThreads } = await import('../../src/core/org/threads-store.js')
    const ids = (await readThreads(threads.big)).threads.map((t) => t.id)
    await drive('putNow', () => dbPutOnThreads(threads.big, ids, (t) => ({ ...t, title: `${t.title} (now)` }), () => true))
    const after = (await readThreads(threads.big)).threads
    expect([after.map((t) => t.id), after.every((t) => t.title.endsWith(' (now)'))]).toEqual([ids, true])
  }, 120_000)

  it('the search index: the spelling fixes of a task the person wrote in, and his searches', async () => {
    const { createSearchIndex } = await import('../../src/lib/hybrid-search/index.js')
    const { spellingFixesOf } = await import('../../src/core/search/build.js')
    const index = createSearchIndex({ dbPath: searchFile })
    try {
      // Typos of words the index holds ("sessoin", "qeury", "thraed"), and common words around them.
      const words = 'please check the permisison of the sessoin before the build and write a plan for the sesion review then '
        + 'read the task note and the thraed reply with the status of the project folder and the server worker loop qeury'
      const fixes = await drive('spellingFixesOf', () => spellingFixesOf(index as never, words))
      // The worker's reads answered: a failed read names no fix and would pass the budget unseen.
      expect([...fixes].sort()).toEqual(['query', 'session', 'thread'])
      // Searches he types: common words, and one with a typo.
      for (const q of ['please check the sessoin status', 'review the build plan for the project', 'fix the test that failed on the host', 'how does the replica sync work']) {
        const hits = await drive('searchSemantic', () => index.searchSemantic(q, { semanticDeadlineMs: 0 }))
        expect(hits.length, q).toBeGreaterThan(0)
      }
    } finally {
      index.close()
    }
  }, 120_000)

  it('the search index: the stored spelling verdicts after a restart, with the table at its cap', async () => {
    const { createSearchIndex } = await import('../../src/lib/hybrid-search/index.js')
    const { default: Database } = await import('../../src/lib/sqlite.js')
    const { rng } = await import('../helpers/real-size-home.js')
    const r = rng(29)
    const word = () => Array.from({ length: 6 + Math.floor(r() * 7) }, () => String.fromCharCode(97 + Math.floor(r() * 26))).join('')
    /** The table as an hour of his writing leaves it: `fresh` verdicts within the hour, `expired` past it. */
    const fill = (fresh: number, expired: number) => {
      const db = new Database(searchFile)
      try {
        db.prepare('DELETE FROM spelling_fix').run()
        const put = db.prepare('INSERT OR REPLACE INTO spelling_fix (word, fix, rare, at) VALUES (?, ?, ?, ?)')
        const now = Date.now()
        db.transaction(() => {
          for (let i = 0; i < fresh + expired; i++) put.run(word(), r() < 0.2 ? word() : null, r() < 0.5 ? 1 : 0, i < fresh ? now - 600_000 : now - 7_200_000)
        })()
      } finally {
        db.close()
      }
    }
    const text = 'please check the permisison of the sessoin before the build and write a plan for the sesion review'
    // A restart with half of the table past its hour: the first call drops those and reads the rest.
    fill(10_000, 10_000)
    let index = createSearchIndex({ dbPath: searchFile })
    try {
      const first = await drive('spellingCorrections', () => index.spellingCorrections(text))
      expect(first.complete).toBe(true)
    } finally {
      index.close()
    }
    // A restart with the table full: the first call reads all of it and judges its new words, so
    // the cache is past its cap, and the next call clears the table.
    fill(20_000, 0)
    index = createSearchIndex({ dbPath: searchFile })
    try {
      await drive('spellingCorrections', () => index.spellingCorrections(text))
      await drive('spellingCorrections', () => index.spellingCorrections(`${text} then read the thraed reply`))
    } finally {
      index.close()
    }
    const db = new Database(searchFile)
    try {
      // The cap's clear ran: only the second call's verdicts are left.
      expect((db.prepare('SELECT COUNT(*) AS n FROM spelling_fix').get() as { n: number }).n).toBeLessThan(100)
    } finally {
      db.close()
    }
  }, 120_000)

  it('attachments: the boot backfill\'s list', async () => {
    const ni = await import('../../src/core/notes-index.js')
    ni.closeNotesIndexDb()
    // The read ran and answered every row: an early empty answer would pass the budget unseen.
    expect(await drive('backfillAttachments', () => ni.listAttachmentMeta())).toHaveLength(1500)
  }, 60_000)

  it('every caller over the budget is in BASELINE, at most that many times, and BASELINE holds no caller that is not', () => {
    const { problems, report } = loopVerdict(seen, BASELINE)
    // BASELINE's write section entry is the status batch's, by its label (an entry no call reached
    // is the verdict's to report, not a label's).
    expect(sectionsNotNamed(seen, 'runLocked session-db.ts', 'tracker.batch-update')).toEqual([])
    console.info(report)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])
  })
})
