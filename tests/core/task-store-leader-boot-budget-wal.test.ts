/**
 * The leader start guard (tests/core/task-store-leader-boot-budget.test.ts says what it holds and why)
 * with a WAL over SQLite's checkpoint threshold (1,000 pages) left behind: a server stopped
 * uncleanly between two checkpoints. On Apple silicon a file is checkpointed again only an hour
 * after its last full checkpoint unless its WAL reaches 8 times the threshold
 * (src/core/sqlite-wal-checkpoint.ts CHECKPOINT_GAP_MS, HARD_CAP_FACTOR), so the Mac's server can
 * leave up to about 8,000 pages (32 MB); here about 4,450 (every 2nd note rewritten),
 * held to the same budget.
 */
import { vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-leader-boot-budget-wal'))

import { leaderBootGuard } from '../helpers/leader-boot-guard.js'

leaderBootGuard({ name: 'a WAL over the checkpoint threshold', touchEvery: 2, rewriteNote: true, walPages: { min: 4_000, max: 8_000 } })
