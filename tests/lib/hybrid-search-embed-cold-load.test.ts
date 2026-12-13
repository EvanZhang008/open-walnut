/**
 * A cold query worker and a caller that will not wait for it (embedder.ts embedQuery).
 *
 * 2026-12: the query worker's cold load took 3.4 to 5.0 s in production, it was cold for about two
 * thirds of the searches (it is released after 10 minutes idle and under memory pressure), and the
 * agents' searches waited their whole 2.5 s for it and then ranked by keyword anyway. A caller whose
 * wait is shorter than the rest of the load is now answered at once, the load goes on in the
 * background for the next search, and a caller whose wait the load fits waits as before. The load is
 * counted long (the longest timed, 5 s before one): a search 1 s into a load that counted on the
 * shortest waited 2.5 s and timed out anyway (2026-12-13).
 *
 * "At once" is checked without a clock: the answer must settle before a setImmediate turn, which
 * an answer that waits on any timer cannot do. The cold-load timing runs on an injected clock.
 * The worker is a stand-in whose load ends when the test writes a file (fixtures/loading-embed-worker.cjs).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  COLD_LOAD_RETRY_MS, DEFAULT_COLD_LOAD_MS, createEmbedder, type Embedder, type EmbedderOptions,
} from '../../src/lib/hybrid-search/embedder.js';
import { COLD_LOADS_META_KEY, createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import Database from '../../src/lib/sqlite.js';

/** Each wait spans a process start, or an idle release and an exit: generous on a loaded machine. */
const WAIT = { timeout: 10_000, interval: 10 };
const LOADING_WORKER = new URL('./fixtures/loading-embed-worker.cjs', import.meta.url).pathname;

let dir = '';
let embedder: Embedder | null = null;
let index: SearchIndex | null = null;
const warns: string[] = [];
let now = 1_000_000;

const marks = (): string[] => {
  const file = path.join(dir, 'marks.txt');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
};
const spawns = () => marks().filter((m) => m === 'spawn').length;
const exits = () => marks().filter((m) => m === 'exit').length;
/** Ends the stand-in's model load. */
const finishLoad = () => fs.writeFileSync(path.join(dir, 'loaded'), '');

const loadingModel = (knobs: Record<string, unknown> = {}): string =>
  'fake/loading:' + JSON.stringify({ markerFile: path.join(dir, 'marks.txt'), loadFile: path.join(dir, 'loaded'), ...knobs });

function make(options: EmbedderOptions = {}, knobs: Record<string, unknown> = {}): Embedder {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-embed-cold-'));
  embedder = createEmbedder(
    { modelId: loadingModel(knobs), dims: 4, workerPath: LOADING_WORKER, dbPath: path.join(dir, 'no-index.sqlite') },
    (level, msg) => { if (level === 'warn') warns.push(msg); },
    { now: () => now, ...options },
  );
  return embedder;
}

/** What `p` settled to before a setImmediate turn, or 'waiting': an answer held by a timer never settles that soon. */
async function settledAtOnce<T>(p: Promise<T>): Promise<T | 'waiting'> {
  return Promise.race([p, new Promise<'waiting'>((resolve) => setImmediate(() => resolve('waiting')))]);
}

/** A search index on a file in `dir`, with the stand-in as its embedder. */
function openIndex(): SearchIndex {
  index = createSearchIndex({
    dbPath: path.join(dir, 'search.sqlite'), kinds: { task: { weight: 1 } },
    embedder: { modelId: loadingModel(), dims: 4, workerPath: LOADING_WORKER },
  });
  return index;
}

