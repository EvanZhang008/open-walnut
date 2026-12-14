/**
 * A leader's start (the Mac's, after every deploy) holds the loop thread with no synchronous SQLite
 * call of the task store past the loop budget (src/core/sqlite-loop-budget.ts), from startServer
 * to listening, on a task store of the measured size, its file cold as a start finds it and a WAL
 * the last server left behind.
 *
 * 2026-12-13, a real startServer on a store of 8,853 tasks (35 MB of text), before: the open's
 * timestamp backfill held the loop 0.8 to 1.1 s (a scan of the table, 4.5 MB from storage), the
 * open's WAL truncation 28 to 341 ms, the JSON migration's row count 12 to 28 ms (the whole id
 * index), the projects seed's transaction 49 to 132 ms (a scan for the tasks' projects), and the tag
 * repair and the Inbox migration's plan scanned the table too (cheap only while the backfill had just
 * read its pages: they take each other's place). The store's own first load is off the loop (the
 * boot load, tests/core/task-store-boot-load-budget.test.ts).
 *
 * This runs the server's real start, with the blocking-call ledger judging every outermost SQLite
 * call on this thread by the test clocks (CPU, bytes read, bytes fetched from storage). Every call on
 * the task store's database file is judged, whatever its caller (an anonymous callback under the
 * file lock is named for the lock's frame: by caller name the seed's transaction, 763% of the budget,
 * went unjudged). The start's row repairs' rewrite (1,551 rows owed here) is judged by its count of
 * transactions (63, so 25 rows each), the bytes each reads and fetches from storage, and every batch
 * but its heaviest on every clock. 2026-12-13: its first batch spent 7.7 to 14.3 ms of loop CPU
 * against at most 4.1 ms for each of the 62 after it, on the first run of its path (624 page faults
 * against about 100; 0.1 ms of it in the kernel). Every other call on the file is judged on all
 * three clocks. The calls on other files, and the longest turn of the loop, are reported.
 *
 * The store is as a server that ran before the restart leaves it: its tasks' user statuses derived
 * (src/core/user-status-sync.ts). Without that, the start's first status pass wrote 374 to 450 rows of
 * this synthetic store during the start, one write section each, and one of them on a cold page
 * fetched 116 KB from storage inside the window, one run in five (2026-12-14). A real start wrote 17
 * after listening (the Mac, 2026-12-14). So the pass writing any row before listening fails here by
 * name.
 *
 * Linux only: the clocks read /proc/thread-self/io, and the file is dropped from the OS cache with
 * posix_fadvise (tests/helpers/real-size-home.ts).
 */
import { vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-leader-boot-budget'))

import { leaderBootGuard } from '../helpers/leader-boot-guard.js'

// The WAL a killed writer left, under SQLite's checkpoint threshold (357 of 1,000 pages): the
// start's checkpoint off the loop takes it before the open. Over the threshold:
// task-store-leader-boot-budget-wal.test.ts.
leaderBootGuard({ name: 'a WAL under the checkpoint threshold', touchEvery: 7, walPages: { max: 1_000 } })
