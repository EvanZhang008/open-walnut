/**
 * The search wiring's first pass and its file sweep (src/core/search/wiring.ts), on an index that
 * holds few of its documents: a new install, a server on a copy of a data dir.
 *
 * 2026-12-10: such a server wrote a 720 MB WAL for a 64 MB search.sqlite. Its index started empty,
 * one task event wrote a document before the first pass ran, the pass then found the index "not
 * empty" and only swept the files, each file in a transaction of its own (about 14 times the
 * index's size in WAL), and the index never got its tasks and sessions.
 *   - emptiness is read when the wiring starts: an index that started empty gets every source
 *   - a sweep writes its changed files a batch a transaction, the same documents as one at a time
 *   - a document the index refuses is left out and takes none of its batch with it
 *   - a first sweep that meets another connection's lock writes its files once the lock is free, and
 *     the steps after it (the thread sweep, the ledger walk) run all the same (2026-12-15: a write
 *     refused at BEGIN failed the sweep, and the process went without its ledger walk)
 *
 * A home of its own (mocked constants): the tests clear the index and count its transactions,
 * which another test file's writes to a shared home would break.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-search-first-pass'));

/** The ledger walks the wiring made, and how many times one read the session list (it ran). */
const walks = vi.hoisted(() => ({ made: 0, sessionsRead: 0, last: null as null | { idle(): Promise<void> } }));
vi.mock('../../src/core/search/session-ledger-walk.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/search/session-ledger-walk.js')>();
  return {
    ...real,
    createLedgerWalk: (opts: Parameters<typeof real.createLedgerWalk>[0]) => {
      walks.made++;
      const walk = real.createLedgerWalk({ ...opts, sessions: async () => { walks.sessionsRead++; return opts.sessions(); } });
      walks.last = walk;
      return walk;
    },
  };
});

import { EventBus, EventNames } from '../../src/core/event-bus.js';
import { MEMORY_DIR } from '../../src/constants.js';
import { addTask } from '../../src/core/task-manager.js';
import { searchFirstPassPending } from '../../src/core/search/first-pass.js';
import Database from '../../src/lib/sqlite.js';
import {
  FIRST_PASS_DELAY_MS,
  SWEEP_BATCH_DOCS, SWEEP_BATCH_REMOVALS,
  getSearchV2Index,
  rebuildSearchIndex,
  resetSearchV2IndexForTests,
  searchV2IndexPath,
  startSearchV2Wiring,
  sweepSearchV2Files,
  upsertSearchV2File,
  type SearchV2Wiring,
} from '../../src/core/search/wiring.js';

beforeAll(() => {
  // Keyword only: the semantic lane would start a worker and load the model.
  process.env.WALNUT_SEARCH_V2_SEMANTIC = '0';
});

afterAll(() => {
  delete process.env.WALNUT_SEARCH_V2_SEMANTIC;
  resetSearchV2IndexForTests();
});

/** The transactions a WAL holds: its frames that end one (their header's database size is not 0). */
function walCommits(wal: string): number {
  if (!fs.existsSync(wal)) return 0;
  const buf = fs.readFileSync(wal);
  if (buf.length < 32) return 0;
  const pageSize = buf.readUInt32BE(8);
  let commits = 0;
  for (let at = 32; at + 24 + pageSize <= buf.length; at += 24 + pageSize) if (buf.readUInt32BE(at + 4) !== 0) commits++;
  return commits;
}

async function writeFiles(dir: string, count: number, word: string): Promise<string[]> {
  await fsp.mkdir(dir, { recursive: true });
  const files: string[] = [];
  for (let n = 0; n < count; n++) {
    const file = path.join(dir, `${word}-${String(n).padStart(3, '0')}.md`);
    await fsp.writeFile(file, `# ${word} ${n}\n\nRow ${n} of the ${word} ledger: weighed, sorted and stacked by the east wall.\n`);
    files.push(file);
  }
  return files;
}