afterEach(async () => {
  await embedder?.dispose();
  embedder = null;
  if (index) { await index.stopEmbedder(); index.close(); index = null; }
  warns.length = 0;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe('a cold query worker and the caller\'s wait', () => {
  it('guard: a caller whose wait is shorter than the load is answered at once, never after its whole wait', async () => {
    // The wait is longer than this test may run: an embedder that waits it out fails here.
    const e = make({ coldLoadMs: 120_000 });
    expect(await settledAtOnce(e.embedQuery('cold query', 60_000))).toBeNull();
  });

  it.each([
    ['the agents\' search op', 2500],
    ['the mention palette', 2000],
    ['the web search box (the library default)', 150],
  ])('%s (%i ms): answered at once on a cold worker, and the load starts in the background', async (_who, waitMs) => {
    const e = make();
    expect(waitMs).toBeLessThan(DEFAULT_COLD_LOAD_MS);
    expect(await settledAtOnce(e.embedQuery('cold query', waitMs))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    // The load ends: the next search of the same text is answered from the cache, the model's own answer.
    finishLoad();
    await vi.waitFor(async () => expect((await e.embedQuery('cold query', waitMs))?.source).toBe('cache'), WAIT);
  });

  it('several searches during one background load start one load, and each is answered at once', async () => {
    const e = make();
    expect(await settledAtOnce(e.embedQuery('first', 2500))).toBeNull();
    now += 500;
    expect(await settledAtOnce(e.embedQuery('second', 2500))).toBeNull();
    expect(await settledAtOnce(e.embedQuery('first', 2000))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    finishLoad();
    // Both texts were embedded by that one worker.
    await vi.waitFor(async () => expect((await e.embedQuery('second', 2500))?.source).toBe('cache'), WAIT);
    expect((await e.embedQuery('first', 2500))?.source).toBe('cache');
    expect(spawns()).toBe(1);
  });

  it('a caller whose wait the load fits waits for it, as before', async () => {
    const e = make();
    const answer = e.embedQuery('cold query', DEFAULT_COLD_LOAD_MS + 60_000);
    expect(await settledAtOnce(answer)).toBe('waiting');
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    finishLoad();
    expect((await answer)?.source).toBe('worker');
  });

  it('a warm worker answers within the caller\'s wait, as before', async () => {
    const e = make();
    finishLoad();
    expect((await e.embedQuery('warm up', 30_000))?.source).toBe('worker');
    // Warm: a short wait is no reason to skip the worker.
    expect((await e.embedQuery('another query', 150))?.source).toBe('worker');
  });

  it('the load is timed on this machine: once a load is measured, a wait it fits waits and a shorter one does not', async () => {
    const e = make({ queryIdleMs: 100 });
    finishLoad();
    // A cold load the clock says took 800 ms.
    const first = e.embedQuery('one', 30_000);
    now += 800;
    expect((await first)?.source).toBe('worker');
    // Released after idle: cold again.
    await vi.waitFor(() => expect(exits()).toBe(1), WAIT);
    expect(await settledAtOnce(e.embedQuery('two', 500))).toBeNull();
    // This load is timed at 800 ms too.
    now += 800;
    await vi.waitFor(() => expect(spawns()).toBe(2), WAIT);
    await vi.waitFor(() => expect(e.coldLoadMs()).toBe(800), WAIT);
    await vi.waitFor(() => expect(exits()).toBe(2), WAIT);
    const fits = e.embedQuery('three', 1_000);
    expect(await settledAtOnce(fits)).toBe('waiting');
    expect((await fits)?.source).toBe('worker');
  });

  it('a load that fails is not tried again by every search: the next waits for the retry, then one load starts', async () => {
    const e = make({}, { crashOnLoad: true });
    expect(await settledAtOnce(e.embedQuery('q1', 2500))).toBeNull();
    await vi.waitFor(() => expect(warns.some((w) => /did not load/.test(w))).toBe(true), WAIT);
    await vi.waitFor(() => expect(e.running().query).toBe(false), WAIT);
    // Inside the retry: answered at once, and no worker started (checked before any child could say so).
    for (const q of ['q2', 'q3', 'q4']) {
      const answer = e.embedQuery(q, 2500);
      expect(e.running().query).toBe(false);
      expect(await settledAtOnce(answer)).toBeNull();
    }
    // A rescore (a cached vector rescues a search) starts none either: it answers as with no worker.
    const rescored = e.rescore!(new Int8Array(4), [1], 1_000);
    expect(e.running().query).toBe(false);
    expect(await settledAtOnce(rescored)).toBeNull();
    expect(spawns()).toBe(1);
    now += COLD_LOAD_RETRY_MS;
    expect(await settledAtOnce(e.embedQuery('q5', 2500))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(2), WAIT);
  });

  it('a model that does not load (the worker stays up without one) is ended and waited for: no worker inside the wait, one after it', async () => {
    const e = make({}, { modelLoadFails: true });
    expect(await settledAtOnce(e.embedQuery('q1', 2500))).toBeNull();
    await vi.waitFor(() => expect(warns.some((w) => /did not load/.test(w))).toBe(true), WAIT);
    // The worker was ended: the next search finds the lane cold, inside the wait.
    expect(e.running().query).toBe(false);
    for (const q of ['q2', 'q3']) {
      const answer = e.embedQuery(q, 2500);
      expect(e.running().query).toBe(false);
      expect(await settledAtOnce(answer)).toBeNull();
    }
    expect(spawns()).toBe(1);
    expect(warns.filter((w) => /did not load/.test(w))).toHaveLength(1);
    now += COLD_LOAD_RETRY_MS;
    const retried = e.embedQuery('q4', 2500);
    expect(e.running().query).toBe(true);
    expect(await settledAtOnce(retried)).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(2), WAIT);
  });

  it('a text that fails to embed on a loaded worker starts no wait: the worker stays, the next search uses it', async () => {
    const e = make();
    finishLoad();
    expect((await e.embedQuery('warm up', 30_000))?.source).toBe('worker');
    expect(await e.embedQuery('a bad text', 30_000)).toBeNull();
    expect(e.running().query).toBe(true);
    expect((await e.embedQuery('a good text', 30_000))?.source).toBe('worker');
    expect(spawns()).toBe(1);
    expect(warns.filter((w) => /did not load/.test(w))).toEqual([]);
  });

  it('two searches in a row on a cold worker, as measured: the first and a second 1 s into the load answer at once, one 3 s in waits and gets the vector', async () => {
    const e = make();
    expect(e.coldLoadMs()).toBe(5_000);
    expect(await settledAtOnce(e.embedQuery('first', 2500))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    // 1 s into the load: 4 s are left on the default, longer than a 2.5 s wait.
    now += 1_000;
    expect(await settledAtOnce(e.embedQuery('second', 2500))).toBeNull();
    // 3 s into it: 2 s are left, which a 2.5 s wait fits.
    now += 2_000;
    const third = e.embedQuery('third', 2500);
    expect(await settledAtOnce(third)).toBe('waiting');
    // The load takes 4.5 s.
    now += 1_500;
    finishLoad();
    expect((await third)?.source).toBe('worker');
    expect(e.coldLoadMs()).toBe(4_500);
    expect(spawns()).toBe(1);
  });

  it('the three lanes of one search during a load answer at once together, though the rest of the load comes to fit the later lanes', async () => {
    const e = make();
    expect(await settledAtOnce(e.embedQuery('first', 2500))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    // A search 2.4 s into the load: 2.6 s are left, longer than its 2.5 s wait.
    now += 2_400;
    expect(await settledAtOnce(e.embedQuery('the search', 2500))).toBeNull();
    // Its next lanes come later, when the rest (2.4 s, then 2.2 s) would fit: answered at once all the same.
    now += 200;
    expect(await settledAtOnce(e.embedQuery('the search', 2500))).toBeNull();
    now += 200;
    expect(await settledAtOnce(e.embedQuery('the search', 2500))).toBeNull();
    // A search of another text judges the load afresh: 2.2 s left fits its wait.
    const other = e.embedQuery('another search', 2500);
    expect(await settledAtOnce(other)).toBe('waiting');
    finishLoad();
    expect((await other)?.source).toBe('worker');
    // The load went on for the next search of that text: its vector is cached.
    expect((await e.embedQuery('the search', 2500))?.source).toBe('cache');
    expect(spawns()).toBe(1);
  });

  it('a load that has run past the estimate holds no caller, whatever its wait', async () => {
    const e = make();
    expect(await settledAtOnce(e.embedQuery('first', 2500))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    now += DEFAULT_COLD_LOAD_MS + 100;
    expect(await settledAtOnce(e.embedQuery('second', 2500))).toBeNull();
    expect(await settledAtOnce(e.embedQuery('third', 60_000))).toBeNull();
    finishLoad();
    // The late load is timed, and it is the estimate from now on.
    await vi.waitFor(() => expect(e.coldLoadMs()).toBe(DEFAULT_COLD_LOAD_MS + 100), WAIT);
  });

  it('the estimate is the longest of the last three timed loads', async () => {
    const e = make({ queryIdleMs: 100 });
    finishLoad();
    const coldLoad = async (q: string, ms: number) => {
      await vi.waitFor(() => expect(e.running().query).toBe(false), WAIT);
      const answer = e.embedQuery(q, 30_000);
      now += ms;
      expect((await answer)?.source).toBe('worker');
    };
    expect(e.coldLoadMs()).toBe(DEFAULT_COLD_LOAD_MS);
    await coldLoad('a', 800);
    await coldLoad('b', 2_000);
    await coldLoad('c', 1_500);
    expect(e.coldLoadMs()).toBe(2_000);
    await coldLoad('d', 1_000);
    expect(e.coldLoadMs()).toBe(2_000);
    // The fifth pushes the 2,000 out: the longest of 1,500, 1,000 and 1,200.
    await coldLoad('e', 1_200);
    expect(e.coldLoadMs()).toBe(1_500);
  });

  it('loads timed by an earlier process count from the first search, and each timed load is handed on to be kept', async () => {
    const kept: number[][] = [];
    const e = make({ coldLoads: [900, 120_000], onColdLoad: (loads) => kept.push(loads) });
    expect(e.coldLoadMs()).toBe(120_000);
    // The kept 120 s load is longer than a 60 s wait: answered at once, never after the wait.
    expect(await settledAtOnce(e.embedQuery('cold query', 60_000))).toBeNull();
    now += 700;
    finishLoad();
    await vi.waitFor(() => expect(kept).toEqual([[900, 120_000, 700]]), WAIT);
  });

  it('the index keeps this machine\'s timed loads in its meta table, and a new index counts on them; another machine\'s are ignored', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-embed-cold-'));
    finishLoad();
    let idx = openIndex();
    expect(await idx.warmQueryWorker(30_000)).toBe(true);
    const rec = JSON.parse(idx.readHostMeta(COLD_LOADS_META_KEY) ?? '{}') as { host?: string; loads?: number[] };
    expect(rec.host).toBe(os.hostname());
    expect(rec.loads).toHaveLength(1);
    // A kept load longer than the wait: the next process answers its first search at once.
    // (Written once the workers are gone, so no load of theirs is kept over it.)
    await idx.stopEmbedder();
    idx.writeHostMeta(COLD_LOADS_META_KEY, JSON.stringify({ host: os.hostname(), loads: [120_000] }));
    idx.close(); index = null;
    idx = openIndex();
    expect(await settledAtOnce(idx.warmQueryWorker(60_000))).toBe(false);
    // Another machine's record (the file copied to it): the default counts, and a 60 s wait waits.
    await idx.stopEmbedder();
    idx.writeHostMeta(COLD_LOADS_META_KEY, JSON.stringify({ host: 'another-machine', loads: [120_000] }));
    idx.close(); index = null;
    idx = openIndex();
    const warm = idx.warmQueryWorker(60_000);
    expect(await settledAtOnce(warm)).toBe('waiting');
    expect(await warm).toBe(true);
  });

  it('another connection writing the index file: the kept-loads write is skipped without waiting, the load stays in memory, and the next timed load is stored', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-embed-cold-'));
    finishLoad();
    const idx = openIndex();
    // The busy timeout each meta write runs under (the connection's own is 5 s).
    const timeouts: number[] = [];
    const prepare = idx.db.prepare.bind(idx.db);
    (idx.db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      if (sql.includes('INTO meta')) timeouts.push(Number(idx.db.pragma('busy_timeout', { simple: true })));
      return prepare(sql);
    };
    const other = new Database(path.join(dir, 'search.sqlite'));
    try {
      other.exec('BEGIN IMMEDIATE');
      expect(await idx.warmQueryWorker(30_000)).toBe(true);
      // Tried once, with no wait for the lock, and skipped: nothing stored, the timeout put back.
      expect(timeouts).toEqual([0]);
      expect(idx.readHostMeta(COLD_LOADS_META_KEY)).toBeNull();
      expect(Number(idx.db.pragma('busy_timeout', { simple: true }))).toBe(5_000);
      other.exec('COMMIT');
    } finally {
      other.close();
    }
    // The next cold load is stored, with the skipped one the embedder kept in memory.
    // (A search of a new text: the warm's own text is answered from the cache for a while.)
    await idx.suspendEmbedder();
    idx.resumeEmbedder();
    idx.upsert({ kind: 'task', ref: 't1', title: 'Orchard fence posts', updatedAt: 1 });
    await idx.searchSemantic('orchard fence', { semanticDeadlineMs: 30_000 });
    expect(timeouts).toEqual([0, 0]);
    const rec = JSON.parse(idx.readHostMeta(COLD_LOADS_META_KEY) ?? '{}') as { loads?: number[] };
    expect(rec.loads).toHaveLength(2);
  });

  it('a release under memory pressure during a background load is no failure: after it, the next search loads again at once', async () => {
    const e = make();
    expect(await settledAtOnce(e.embedQuery('q1', 2500))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    await e.suspend();
    // Suspended: answered at once, nothing started.
    expect(await settledAtOnce(e.embedQuery('q2', 2500))).toBeNull();
    e.resume();
    expect(await settledAtOnce(e.embedQuery('q3', 2500))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(2), WAIT);
    expect(warns.filter((w) => /did not load/.test(w))).toEqual([]);
  });

  it('a load started by a search that did not wait is released after the idle time like any other', async () => {
    const e = make({ queryIdleMs: 100 });
    expect(await settledAtOnce(e.embedQuery('q1', 2500))).toBeNull();
    await vi.waitFor(() => expect(spawns()).toBe(1), WAIT);
    finishLoad();
    // The job ends, the idle time runs from there, and the worker (and its model) goes.
    await vi.waitFor(() => expect(exits()).toBe(1), WAIT);
  });
});
