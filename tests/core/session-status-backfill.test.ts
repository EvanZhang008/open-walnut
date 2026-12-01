/**
 * The status columns' backfill at the session store's open (session-db.ts ensureSessionStatusColumns).
 * The columns sit after the payload in each record, so a scan for them reads every payload: on the
 * Mac's 7.9k rows the two UPDATEs held the event loop 170 to 360 ms on every start, about 48 starts a
 * day (2026-11-30). Pinned: with its partial index there and no row due, an open runs no UPDATE; a
 * row a build before the columns wrote since is still fixed at the next open; with the index gone
 * the open does the full pass, as before it existed, and the index is asked for again.
 *
 * Real: the session store on a temp WALNUT_HOME.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-status-backfill'));

import { WALNUT_HOME } from '../../src/constants.js';
import { closeDb, getDb, STATUS_BACKFILL_INDEX, statusBackfillRuns } from '../../src/core/session-db.js';
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js';
import { _resetSessionTrackerForTesting, createSessionRecord } from '../../src/core/session-tracker.js';

function reopen(): void {
  closeDb();
  _resetSessionTrackerForTesting();
  getDb();
}
const statusOf = (sid: string) => getDb()!.prepare('SELECT status_revision AS rev, status_updated_at AS at FROM sessions WHERE claude_session_id = ?').get(sid) as { rev: number; at: string | null };
const hasBackfillIndex = () => !!getDb()!.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(STATUS_BACKFILL_INDEX);

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});
afterEach(() => { closeDb(); _resetSessionTrackerForTesting(); });

describe('the status backfill at open', () => {
  it('with its index and no row due, an open runs no UPDATE; a row an older build wrote is fixed at the next open', async () => {
    getDb();
    expect(hasBackfillIndex()).toBe(true); // an empty table gets it at once
    await createSessionRecord('s-1', '', 'demo', '/w', { initialProcessStatus: 'stopped' });
    await createSessionRecord('s-2', '', 'demo', '/w', { initialProcessStatus: 'stopped' });
    const plan = getDb()!.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM sessions INDEXED BY ${STATUS_BACKFILL_INDEX} WHERE coalesce(status_revision, 0) < 1 OR coalesce(status_updated_at, '') = '' LIMIT 1`).all() as Array<{ detail: string }>;
    expect(plan.map((p) => p.detail).join(' ')).toContain(STATUS_BACKFILL_INDEX);

    const before = statusBackfillRuns();
    reopen();
    expect(statusBackfillRuns()).toEqual({ runs: before.runs, skipped: before.skipped + 1 });

    // A build before the columns writes the row without them: the timestamp left empty, the revision 0.
    getDb()!.prepare("UPDATE sessions SET status_updated_at = NULL, status_revision = 0, last_status_change = NULL, last_active_at = '2026-10-01T00:00:00.000Z' WHERE claude_session_id = 's-2'").run();
    reopen();
    expect(statusBackfillRuns().runs).toBe(before.runs + 1);
    expect(statusOf('s-2')).toEqual({ rev: 1, at: '2026-10-01T00:00:00.000Z' });
    expect(statusOf('s-1').at).toBeTruthy();

    // Fixed: the open after it reads no row again.
    reopen();
    expect(statusBackfillRuns()).toEqual({ runs: before.runs + 1, skipped: before.skipped + 2 });
  });

  it('with the index gone, the open does the full pass and asks for the index again', async () => {
    await createSessionRecord('s-1', '', 'demo', '/w', { initialProcessStatus: 'stopped' });
    getDb()!.exec(`DROP INDEX IF EXISTS ${STATUS_BACKFILL_INDEX}`);
    getDb()!.prepare("UPDATE sessions SET status_updated_at = '' WHERE claude_session_id = 's-1'").run();
    const before = statusBackfillRuns();
    reopen();
    expect(statusBackfillRuns().runs).toBe(before.runs + 1);
    expect(statusOf('s-1').at).toBeTruthy();
    // A table with rows gets it later, off the loop.
    expect(hasBackfillIndex()).toBe(false);
    expect(await buildLateIndexesNow()).toContain(STATUS_BACKFILL_INDEX);
    expect(hasBackfillIndex()).toBe(true);
  });
});
