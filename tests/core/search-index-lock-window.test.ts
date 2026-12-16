/**
 * While another connection holds the search index's write lock (a late index build: about 10 s
 * once per file on a large index, sqlite-late-index.ts), no write on the server's connection waits
 * for it: each is refused at once, and the server's own writes go again once the lock frees.
 *
 * Why: a transaction was refused at BEGIN already (hybrid-search-immediate-transactions.test.ts),
 * but a single statement outside one waited the connection's whole 5 s busy timeout on the event
 * loop, then threw "database is locked" (review of 2026-12-16: a meta write held its thread
 * 5,009 ms while the build held the lock 6.7 s). Those writes: the vector pass's floor saved at
 * the stop, the record of his words' catch-up, the version stamps of a second open, a rebuild's
 * wipe and what follows it. Now the connection caps every statement SQLite says may write
 * (sqlite3_stmt_readonly, src/lib/sqlite.ts beginBusyTimeoutMs) as a BEGIN, writeHostMeta holds a
 * refused write in memory until the lock frees, and a sync refused during a build goes again the
 * moment the build ends.
 *
 * The class guard is the first case. What it covers: on a connection opened by openSearchDb, every
 * statement SQLite says may write (a write in any form, behind WITH or a comment, with RETURNING
 * read by get, all or iterate; DDL; a pragma that writes; BEGIN IMMEDIATE), and every exec of
 * several statements, wherever it could wait for the lock: outside a transaction, and inside one
 * that does not hold it yet (deferred, a raw BEGIN or SAVEPOINT). Inside an IMMEDIATE transaction
 * of the wrapper the lock is already held. What it does not cover, by design: reads, which in WAL
 * never wait for a writer; and a connection to the index opened some other way, which the scan
 * case at the end names unless it is read-only.
 *
 * Judged by work, not wall time: each refusal is counted where the cap refused it (beginBusyRefusals,
 * so the statement ran under a busy timeout of 0 and did not wait), the loop thread's CPU is under
 * the loop budget, and one hard cap per SQLite call far above noise (half the 5 s busy timeout a
 * statement that waited would take).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-search-lock-window'));
vi.mock('../../src/core/server-role.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/server-role.js')>()),
  isFollower: () => false,
}));

import { WALNUT_HOME } from '../../src/constants.js';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { getMeta, openSearchDb, setMeta, deleteMeta, IDENT_DOC_FIELD } from '../../src/lib/hybrid-search/db.js';
import { TOKENIZER_VERSION } from '../../src/lib/hybrid-search/tokenizer.js';
import Database, { setSqliteCallObserver } from '../../src/lib/sqlite.js';
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js';
import { createIncrementalQueue, type IncrementalQueue } from '../../src/core/search/incremental-queue.js';
import {
  createPersonWordsCatchUp, PERSON_WORDS_SEEN_META_KEY, RefusedForLateIndexBuild, saveVectorPassSnapshot,
  syncOrAfterBuild, takeAgainAfterBuild, takeVectorPassSnapshot, type VectorPassPlanner,
} from '../../src/core/search/wiring.js';
import { LOOP_SQLITE_BUDGET_MS } from '../../src/core/sqlite-loop-budget.js';
import { eventually, workClockMs } from '../helpers/wall-clock-cures.js';

const LOCK_HOLDER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const { Database } = require('bun:sqlite')
const db = new Database(workerData.file, { readwrite: true, create: false })
db.exec('PRAGMA busy_timeout = 5000')
db.exec('BEGIN IMMEDIATE')
parentPort.postMessage('locked')
const go = new Int32Array(workerData.go)
Atomics.wait(go, 0, 0)
db.exec('COMMIT')
db.close()
parentPort.postMessage('released')
`;

interface Holder { go: Int32Array; released: Promise<void>; worker: Worker }

async function holdWriteLock(file: string): Promise<Holder> {
  const shared = new SharedArrayBuffer(4);
  const worker = new Worker(LOCK_HOLDER, { eval: true, workerData: { file, go: shared } });
  let locked!: () => void;
  let released!: () => void;
  const isLocked = new Promise<void>((resolve) => { locked = resolve; });
  const isReleased = new Promise<void>((resolve) => { released = resolve; });
  const failed = new Promise<never>((_, reject) => { worker.once('error', reject); });
  worker.on('message', (m) => { if (m === 'locked') locked(); if (m === 'released') released(); });
  await Promise.race([isLocked, failed]);
  return { go: new Int32Array(shared), released: Promise.race([isReleased, failed]), worker };
}

async function release(h: Holder): Promise<void> {
  Atomics.store(h.go, 0, 1);
  Atomics.notify(h.go, 0);
  await h.released;
  await h.worker.terminate();
}

/** Half the 5 s busy timeout: a statement that waited for the lock takes the whole 5 s; one that did not, well under a millisecond. */
const CALL_CAP_MS = 2_500;

