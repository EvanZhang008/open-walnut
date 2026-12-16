/**
 * The search wiring while another connection holds the index's write lock (src/core/search/wiring.ts).
 *
 *   - A note saved during a late index build (sqlite-late-index.ts: the build holds the lock, about
 *     10 s once per file on a large index) is written the moment the build ends, and
 *     upsertSearchV2File settles only then, with that write's outcome. Its caller orders work on it:
 *     a locked note's residue wipe (locked-note-residue.ts) runs once the note's stub is in the
 *     index. Before (review of 2026-12-16) the call returned at once with the write still to come,
 *     and the wipe ran over the old text first: it was written back after the wipe.
 *   - A start whose open is refused for the lock (an open writes when a version changed) starts by
 *     itself once the lock frees (startSearchV2WiringWhenUnlocked). Before, the server ran with no
 *     search until its next restart.
 *
 * Real: the search wiring, its index and the lock (a worker holds it, as a late index build does).
 * Mocked: constants; the index's lateIndexBuild, which a build's end resolves; the notes index's own
 * reconcile (another database, not under test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-wiring-lock-window'));
vi.mock('../../../src/core/server-role.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/server-role.js')>()),
  isFollower: () => false,
}));
vi.mock('../../../src/core/notes-indexer.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/notes-indexer.js')>()),
  reconcileNoteNow: vi.fn(async () => null),
}));
vi.mock('../../../src/core/notes-index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/notes-index.js')>()),
  getNotesIndexDb: () => null,
}));

import { WALNUT_HOME } from '../../../src/constants.js';
import { EventBus } from '../../../src/core/event-bus.js';
import type { SearchIndex } from '../../../src/lib/hybrid-search/index.js';
import { setSqliteCallObserver } from '../../../src/lib/sqlite.js';
import { settleLockedNoteResidue, wipeLockedNoteResidue } from '../../../src/core/notes/locked-note-residue.js';
import * as searchWiring from '../../../src/core/search/wiring.js';
import {
  getSearchV2Index, resetSearchV2IndexForTests, searchV2IndexOpen, searchV2IndexPath, startSearchV2Wiring,
  upsertSearchV2File, type SearchV2Wiring,
} from '../../../src/core/search/wiring.js';
import { eventually } from '../../helpers/wall-clock-cures.js';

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

let holder: Holder | null = null;
let wiring: SearchV2Wiring | null = null;

function removeIndexFile(): void {
  const file = searchV2IndexPath();
  for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
}

beforeEach(async () => {
  resetSearchV2IndexForTests();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(path.join(WALNUT_HOME, 'notes', 'cove'), { recursive: true });
});

afterEach(async () => {
  vi.useRealTimers();
  setSqliteCallObserver(null);
  if (holder) { await release(holder); holder = null; }
  await wiring?.stop();
  wiring = null;
  await settleLockedNoteResidue();
  resetSearchV2IndexForTests();
  vi.restoreAllMocks();
});

/** The server's index, fresh. */
function serverIndex(): SearchIndex {
  removeIndexFile();
  return getSearchV2Index();
}

/**
 * A late index build as the index sees it: another connection holds the write lock until `end`,
 * and index.lateIndexBuild() is its end meanwhile. A worker holds the lock here, so nothing but the
 * lock stands between this thread and the file; the real build (sqlite-late-index.ts) is driven in
 * search-index-lock-window.test.ts.
 */
async function buildHoldingTheLock(index: SearchIndex): Promise<{ end(): Promise<void> }> {
  const h = await holdWriteLock(searchV2IndexPath());
  holder = h;
  let over = false;
  let ended!: () => void;
  const ends = new Promise<void>((resolve) => { ended = resolve; });
  vi.spyOn(index, 'lateIndexBuild').mockImplementation(() => (over ? null : ends));
  return {
    end: async () => {
      await release(h);
      holder = null;
      over = true;
      ended();
    },
  };
}

const notePath = (name: string) => path.join(WALNUT_HOME, 'notes', 'cove', name);

/** Each write of `ref` the index was asked for, as it ended: 'written', or the error it threw. */
function writesOf(index: SearchIndex, ref: string): string[] {
  const out: string[] = [];
  const upsert = index.upsert.bind(index);
  vi.spyOn(index, 'upsert').mockImplementation((doc) => {
    if (doc.ref !== ref) return upsert(doc);
    try { const r = upsert(doc); out.push('written'); return r; } catch (err) { out.push(err instanceof Error ? err.message : String(err)); throw err; }
  });
  return out;
}

