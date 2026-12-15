/**
 * The start's timestamp repair (task-db.ts repairOwedRows, backfillTimestampRows) reads off the loop
 * every page its rewrite reads, before it: on a task store of the measured size, its file cold, no
 * rewrite batch fetches a byte from storage on the loop thread. The leader start guards
 * (task-store-leader-boot-budget*.test.ts) hold each batch to the loop budget (32 KB from storage)
 * and record a batch only from a quarter of it; this holds the warm-up to its whole job, so a page it
 * stops covering fails here by batch, even a single 4 KB one.
 *
 * 2026-12-15, CI's slow tier: a batch of the WAL guard (task-store-leader-boot-budget-wal.test.ts)
 * fetched 84 KB; on this setup's host its first batch fetched 20 KB, and this test's first 4 KB. The
 * page the first batch read and no warm-up did, measured on that host (pages seen entering the OS
 * cache): the freelist's first trunk page. A rewritten record that changes size gets a new overflow
 * chain, and the allocation reads the trunk (here a cold 4 KB fetch; in the WAL guard the warm-up's
 * readahead had cached it, and the loop's read of it set off the kernel's next readahead window).
 *
 * Linux only: the bytes fetched are the thread's read_bytes (/proc/thread-self/io), and the file is
 * dropped from the OS cache with posix_fadvise (tests/helpers/real-size-home.ts).
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-repair-warmup'))

import Database from '../../src/lib/sqlite.js'
import * as tm from '../../src/core/task-manager.js'
import * as taskDb from '../../src/core/task-db.js'
// Loaded now: the rewrite's checkpoint after it imports this module, inside the measure of the whole repair.
import '../../src/core/sqlite-wal-checkpoint.js'
import { log } from '../../src/logging/index.js'
import { evictFromOsCache, fillMeasuredTaskStore } from '../helpers/real-size-home.js'

/** As many rows as the store held with NULL timestamps when that was found (2026-08-20), as the leader start guards set. */
const ROWS_OWING_REPAIR = 1_551

/** The bytes this thread has fetched from storage so far: the reads the OS cache did not answer. */
const fetchedFromStorage = (): number => Number(/\nread_bytes:\s*(\d+)/.exec(fs.readFileSync('/proc/thread-self/io', 'utf8'))![1])

afterAll(async () => {
  await taskDb._rowRepairsSettledForTesting()
  taskDb.closeDb()
  taskDb._resetRowRepairsForTesting()
  tm._resetForTesting()
})

describe.skipIf(process.platform !== 'linux')('the start\'s timestamp repair, on a task store of the measured size, its file cold', () => {
  it('no rewrite batch fetches anything from storage on the loop thread: the warm-up read its pages before', { timeout: 600_000, retry: 0 }, async () => {
    await fillMeasuredTaskStore()
    taskDb.closeDb()
    tm._resetForTesting()
    const file = taskDb.TASK_DB_PATH
    // Rows an older build left without timestamps (their records shrink, so the file keeps free
    // pages), its WAL emptied into the file, as a server stopped cleanly leaves it.
    const older = new Database(file)
    let freePages: number
    try {
      older.prepare(`UPDATE tasks SET created_at = NULL, updated_at = NULL WHERE rowid IN (SELECT rowid FROM tasks WHERE rowid % 5 = 0 LIMIT ${ROWS_OWING_REPAIR})`).run()
      older.pragma('wal_checkpoint(TRUNCATE)')
      freePages = older.pragma('freelist_count', { simple: true }) as number
    } finally {
      older.close()
    }
    // The rewrite allocates from the freelist: without free pages its trunk is never read.
    expect(freePages, 'free pages in the file').toBeGreaterThan(0)
    expect(await evictFromOsCache([file, `${file}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)

    // A server's first open, as startServer arms it: the repairs are left owed for the init.
    taskDb.openOffLoop()
    await taskDb.truncateWalBeforeOpen()
    expect(taskDb.getDb()).not.toBeNull()
    expect(taskDb.rowRepairsLeft().owed).toBe(true)

    // A warm-up that failed or passed its deadline is not a page it stopped covering: it fails by name.
    const warned = vi.spyOn(log.task, 'warn')
    // Each batch runs whole, synchronously, inside the section its lock is handed (repairOwedRows).
    const batches: number[] = []
    const atStart = fetchedFromStorage()
    const fixed = await taskDb.repairOwedRows(async (section) => {
      const before = fetchedFromStorage()
      const done = section()
      batches.push(fetchedFromStorage() - before)
      return done
    })
    const wholeKb = (fetchedFromStorage() - atStart) / 1024
    const warnings = warned.mock.calls.map((c) => String(c[0]))
    warned.mockRestore()
    expect(warnings, 'warnings of the repair').toEqual([])
    expect(fixed).toEqual({ timestamps: ROWS_OWING_REPAIR, tags: 0 })
    expect(batches).toHaveLength(Math.ceil(ROWS_OWING_REPAIR / taskDb.REPAIR_BATCH_ROWS))
    const fetching = batches.map((bytes, i) => ({ batch: i + 1, kb: bytes / 1024 })).filter((b) => b.kb > 0)
    console.log(`[repair warm-up] ${freePages} free pages; ${batches.length} batches, KB each fetched from storage on the loop thread: ${JSON.stringify(batches.map((b) => b / 1024))}; the whole repair on the loop thread (its scan, warm-up and trunk read off it): ${wholeKb} KB`)
    expect(fetching, 'rewrite batches that fetched from storage on the loop thread').toEqual([])
    // The trunk read too runs off the loop (an async read, the thread pool's).
    expect(wholeKb, 'KB the whole repair fetched from storage on the loop thread').toBe(0)
  })
})