/** The longest single SQLite call `work` makes on this thread, and the thread's CPU meanwhile. */
async function callsOf(work: () => unknown): Promise<{ longest: number; cpu: number }> {
  let longest = 0;
  setSqliteCallObserver({ begin: () => performance.now(), end: (_s, t) => { longest = Math.max(longest, performance.now() - (t as number)); } });
  const cpu0 = workClockMs();
  try { await work(); } finally { setSqliteCallObserver(null); }
  return { longest, cpu: workClockMs() - cpu0 };
}

/** `work` waited for no lock: no call near the busy timeout, and the loop thread's CPU under the budget. */
function expectNoWait({ longest, cpu }: { longest: number; cpu: number }, what: string): void {
  expect(longest, what).toBeLessThan(CALL_CAP_MS); // wall-clock-ok: a hard cap at half the busy timeout, far above a call's noise
  expect(cpu, what).toBeLessThan(LOOP_SQLITE_BUDGET_MS); // wall-clock-ok: the loop thread's own CPU clock (workClockMs), not wall time
}

const dirs: string[] = [];
const indexes: SearchIndex[] = [];
let holder: Holder | null = null;

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true });
});

afterEach(async () => {
  setSqliteCallObserver(null);
  if (holder) { await release(holder); holder = null; }
  for (const index of indexes.splice(0)) { try { index.close(); } catch { /* closed by the case */ } }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-search-lock-window-'));
  dirs.push(dir);
  return path.join(dir, 'search.sqlite');
}

function open(file = tempFile()): { index: SearchIndex; file: string } {
  const index = createSearchIndex({ dbPath: file, kinds: { note: { weight: 1 } } });
  indexes.push(index);
  if (!index.hasDocs()) index.upsert({ kind: 'note', ref: 'n1', title: 'before', note: 'the first body', updatedAt: 1 });
  return { index, file };
}

/** A row of the file as another connection reads it (committed rows only). */
function stored(file: string, key: string): string | undefined {
  const db = new Database(file, { readonly: true });
  try { return getMeta(db as never, key); } finally { db.close(); }
}

/** Files beside the index other than the database and its log: none (a held write lives in memory only). */
function besideTheIndex(file: string): string[] {
  const own = new Set([path.basename(file), `${path.basename(file)}-wal`, `${path.basename(file)}-shm`]);
  return fs.readdirSync(path.dirname(file)).filter((f) => !own.has(f));
}

type Db = SearchIndex['db'];
const insert = (key: string) => `INSERT INTO meta(key, value) VALUES ('${key}', '1')`;

/** Every form a write takes on the connection, each refused once by the cap: the class. */
const FORMS: Array<[string, (db: Db) => unknown]> = [
  ['INSERT', (db) => db.prepare(insert('f-insert')).run()],
  ['UPDATE', (db) => db.prepare(`UPDATE meta SET value = 'x' WHERE key = 'schema_version'`).run()],
  ['DELETE', (db) => db.prepare(`DELETE FROM meta WHERE key = 'schema_version'`).run()],
  ['REPLACE', (db) => db.prepare(`REPLACE INTO meta(key, value) VALUES ('f-replace', '1')`).run()],
  ['RETURNING get', (db) => db.prepare(`${insert('f-get')} RETURNING key`).get()],
  ['RETURNING all', (db) => db.prepare(`${insert('f-all')} RETURNING key`).all()],
  ['RETURNING iterate', (db) => [...db.prepare(`${insert('f-iterate')} RETURNING key`).iterate()]],
  ['WITH ... INSERT', (db) => db.prepare(`WITH w(k) AS (SELECT 'f-with') INSERT INTO meta(key, value) SELECT k, '1' FROM w`).run()],
  ['WITH ... DELETE RETURNING', (db) => db.prepare(`WITH w(k) AS (SELECT 'schema_version') DELETE FROM meta WHERE key IN (SELECT k FROM w) RETURNING key`).all()],
  ['a comment, then UPDATE RETURNING', (db) => db.prepare(`/* why */ UPDATE meta SET value = 'x' WHERE key = 'schema_version' RETURNING key`).get()],
  ['CREATE TABLE', (db) => db.prepare('CREATE TABLE f_extra (a)').run()],
  ['CREATE TABLE IF NOT EXISTS, new', (db) => db.exec('CREATE TABLE IF NOT EXISTS f_extra2 (a)')],
  ['exec', (db) => db.exec(insert('f-exec'))],
  ['exec of several statements, a read first', (db) => db.exec(`SELECT 1; ${insert('f-exec-many')}`)],
  ['pragma that writes', (db) => db.pragma('user_version = 7')],
  ['exec of a pragma that writes', (db) => db.exec('PRAGMA user_version = 8')],
  ['a raw BEGIN, then INSERT', (db) => { db.exec('BEGIN'); try { db.prepare(insert('f-begin')).run(); } finally { db.exec('ROLLBACK'); } }],
  ['SAVEPOINT, then INSERT', (db) => { db.exec('SAVEPOINT f'); try { db.prepare(insert('f-savepoint')).run(); } finally { db.exec('ROLLBACK TO f'); db.exec('RELEASE f'); } }],
  ['a deferred transaction', (db) => db.transaction(() => db.prepare(insert('f-deferred')).run()).deferred()],
  ['a transaction', (db) => db.transaction(() => db.prepare(insert('f-tx')).run())()],
  ['an immediate transaction', (db) => db.transaction(() => db.prepare(insert('f-immediate')).run()).immediate()],
  ['setMeta', (db) => setMeta(db, 'f-set', '1')],
  ['deleteMeta', (db) => deleteMeta(db, 'schema_version')],
];

describe('a search index write while another connection holds the write lock', () => {
  it('every form a write takes on the connection is refused at once, is counted, and goes through once the lock frees (the class guard)', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    for (const [name, form] of FORMS) {
      const before = index.beginBusyRefusals();
      const calls = await callsOf(() => { expect(() => form(index.db), name).toThrow(/database is locked/); });
      // Refused by the cap (under a busy timeout of 0), once: it did not wait.
      expect(index.beginBusyRefusals() - before, name).toBe(1);
      expectNoWait(calls, name);
      // The connection's busy timeout is its own again, and it is in no transaction.
      expect(Number(index.db.pragma('busy_timeout', { simple: true })), name).toBe(5000);
      expect(index.db.inTransaction, name).toBe(false);
    }
    // Reads go on.
    expect(getMeta(index.db, 'schema_version')).toBeDefined();
    // A checkpoint (a pragma that writes, which answers busy rather than throwing) answers at once.
    const before = index.beginBusyRefusals();
    const checkpoint = await callsOf(() => { expect((index.db.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>)[0]!.busy).toBe(1); });
    expectNoWait(checkpoint, 'wal_checkpoint(TRUNCATE)');
    expect(index.beginBusyRefusals()).toBe(before);
    await release(holder);
    holder = null;
    for (const [name, form] of FORMS) expect(() => form(index.db), name).not.toThrow();
  });

  it('a write the caller already lowered the busy timeout for is left as it is, and not counted', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    index.db.pragma('busy_timeout = 0');
    expect(() => setMeta(index.db, 'k', 'v')).toThrow(/database is locked/);
    expect(Number(index.db.pragma('busy_timeout', { simple: true }))).toBe(0);
    expect(index.beginBusyRefusals()).toBe(0);
  });

  it('a meta write that changes nothing writes nothing, so it is not refused (a second open stamps its versions)', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    const version = getMeta(index.db, 'schema_version')!;
    expect(() => setMeta(index.db, 'schema_version', version)).not.toThrow();
    expect(() => deleteMeta(index.db, 'never-there')).not.toThrow();
    expect(index.beginBusyRefusals()).toBe(0);
  });

  it('each write the server makes outside a transaction waits for nothing, and lands once the lock frees', async () => {
    const snap = { floor: 41, fullAt: 42, low: null };
    const planner = { snapshot: () => snap } as unknown as VectorPassPlanner;
    const docs = [{ kind: 'note', ref: 'r1', title: 'rebuilt', note: 'a rebuilt body', updatedAt: 5 }];
    const { index, file } = open();
    index.db.prepare(`INSERT INTO spelling_fix (word, fix, rare, at) VALUES ('teh', 'the', 0, ?)`).run(Date.now());
    holder = await holdWriteLock(file);
    // The writes: the floor saved at the stop, his words' record, a second open, a rebuild.
    let rebuilt!: Promise<{ inserted: number }>;
    const calls = await callsOf(async () => {
      saveVectorPassSnapshot(index, planner);
      await createPersonWordsCatchUp(index).begin(() => undefined);
      openSearchDb({ dbPath: file, tokenizerVersion: TOKENIZER_VERSION }).db.close();
      rebuilt = index.rebuildAll(docs);
    });
    expectNoWait(calls, 'the server\'s writes');
    // The two meta writes and the rebuild's first write were each refused by the cap.
    expect(index.beginBusyRefusals()).toBeGreaterThanOrEqual(3);
    // Held, and read back as written; not in the file yet.
    expect(takeVectorPassSnapshot(index)).toEqual(snap);
    saveVectorPassSnapshot(index, planner);
    const seenAt = index.readHostMeta(PERSON_WORDS_SEEN_META_KEY);
    expect(Number(seenAt)).toBeGreaterThan(0);
    expect(stored(file, `host:${PERSON_WORDS_SEEN_META_KEY}`)).toBeUndefined();
    expect(besideTheIndex(file)).toEqual([]);

    await release(holder);
    holder = null;
    expect(await rebuilt).toEqual({ inserted: 1 });
    await eventually('the held writes are in the file', () => stored(file, `host:${PERSON_WORDS_SEEN_META_KEY}`) !== undefined);
    expect(stored(file, `host:${PERSON_WORDS_SEEN_META_KEY}`)).toBe(seenAt);
    expect(JSON.parse(stored(file, 'host:walnut.vec-pass.v1')!)).toEqual(snap);
    expect(index.db.prepare('SELECT ref FROM doc').all()).toEqual([{ ref: 'r1' }]);
    expect(index.db.prepare('SELECT count(*) AS n FROM spelling_fix').get()).toEqual({ n: 0 });
    expect(getMeta(index.db, 'rebuild_pending')).toBeUndefined();
  });

  it('a held delete reads as gone and removes the stored row once the lock frees', async () => {
    const { index, file } = open();
    index.writeHostMeta('gone', 'was-here');
    expect(stored(file, 'host:gone')).toBe('was-here');
    holder = await holdWriteLock(file);
    index.writeHostMeta('gone', null);
    expect(index.readHostMeta('gone')).toBeNull();
    expect(stored(file, 'host:gone')).toBe('was-here');
    await release(holder);
    holder = null;
    await eventually('the held delete landed', () => stored(file, 'host:gone') === undefined);
    expect(index.readHostMeta('gone')).toBeNull();
  });

  it('a write held while the flush of the ones before it runs is taken by that flush, never left waiting for the next one', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    index.writeHostMeta('first', 'v1');
    // Between the flush's transaction and its end: the lock is taken again (another connection on
    // this thread) and a second write is refused for it, so it is held while that flush runs.
    let fired = false;
    let inside = false;
    setSqliteCallObserver({
      begin: () => undefined,
      end: (source) => {
        if (fired || inside || source !== 'transaction' || stored(file, 'host:first') !== 'v1') return;
        inside = true;
        const other = new Database(file, { timeout: 0 });
        try {
          other.exec('BEGIN IMMEDIATE');
          index.writeHostMeta('second', 'v2');
          other.exec('ROLLBACK');
          fired = true;
        } finally {
          other.close();
          inside = false;
        }
      },
    });
    await release(holder);
    holder = null;
    await eventually('the first flush ran', () => fired);
    setSqliteCallObserver(null);
    expect(stored(file, 'host:first')).toBe('v1');
    // Held, not dropped by the flush that was running, and written by it.
    expect(index.readHostMeta('second')).toBe('v2');
    await eventually('the second write landed', () => stored(file, 'host:second') === 'v2');
  });

  it('a held write is lost if the index closes before the lock frees (the cost is stated at createSearchIndex heldMeta)', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    index.writeHostMeta('kept', 'v1');
    expect(index.readHostMeta('kept')).toBe('v1');
    index.close();
    await release(holder);
    holder = null;
    expect(stored(file, 'host:kept')).toBeUndefined();
    // Nothing is kept beside the index for a next open.
    expect(besideTheIndex(file)).toEqual([]);
    expect(open(file).index.readHostMeta('kept')).toBeNull();
  });
});

