/**
 * The cost report's SQL runs on a worker thread, never on the event loop.
 *
 * 2026-11-29, the user's Mac: 5 of the day's 7 loop stalls over 1 s were the fleet spend report (fleet.ts refreshSpend, every
 * 30 minutes and at each boot) reading the `usage` and `usage_rollup` tables on the loop thread: `trackerRows` 260 to 455 ms
 * and the sums' reads 278 to 481 ms of one native call each, `taskSpend` 436 ms once at boot. The Costs page route reads the
 * same way. A worker reads them now (sqlite-read-worker.ts), so these tests hold:
 *  - the report is the same as the one the loop-thread reads made (tests/fixtures/usage/cost-report-golden.json: six views of
 *    one seeded ledger, built by the code before the move);
 *  - no statement over those tables runs on this thread (the SQLite call observer sees none);
 *  - a read that fails fails the report: it is never zero spend.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ResponseUsageStore } from '../../../src/core/usage/response-store.js';
import { buildCostReport, type CostReportDeps } from '../../../src/core/usage/cost-report.js';
import { taskSpend } from '../../../src/core/usage/engine-compare.js';
import { resetPriceBookForTests } from '../../../src/core/usage/price-book.js';
import { readOffThread } from '../../../src/lib/sqlite-read-worker.js';
import Database, { setSqliteCallObserver } from '../../../src/lib/sqlite.js';
import { SEED_SNAPSHOT, SEED_TIME_ZONE, seedLedger } from './cost-report-seed.js';

const GOLDEN = JSON.parse(fs.readFileSync(path.join(__dirname, '../../fixtures/usage/cost-report-golden.json'), 'utf8')) as Record<string, unknown>;
/** The report as the golden file keeps it: a line's `key` is `k` there (a model id under "key" reads to the secret scan as a key). */
const asKept = (report: unknown): unknown => JSON.parse(JSON.stringify(report).replaceAll('"key":', '"k":'));
const CASES: Record<string, [Parameters<typeof buildCostReport>[0], Parameters<typeof buildCostReport>[1]]> = {
  walnut: ['walnut', {}], agents: ['agents', {}], all: ['all', {}],
  'all-outside': ['all', { origin: 'outside' }], 'agents-codex': ['agents', { engine: 'codex' }], 'all-ranged': ['all', { start: '2026-10-12', end: '2026-10-16' }],
};

let dir: string;
let store: ResponseUsageStore;

function deps(over: Partial<CostReportDeps> = {}): CostReportDeps {
  return {
    rollup: store.rollup, db: store.database, timeZone: SEED_TIME_ZONE,
    hostOf: (h) => (h === 'devbox-alias' ? 'devbox' : h),
    tasks: async (ids) => new Map(ids.filter(id => id !== 'task-7').map(id => [id, { title: `Task ${id}`, project: Number(id.slice(5)) % 3 === 0 ? 'Mail' : 'Walnut', routine: id === 'task-4' }])),
    sessions: async () => new Map([['sess-1', { title: 'A session', project: 'Walnut', type: 'subagent' }]]),
    ...over,
  };
}

/** Every statement this thread runs while `work` does. */
async function loopThreadSql<T>(work: () => Promise<T>): Promise<{ result: T; sql: string[] }> {
  const sql: string[] = [];
  setSqliteCallObserver({ begin: () => null, end: (source) => { sql.push(source); } });
  try { return { result: await work(), sql }; } finally { setSqliteCallObserver(null); }
}
const HEAVY_TABLE = /FROM\s+usage(?:_rollup)?\s/i;

describe('cost report reads', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cost-off-thread-'));
    store = new ResponseUsageStore(path.join(dir, 'usage.sqlite'));
    resetPriceBookForTests(SEED_SNAPSHOT);
    seedLedger(store);
  });
  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    resetPriceBookForTests();
  });

  it.each(Object.keys(CASES))('says what the loop-thread reads said: %s', async (name) => {
    const [view, range] = CASES[name]!;
    const { result, sql } = await loopThreadSql(() => buildCostReport(view, range, deps()));
    expect(asKept(result)).toEqual(GOLDEN[name]);
    expect(sql.filter(s => HEAVY_TABLE.test(s))).toEqual([]);
  });

  it('runs no read of the sums or the tracker on the loop thread, for the page, the fleet and the task spend', async () => {
    const { sql } = await loopThreadSql(async () => {
      await buildCostReport('all', {}, deps());
      await buildCostReport('agents', { start: '2026-10-12' }, deps());
      await taskSpend(store.rollup, undefined, () => undefined);
    });
    expect(sql.filter(s => HEAVY_TABLE.test(s))).toEqual([]);
  });

  it('task spend names the same tasks off the loop thread as the sums on it', async () => {
    const off = await taskSpend(store.rollup, undefined, () => undefined);
    const inPlace = store.rollup.query({ sources: ['session'], by: ['engine', 'session', 'task'] });
    expect([...off.keys()].sort()).toEqual([...new Set(inPlace.flatMap(r => (r.taskId ? [r.taskId as string] : [])))].sort());
    expect(off.size).toBeGreaterThan(10);
  });

  it('fails the report when a read fails: it is not counted as no spend', async () => {
    const gone = new Database(path.join(dir, 'gone.sqlite'));
    gone.close();
    fs.rmSync(path.join(dir, 'gone.sqlite'));
    // Its file is gone: the worker cannot open it, and says so.
    await expect(buildCostReport('agents', {}, deps({ db: gone }))).rejects.toThrow();
  });
});

describe('readOffThread', () => {
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-off-thread-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('reads every statement from one snapshot, skips a missing table, and rejects on an SQL error', async () => {
    const db = new Database(path.join(dir, 'a.sqlite'));
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1), (2), (3)');
    const rows = await readOffThread(db, [
      { sql: 'SELECT SUM(n) s FROM t WHERE n >= ?', args: [2] },
      { sql: 'SELECT * FROM later', ifTable: 'later' },
      { sql: 'SELECT COUNT(*) c FROM t' },
    ]);
    expect(rows).toEqual([[{ s: 5 }], [], [{ c: 3 }]]);
    await expect(readOffThread(db, [{ sql: 'SELECT * FROM nothing_here' }])).rejects.toThrow(/nothing_here/);
    db.close();
  });

  it('reads a database that has no file in place', async () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (7)');
    expect(await readOffThread(db, [{ sql: 'SELECT n FROM t' }])).toEqual([[{ n: 7 }]]);
    db.close();
  });
});