describe('the first pass of an index that started empty', () => {
  let wiring: SearchV2Wiring | null = null;

  afterEach(async () => {
    vi.useRealTimers();
    await wiring?.stop();
    wiring = null;
  });

  it('writes every task and file, though a document reached the index before it ran', async () => {
    const index = getSearchV2Index();
    await index.rebuildAll([]);
    expect(index.hasDocs()).toBe(false);
    const { task: early } = await addTask({ title: 'Mend the north fence rail', project: 'marina' });
    const { task: quiet } = await addTask({ title: 'Order cedar posts for the paddock', project: 'marina' });
    const [file] = await writeFiles(path.join(MEMORY_DIR, 'first-pass'), 1, 'latch');

    // Only the timers: the task store, the files and the index are real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const bus = new EventBus();
    wiring = startSearchV2Wiring(bus);
    // One task is announced: its document is in the index well before the first pass.
    bus.emit(EventNames.TASK_CREATED, { task: early }, ['*'], { source: 'test' });
    await vi.waitFor(() => expect(index.getDoc('task', early.id)).not.toBeNull(), { timeout: 10_000 });
    expect(index.getDoc('task', quiet.id)).toBeNull();
    expect(searchFirstPassPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS);
    await vi.waitFor(() => expect(searchFirstPassPending()).toBe(false), { timeout: 20_000 });
    // The task nobody announced, the one that was, and the file: all there.
    expect(index.getDoc('task', quiet.id)?.title).toContain('cedar posts');
    expect(index.getDoc('task', early.id)?.title).toContain('north fence');
    expect(index.getDoc('memory', file!)?.title).toBe('latch 0');
  }, 60_000);

  it('a full rebuild someone asked for in the delay is the build: the first pass makes no second one', async () => {
    const index = getSearchV2Index();
    await index.rebuildAll([]);
    const { task } = await addTask({ title: 'Oil the gate hinges', project: 'marina' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    wiring = startSearchV2Wiring(new EventBus());
    await rebuildSearchIndex();
    expect(index.getDoc('task', task.id)?.title).toContain('gate hinges');
    const rebuilds = vi.spyOn(index, 'rebuildAll');
    try {
      await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS);
      await vi.waitFor(() => expect(searchFirstPassPending()).toBe(false), { timeout: 20_000 });
      expect(rebuilds).not.toHaveBeenCalled();
      expect(index.getDoc('task', task.id)?.title).toContain('gate hinges');
    } finally {
      rebuilds.mockRestore();
    }
  }, 60_000);
});

describe('a first pass that meets another connection\'s lock', () => {
  let wiring: SearchV2Wiring | null = null;

  afterEach(async () => {
    vi.useRealTimers();
    await wiring?.stop();
    wiring = null;
  });

  it('writes its files once the lock is free, and the ledger walk starts and runs', async () => {
    const index = getSearchV2Index();
    await index.rebuildAll([]);
    // Not empty: the first pass sweeps the files (an index that started empty is rebuilt instead).
    index.upsert({ kind: 'task', ref: 'lock-seed', title: 'Stack the hay bales', updatedAt: 1 });
    const files = await writeFiles(path.join(MEMORY_DIR, 'locked-sweep'), 3, 'bucket');
    const madeBefore = walks.made;
    const refusedBefore = index.beginBusyRefusals();
    const holder = new Database(searchV2IndexPath());
    try {
      holder.exec('BEGIN IMMEDIATE');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      wiring = startSearchV2Wiring(new EventBus());
      await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS);
      // The sweep's batch was refused at BEGIN, and waits for the lock.
      await vi.waitFor(() => expect(index.beginBusyRefusals()).toBeGreaterThan(refusedBefore), { timeout: 20_000 });
      expect(index.getDoc('memory', files[0]!)).toBeNull();
      holder.exec('COMMIT');
      // Its next try is a timer away.
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(searchFirstPassPending()).toBe(false), { timeout: 20_000 });
    } finally {
      if (holder.inTransaction) holder.exec('COMMIT');
      holder.close();
    }
    expect(walks.made).toBe(madeBefore + 1);
    for (const [n, f] of files.entries()) expect(index.getDoc('memory', f)?.title).toBe(`bucket ${n}`);
    vi.useRealTimers();
    await walks.last!.idle();
    expect(walks.sessionsRead).toBeGreaterThan(0);
    await fsp.rm(path.join(MEMORY_DIR, 'locked-sweep'), { recursive: true, force: true });
  }, 60_000);
});