describe('during a real late index build', () => {
  /** An index whose ident table is large enough that its ident_doc_field build holds the lock a while. */
  function indexAwaitingItsBuild(): { index: SearchIndex; file: string } {
    const { index, file } = open();
    const docId = (index.db.prepare(`SELECT id FROM doc WHERE ref = 'n1'`).get() as { id: number }).id;
    index.db.exec(`DROP INDEX ${IDENT_DOC_FIELD}`);
    index.db.exec(`
      WITH RECURSIVE s(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM s WHERE j < 399999)
      INSERT INTO ident (token, doc_id, field) SELECT printf('t%09d', j), ${docId}, CASE j % 3 WHEN 0 THEN 'name' ELSE 'ident' END FROM s`);
    index.close();
    return open(file);
  }

  it('a sync refused meanwhile goes again as the build ends, before any turn of its queue\'s 30 s retry, and a held meta write lands', async () => {
    const { index, file } = indexAwaitingItsBuild();
    expect(index.lateIndexBuild()).toBeNull();
    const errors: Array<{ err: unknown; retryInMs: number }> = [];
    let dispatched = 0;
    const queue: IncrementalQueue = createIncrementalQueue({
      debounceMs: 0,
      dispatch: (ids) => syncOrAfterBuild(index, () => queue, async () => {
        dispatched++;
        for (const id of ids) index.upsert({ kind: 'note', ref: id, title: 'synced', note: 'a synced body', updatedAt: 9 });
      }),
      onError: (err, retryInMs) => { errors.push({ err, retryInMs }); },
    });
    const notes: string[] = [];
    const build = buildLateIndexesNow();
    // The build's own write is refused to this connection while it runs: that refusal is how the
    // case knows the build holds the lock.
    await eventually('the build holds the lock', () => {
      try { index.upsert({ kind: 'note', ref: 'probe', title: 'probe', note: 'a probe', updatedAt: 9 }); return false; } catch { return index.lateIndexBuild() !== null; }
    });
    // All in this turn, while the build holds the lock.
    queue.enqueue('q1', 'sync');
    void queue.flushNow();
    index.writeHostMeta('during-build', 'v');
    let refusal: unknown = null;
    try { index.upsert({ kind: 'note', ref: 'saved-note', title: 'a note', note: 'a note body', updatedAt: 9 }); } catch (err) { refusal = err; }
    expect(takeAgainAfterBuild(index, refusal, () => { notes.push('saved-note'); })).toBe(true);
    await eventually('the refused sync reported', () => errors.length > 0);
    expect(dispatched).toBe(1);
    expect(errors[0]!.err).toBeInstanceOf(RefusedForLateIndexBuild);
    // The queue's own retry is 30 s off: only the build's end takes it sooner.
    expect(errors[0]!.retryInMs).toBe(30_000);

    expect(await build).toContain(IDENT_DOC_FIELD);
    // The end of the build runs the sync again in the turns that follow it, not on a timer.
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    expect(dispatched).toBe(2);
    expect(notes).toEqual(['saved-note']);
    await eventually('the second sync wrote its doc', () => index.getDoc('note', 'q1') !== null);
    expect(errors).toHaveLength(1);
    await eventually('the held write landed', () => stored(file, 'host:during-build') === 'v');
    expect(index.lateIndexBuild()).toBeNull();
    await queue.stop();
  });
});