describe('a note written to the search index during a late index build', () => {
  it('is written the moment the build ends, and upsertSearchV2File settles only then', async () => {
    const index = serverIndex();
    const abs = notePath('rota.md');
    fs.writeFileSync(abs, '# Lantern rota\n\nthe marina lantern rota\n');
    const writes = writesOf(index, abs);
    const build = await buildHoldingTheLock(index);
    let settled = false;
    const upserted = upsertSearchV2File('note', abs).then(() => { settled = true; }, (err) => { settled = true; throw err; });
    await eventually('the note\'s write was tried', () => writes.length > 0 || settled, () => ({ writes, settled }));
    expect(writes).toEqual([expect.stringMatching(/database is locked/)]);
    expect(settled).toBe(false);
    expect(index.getDoc('note', abs)).toBeNull();

    await build.end();
    await upserted;
    expect(writes).toEqual([expect.stringMatching(/database is locked/), 'written']);
    expect(index.getDoc('note', abs)?.title).toBe('Lantern rota');
  });

  it('a locked note\'s residue wipe runs only after its stub is in the index', async () => {
    const index = serverIndex();
    const abs = notePath('private.md');
    fs.writeFileSync(abs, '**Locked note.** A stub.\n');
    const writes = writesOf(index, abs);
    const order: string[] = [];
    setSqliteCallObserver({
      begin: () => undefined,
      end: (source) => {
        // The stub's writes so far, as the wipe's first step on the index runs.
        if (source.startsWith('INSERT INTO doc_fts(doc_fts, rank)') && order.length === 0) order.push(...writes, 'wipe');
      },
    });
    const build = await buildHoldingTheLock(index);
    let settled = false;
    const wiped = wipeLockedNoteResidue('cove/private.md', abs).finally(() => { settled = true; });
    await eventually('the stub\'s write was tried', () => writes.length > 0 || settled, () => ({ writes, order, settled }));
    expect(writes).toEqual([expect.stringMatching(/database is locked/)]);
    expect(order).toEqual([]);

    await build.end();
    await wiped;
    // The stub landed, then the wipe's first step ran.
    expect(writes).toEqual([expect.stringMatching(/database is locked/), 'written']);
    expect(order).toEqual([expect.stringMatching(/database is locked/), 'written', 'wipe']);
    expect(index.getDoc('note', abs)?.note).toContain('A stub.');
  });
});

describe('a search start whose open is refused for the lock', () => {
  /** The server's index with a stale tokenizer stamp: its next open re-tokenizes, a write. */
  function indexWhoseOpenWrites(): string {
    removeIndexFile();
    const index = getSearchV2Index();
    index.upsert({ kind: 'note', ref: 'n1', title: 'Paint the dock', note: 'the cedar dock', updatedAt: 1 });
    index.db.prepare(`UPDATE meta SET value = '0' WHERE key = 'tokenizer_version'`).run();
    resetSearchV2IndexForTests();
    return searchV2IndexPath();
  }

  it('starts by itself once the lock frees, with its full text', async () => {
    const file = indexWhoseOpenWrites();
    holder = await holdWriteLock(file);
    // The start as the server made it before: refused, with no search until a restart.
    expect(() => startSearchV2Wiring(new EventBus(), { firstPassDelayMs: null })).toThrow(/database is locked/);
    expect(searchV2IndexOpen()).toBe(false);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let started: SearchV2Wiring | null = null;
    searchWiring.startSearchV2WiringWhenUnlocked(new EventBus(), { firstPassDelayMs: null }, (w) => { started = w; }, { firstMs: 1_000, maxMs: 4_000 });
    expect(started).toBeNull();
    expect(searchV2IndexOpen()).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    // Still locked: refused again, and the next try waits twice as long.
    vi.advanceTimersByTime(1_000);
    expect(started).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    await release(holder);
    holder = null;
    vi.advanceTimersByTime(1_999);
    expect(started).toBeNull();
    vi.advanceTimersByTime(1);
    vi.useRealTimers();
    expect(started).not.toBeNull();
    wiring = started;
    expect(getSearchV2Index().search('cedar').map((h) => h.ref)).toEqual(['n1']);
  });

  it('a start still waiting when the server stops never starts', async () => {
    const file = indexWhoseOpenWrites();
    holder = await holdWriteLock(file);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let started = false;
    const waiting = searchWiring.startSearchV2WiringWhenUnlocked(new EventBus(), { firstPassDelayMs: null }, () => { started = true; }, { firstMs: 1_000 });
    expect(vi.getTimerCount()).toBe(1);
    waiting.cancel();
    expect(vi.getTimerCount()).toBe(0);
    await release(holder);
    holder = null;
    vi.advanceTimersByTime(60_000);
    expect(started).toBe(false);
    expect(searchV2IndexOpen()).toBe(false);
  });

  it('any other failure of the first try throws, as the start did before', () => {
    removeIndexFile();
    // A directory where the index file goes: the open fails, not for the lock.
    fs.mkdirSync(searchV2IndexPath(), { recursive: true });
    expect(() => searchWiring.startSearchV2WiringWhenUnlocked(new EventBus(), { firstPassDelayMs: null }, () => undefined)).toThrow();
    expect(searchV2IndexOpen()).toBe(false);
    fs.rmSync(searchV2IndexPath(), { recursive: true, force: true });
  });
});