describe('a sweep of many changed files', () => {
  it('writes them a batch a transaction, the same documents as a file at a time, and nothing when nothing changed', async () => {
    const index = getSearchV2Index();
    await sweepSearchV2Files();
    const N = 100;
    const dir = path.join(MEMORY_DIR, 'batch-sweep');
    const files = await writeFiles(dir, N, 'barrel');
    const wal = `${searchV2IndexPath()}-wal`;
    // No checkpoint moves the WAL's start back: it holds every transaction of the sweep.
    index.db.pragma('wal_autocheckpoint = 0');
    try {
      index.db.pragma('wal_checkpoint(TRUNCATE)');
      expect(await sweepSearchV2Files()).toEqual({ changed: N, removed: 0 });
      const commits = walCommits(wal);
      expect(commits).toBeGreaterThan(0);
      // A transaction a file was N of them.
      expect(commits).toBeLessThanOrEqual(Math.ceil(N / SWEEP_BATCH_DOCS) + 3);
      expect(commits).toBeLessThan(N / 5);
      const batched = files.map((f) => index.getDoc('memory', f));
      expect(batched.every((d) => d !== null)).toBe(true);

      // The same files written one at a time (the path of one saved file) are the same documents.
      index.db.transaction(() => { for (const f of files) index.remove('memory', f); })();
      for (const f of files) await upsertSearchV2File('memory', f);
      expect(files.map((f) => index.getDoc('memory', f))).toEqual(batched);

      // Nothing changed: nothing is written.
      index.db.pragma('wal_checkpoint(TRUNCATE)');
      expect(await sweepSearchV2Files()).toEqual({ changed: 0, removed: 0 });
      expect(walCommits(wal)).toBe(0);

      // Files that are gone leave a batch a transaction too, a small one: a removal reads far more pages than a write.
      await fsp.rm(dir, { recursive: true, force: true });
      expect(await sweepSearchV2Files()).toEqual({ changed: 0, removed: N });
      expect(walCommits(wal)).toBeLessThanOrEqual(Math.ceil(N / SWEEP_BATCH_REMOVALS) + 1);
      expect(files.every((f) => index.getDoc('memory', f) === null)).toBe(true);
    } finally {
      index.db.pragma('wal_autocheckpoint = 1000');
    }
  }, 60_000);

  // Guards the batch's own fallback (a transaction takes every document back when one throws);
  // a file at a time, as before batches, never had the problem.
  it('a document the index refuses is left out, and the others of its batch are written', async () => {
    const index = getSearchV2Index();
    const dir = path.join(MEMORY_DIR, 'refused-sweep');
    const files = await writeFiles(dir, 5, 'crate');
    const refused = files[2]!;
    const real = index.upsert.bind(index);
    const upsert = vi.spyOn(index, 'upsert').mockImplementation((doc) => {
      if (doc.ref === refused) throw new Error('refused');
      return real(doc);
    });
    try {
      expect((await sweepSearchV2Files()).changed).toBe(4);
    } finally {
      upsert.mockRestore();
    }
    expect(index.getDoc('memory', refused)).toBeNull();
    for (const f of files.filter((x) => x !== refused)) expect(index.getDoc('memory', f)?.title).toMatch(/^crate \d$/);
    // The next sweep takes the one left out.
    expect((await sweepSearchV2Files()).changed).toBe(1);
    expect(index.getDoc('memory', refused)?.title).toBe('crate 2');
    await fsp.rm(dir, { recursive: true, force: true });
    await sweepSearchV2Files();
  });
});