describe('the connections to a search index the server opens', () => {
  /** Under these, a `new Database(` opens a connection to a search index file. */
  const ROOTS = ['src/lib/hybrid-search', 'src/core/search', 'src/core/replication'];

  /** The text between the parentheses of the call whose `(` is at `open`, across lines. */
  function argsAt(src: string, open: number): string {
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i);
    }
    return src.slice(open + 1);
  }

  /** Each `new Database(` in `src` that opens a connection able to write (no `readonly: true` in its call). */
  function writableOpens(src: string): number[] {
    const lines = src.split('\n');
    const out: number[] = [];
    for (const m of src.matchAll(/\bnew Database\(/g)) {
      const line = src.slice(0, m.index).split('\n').length;
      if (/^\s*(\*|\/\/)/.test(lines[line - 1]!)) continue;
      if (/\breadonly:\s*true\b/.test(argsAt(src, m.index + 'new Database'.length))) continue;
      out.push(line);
    }
    return out;
  }

  it('go through openSearchDb, whose writes are capped, or are read-only (the one form the cap cannot reach)', () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const rel of fs.readdirSync(root, { recursive: true }) as string[]) {
        if (!rel.endsWith('.ts')) continue;
        const file = path.join(root, rel);
        // The capped open itself.
        if (file === path.join('src/lib/hybrid-search/db.ts')) continue;
        for (const line of writableOpens(fs.readFileSync(file, 'utf8'))) found.push(`${file}:${line}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('finds a writable open and nothing else', () => {
    expect(writableOpens(`const db = new Database(file, { readonly: true, fileMustExist: true });`)).toEqual([]);
    expect(writableOpens(`const db = new Database(file, { create: false });`)).toEqual([1]);
    expect(writableOpens(`x\nconst db = new Database(file);`)).toEqual([2]);
    expect(writableOpens(` * new Database(file) in a comment`)).toEqual([]);
  });
});
