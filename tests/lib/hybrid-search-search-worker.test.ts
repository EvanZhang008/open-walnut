/**
 * Every read of a search runs on the index handle's search worker (src/lib/hybrid-search/search-reader.ts),
 * never on the loop thread: the keyword search whole (lanes, df gate, word forms, cards, coverage
 * probes), the recall docs' cards and the hits' texts. The answer must be the one the synchronous
 * path (search, every read on this thread) gives: the same docs, in the same order, with the same
 * scores. EXPECTED was captured from the synchronous path before the probes first moved (trunk fa86f29abf).
 *
 * A worker that is late, dies or cannot start never sends a read to the loop: the search rejects
 * with SearchWorkerError and the caller answers without the index.
 *
 * The index is a file: an in-memory one is read in place, and would never reach the worker.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSearchIndex, type ScoredHit, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { RECENCY_HALF_LIFE_DAYS } from '../../src/lib/hybrid-search/query.js';
import {
  _searchWorkerShrinksForTesting, _searchWorkersStartedForTesting, searchReader, searchWorkerEntry, SearchWorkerError,
} from '../../src/lib/hybrid-search/search-reader.js';
import { ReaderClosedError, readOffThread } from '../../src/lib/sqlite-read-worker.js';
import { setSqliteCallObserver } from '../../src/lib/sqlite.js';
import { eventually } from '../helpers/wall-clock-cures.js';

/** The clock every search here reads. The rows carry fixed dates and ranking adds a recency term
 *  computed from `now`, so an order or score asserted below must not move as the calendar does
 *  (tests/lib/hybrid-search-fixed-date-now-guard.test.ts). */
const NOW = Date.parse('2026-12-15T00:00:00Z');

const FILLER = 'The crate rides the pallet and the dock crew stacks it before the round. ';

let dir = '';
let index: SearchIndex;
const warns: Array<{ msg: string; data?: Record<string, unknown> }> = [];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-search-worker-'));
  // Tasks discount a term their note alone holds (the focus probes); sessions do not.
  index = createSearchIndex({
    dbPath: path.join(dir, 'search.sqlite'),
    logger: (level, msg, data) => { if (level === 'warn') warns.push({ msg, data }); },
    kinds: { task: { weight: 1, noteOnlyCoverage: 0.5 }, session: { weight: 1 } },
  });
  // Enough unrelated rows that the df gate sees the real terms as discriminative, and "crate"
  // (in every row) as common: its coverage is probed per candidate id.
  for (let i = 0; i < 20; i++) {
    index.upsert({ kind: 'task', ref: `pad-${i}`, title: `unrelated row ${i}`, note: `${FILLER}${i}`, updatedAt: Date.parse('2026-01-01') });
  }
  // Phrase forms: "dockhub" is written as two words here (a split phrase, matched over the whole index).
  index.upsert({ kind: 'task', ref: 'dock-hub', title: 'Walnut Trigger CRON - Dock Hub KB sync', updatedAt: Date.parse('2026-09-20') });
  index.upsert({ kind: 'task', ref: 'dockhub', title: 'dockhub sync job', summary: 'The dockhub mirror.', updatedAt: Date.parse('2026-09-21') });
  // Body only: the words sit in the summary and the note, never in the title.
  index.upsert({
    kind: 'task', ref: 'about', title: 'API inventory for daemon takeover',
    summary: 'Keeps the app usable while its main computer sleeps: tunnels, replica servers and failover.',
    note: FILLER.repeat(20), updatedAt: Date.parse('2026-10-26'),
  });
  // Focus: a task with a summary about something else that holds every word only in its note.
  index.upsert({
    kind: 'task', ref: 'mentions', title: 'Archive and auto title',
    summary: 'Archives finished chats and names them.',
    note: `${FILLER.repeat(30)}The tunnel was slow that day. ${FILLER.repeat(30)}A replica of the old server sat idle. ${FILLER.repeat(30)}A redesign of the menu came later.`,
    updatedAt: Date.parse('2026-10-26'),
  });
  // The same note on a session: its kind takes no discount.
  index.upsert({
    kind: 'session', ref: 'transcript', title: 'Chat about menus',
    note: `${FILLER.repeat(30)}The tunnel was slow that day. ${FILLER.repeat(30)}A replica of the old server sat idle. ${FILLER.repeat(30)}A redesign of the menu came later.`,
    updatedAt: Date.parse('2026-10-26'),
  });
  // A task whose title holds the words outside its note: the focus probe finds it.
  index.upsert({
    kind: 'task', ref: 'titled', title: 'Tunnel replica server redesign',
    summary: 'The plan for the next quarter.', note: `${FILLER.repeat(10)}tunnel replica`, updatedAt: Date.parse('2026-10-20'),
  });
  // Started before the first comparison: the clock between the synchronous search and the worker's
  // (recency moves with it) must not hold a worker's start.
  await index.warmSearchWorker();
});

afterAll(() => {
  index?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const QUERIES = [
  'dockhub sync',
  'dock hub sync',
  'tunnel server replica redesign',
  'crate tunnel replica server',
  'the crate dock',
  '!!!',
  'zzqxwv',
];

/** What the coverage probes decide, and the order: every component but recency (which moves with the clock). */
const shape = (hits: ScoredHit[]) => hits.map((h) => [
  h.ref,
  h.components.coverage.toFixed(9),
  h.components.bodyCoverage.toFixed(9),
  h.components.bm25Strict.toFixed(9),
  h.components.bm25Relaxed.toFixed(9),
].join(' '));

const EXPECTED: Record<string, string[]> = {
  'dockhub sync': [
    'dockhub 1.000000000 0.000000000 1.000000000 1.000000000',
    'dock-hub 1.000000000 0.000000000 0.995104934 0.995104934',
  ],
  'dock hub sync': [
    'dockhub 1.000000000 0.500000000 1.000000000 1.000000000',
    'dock-hub 1.000000000 0.000000000 0.639640014 0.995104934',
  ],
  'tunnel server replica redesign': [
    'titled 1.000000000 1.000000000 1.000000000 1.000000000',
    'transcript 1.000000000 1.000000000 0.111320195 0.111320195',
    'mentions 0.500000000 1.000000000 0.110793621 0.110793621',
    'about 0.481430000 0.750000000 0.000000000 0.138903000',
  ],
  'crate tunnel replica server': [
    'titled 0.875000000 0.666666667 1.000000000 1.000000000',
    'about 0.875000000 1.000000000 0.677680078 0.187380475',
    'transcript 1.000000000 1.000000000 0.111117050 0.111116882',
    'mentions 0.500000000 1.000000000 0.110591438 0.110591269',
  ],
  'the crate dock': [
    'transcript 1.000000000 0.000000000 1.000000000 0.000000000',
    'about 0.666666667 0.000000000 0.989373767 0.000000000',
    'pad-0 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-1 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-2 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-3 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-4 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-5 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-6 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-7 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-8 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-9 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-10 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-11 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-12 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-13 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-14 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-15 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-16 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-17 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-18 1.000000000 0.000000000 0.827193798 0.000000000',
    'pad-19 1.000000000 0.000000000 0.827193798 0.000000000',
    'titled 0.666666667 0.000000000 0.979638115 0.000000000',
    'mentions 0.500000000 0.000000000 0.999638695 0.000000000',
  ],
  '!!!': [],
  'zzqxwv': [],
};


/** The statements this thread ran on `file` while `fn` ran (src/lib/sqlite.ts's call observer). */
async function loopStatementsOn<T>(file: string, fn: () => Promise<T>): Promise<{ result: T; statements: string[] }> {
  const statements: string[] = [];
  const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const same = (on: string): boolean => on === file || on === real || (fs.existsSync(on) && fs.realpathSync(on) === real);
  setSqliteCallObserver({
    begin: () => null,
    end: (source, _token, _writes, on) => { if (on && same(on)) statements.push(source); },
  });
  try {
    return { result: await fn(), statements };
  } finally {
    setSqliteCallObserver(null);
  }
}

describe('a search reads on its worker, and answers what the synchronous search answered', () => {
  it.each(QUERIES)('%s', async (q) => {
    const sync = index.search(q, { now: NOW, limit: 30 });
    const { result: async, statements } = await loopStatementsOn(path.join(dir, 'search.sqlite'), () => index.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 }));
    expect(statements).toEqual([]);
    if (process.env.CAPTURE_COVERAGE) console.info(`CAPTURE ${JSON.stringify(q)}: ${JSON.stringify(shape(sync))},`);
    expect(shape(async)).toEqual(shape(sync));
    // The same code over the same file on another connection: every component is the same float,
    // not merely a close one. Recency too: both calls read the same pinned clock (NOW), not each its own.
    const exact = (hits: ScoredHit[]) => hits.map(({ ref, components: { recency: _moves, ...rest } }) => ({ ref, ...rest }));
    expect(exact(async)).toEqual(exact(sync));
    expect(async.map((h) => h.components.recency)).toEqual(sync.map((h) => h.components.recency));
    async.forEach((h, i) => expect(h.score).toBeCloseTo(sync[i]!.score, 9));
    if (!process.env.CAPTURE_COVERAGE) expect(shape(sync)).toEqual(EXPECTED[q]);
  });

  it('the worker reads the caller\'s clock: each `now` gives the recency that clock gives', async () => {
    const about = Date.parse('2026-10-26');
    for (const now of [NOW, NOW + 365 * 86_400_000]) {
      const hits = await index.searchSemantic('tunnel server replica redesign', { now, limit: 30, semanticDeadlineMs: 0 });
      const hit = hits.find((h) => h.ref === 'about');
      expect(hit?.components.recency).toBe(Math.exp(-(now - about) / (RECENCY_HALF_LIFE_DAYS * 86_400_000)));
    }
  });

  it('kinds and a scope answer the same on the worker, and the hits\' texts come from it too', async () => {
    const file = path.join(dir, 'search.sqlite');
    for (const opts of [{ kinds: ['task'] }, { kinds: ['task'], refPrefixes: ['pad-1'] }, { refPrefixes: [] as string[] }]) {
      const sync = index.search('crate tunnel replica server', { now: NOW, limit: 30, ...opts });
      const { result: async, statements } = await loopStatementsOn(file, () => index.searchSemantic('crate tunnel replica server', { now: NOW, limit: 30, semanticDeadlineMs: 0, ...opts }));
      expect(statements).toEqual([]);
      expect(shape(async)).toEqual(shape(sync));
    }
    const hits = index.search('tunnel server replica redesign', { now: NOW, limit: 30 });
    const { result: docs, statements } = await loopStatementsOn(file, () => index.getDocs([...hits, { kind: 'task', ref: 'absent' }]));
    expect(statements).toEqual([]);
    expect(docs).toEqual([...hits.map((h) => index.getDoc(h.kind, h.ref)), null]);
  });

  it('a doc written just before a search is found by it', async () => {
    index.upsert({ kind: 'task', ref: 'fresh', title: 'Quince marmalade jars', updatedAt: Date.now() });
    try {
      const hits = await index.searchSemantic('quince marmalade', { now: NOW, semanticDeadlineMs: 0 });
      expect(hits[0]?.ref).toBe('fresh');
    } finally {
      index.remove('task', 'fresh');
    }
  });
});

describe('readOffThread: a statement that asks for no rows on an error', () => {
  it('answers no rows for it and still answers the others; without the flag the read rejects', async () => {
    const db = index.db;
    const bad = { sql: 'SELECT rowid FROM doc_fts WHERE doc_fts MATCH ?', args: ['"unclosed'] };
    const good = { sql: 'SELECT COUNT(*) AS n FROM doc' };
    const [none, counted] = await readOffThread(db, [{ ...bad, emptyOnError: true }, good]);
    expect(none).toEqual([]);
    expect(Number(counted?.[0]?.n)).toBeGreaterThan(0);
    await expect(readOffThread(db, [bad, good])).rejects.toThrow();
  });
});

const opts = () => ({
  logger: (level: string, msg: string, data?: Record<string, unknown>) => { if (level === 'warn') warns.push({ msg, data }); },
  kinds: { task: { weight: 1, noteOnlyCoverage: 0.5 }, session: { weight: 1 } },
});

describe('a search worker that cannot read the index', () => {
  it('rejects the search with the reason, reads nothing on the loop, says so once, and refuses at once for its cooldown', async () => {
    const file = path.join(dir, 'search.sqlite');
    const q = 'tunnel server replica redesign';
    // A handle that has not searched yet: its worker starts on its first search, and opens the
    // index by its path; the open handle keeps reading the moved file.
    const fresh = createSearchIndex({ dbPath: file, ...opts() });
    fs.renameSync(file, `${file}.moved`);
    try {
      warns.length = 0;
      const { result: outcomes, statements } = await loopStatementsOn(file, async () => [
        await fresh.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 }).catch((e: unknown) => e),
        await fresh.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 }).catch((e: unknown) => e),
      ]);
      expect(statements).toEqual([]);
      const [first, second] = outcomes as SearchWorkerError[];
      expect(first).toBeInstanceOf(SearchWorkerError);
      expect(first!.reason).toBe('unavailable');
      // The second: inside the cooldown, refused without starting a thread.
      expect(second).toBeInstanceOf(SearchWorkerError);
      expect(second!.reason).toBe('unavailable');
      const said = warns.filter((w) => /the search worker did not answer the keyword search/.test(w.msg));
      expect(said).toHaveLength(1);
      expect(said[0]!.data).toMatchObject({ reason: 'unavailable', kinds: 'all' });
      expect(typeof said[0]!.data?.ms).toBe('number');
    } finally {
      fs.renameSync(`${file}.moved`, file);
      fresh.close();
    }
  });
});

describe('the search worker of a handle', () => {
  const q = 'crate tunnel replica server';
  it('one worker serves every search of a handle', async () => {
    const h = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    try {
      const started = _searchWorkersStartedForTesting();
      for (let i = 0; i < 5; i++) await h.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 });
      expect(_searchWorkersStartedForTesting() - started).toBe(1);
    } finally {
      h.close();
    }
  });

  it('warmSearchWorker starts it before the first search, which then starts none', async () => {
    const h = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    try {
      const started = _searchWorkersStartedForTesting();
      expect(await h.warmSearchWorker()).toBe(true);
      expect(_searchWorkersStartedForTesting() - started).toBe(1);
      expect((await h.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 })).length).toBeGreaterThan(0);
      expect(_searchWorkersStartedForTesting() - started).toBe(1);
    } finally {
      h.close();
    }
    expect(await h.warmSearchWorker()).toBe(false);
  });

  it('warmSearchWorkerAfterMs starts it that long after the open; a handle closed before then starts none', async () => {
    const started = _searchWorkersStartedForTesting();
    // The warm-up's timer is held by the test: the worker starts in the turn the timer fires.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const early = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts(), warmSearchWorkerAfterMs: 100 });
    early.close();
    const h = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts(), warmSearchWorkerAfterMs: 100 });
    try {
      await vi.advanceTimersByTimeAsync(99);
      expect(_searchWorkersStartedForTesting() - started).toBe(0);
      // Both handles' timers are due now, the closed one's first: one worker, the open handle's.
      await vi.advanceTimersByTimeAsync(1);
      expect(_searchWorkersStartedForTesting() - started).toBe(1);
      vi.useRealTimers();
      expect((await h.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 })).length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
      h.close();
    }
  });

  it('a search in flight when its handle closes ends as a search on a closed handle does: no read on the loop, no warning', async () => {
    const file = path.join(dir, 'search.sqlite');
    const h = createSearchIndex({ dbPath: file, ...opts() });
    warns.length = 0;
    const { result: outcome, statements } = await loopStatementsOn(file, async () => {
      // The search waits on the worker; the handle closes then.
      const inFlight = h.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 });
      h.close();
      return inFlight.catch((e: unknown) => e);
    });
    expect(outcome).toBeInstanceOf(ReaderClosedError);
    expect(statements).toEqual([]);
    expect(warns).toEqual([]);
  });

  it('each handle owns its own, by handle and not by file: closing one leaves the other reading on its worker', async () => {
    const a = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    const b = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    try {
      const started = _searchWorkersStartedForTesting();
      await a.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 });
      await b.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 });
      expect(_searchWorkersStartedForTesting() - started).toBe(2);
      a.close();
      const hits = await b.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 });
      expect(hits.length).toBeGreaterThan(0);
      expect(_searchWorkersStartedForTesting() - started).toBe(2);
    } finally {
      try { a.close(); } catch { /* closed */ }
      b.close();
    }
  });

  it('after its idle time it gives back its cache and stays: the next search starts no worker and answers the same', async () => {
    const h = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts(), searchWorkerIdleMs: 50 });
    try {
      const started = _searchWorkersStartedForTesting();
      const shrinks = _searchWorkerShrinksForTesting();
      const first = await h.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 });
      await eventually('the idle worker gives back its cache', () => _searchWorkerShrinksForTesting() - shrinks >= 1);
      expect(_searchWorkerShrinksForTesting() - shrinks).toBe(1);
      const again = await h.searchSemantic(q, { now: NOW, limit: 30, semanticDeadlineMs: 0 });
      expect(shape(again)).toEqual(shape(first));
      expect(_searchWorkersStartedForTesting() - started).toBe(1);
    } finally {
      h.close();
    }
  });
});

describe('searchReader: a worker that is late or dies', () => {
  /** A worker entry of the test's own: the real one, but for what `behaviour` does to the first request it sees. */
  const entryFile = (name: string, behaviour: 'exit-once' | 'exit-always' | 'hang' | 'wait-for-drop' | 'read-fails' | 'slow-start'): string => {
    const file = path.join(dir, `${name}.ts`);
    const real = searchWorkerEntry()!.replace(/search-worker\.ts$/, 'search-worker-core.ts');
    const marker = path.join(dir, `${name}.crashed`);
    fs.writeFileSync(file, `
import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { serveSearchWorker } from ${JSON.stringify(real)};
const behaviour = ${JSON.stringify(behaviour)};
const marker = ${JSON.stringify(marker)};
const reading = ${JSON.stringify(path.join(dir, `${name}.reading`))};
const drop = workerData.drop ? new Int32Array(workerData.drop) : null;
const port = {
  on: (event, listener) => parentPort.on(event, (m) => {
    // warm() (no ids) is answered as the real worker answers it.
    const warming = 'req' in m && m.req.op === 'cards' && m.req.ids.length === 0;
    if ('req' in m && !warming) {
      if (behaviour === 'hang') return;
      if (behaviour === 'read-fails') { parentPort.postMessage({ id: m.id, ok: false, message: 'database is locked' }); return; }
      if (behaviour === 'wait-for-drop') {
        // The first request, as a long read would: the reader drops it meanwhile, and the real worker then
        // reads it. Ten minutes if no drop comes, longer than the test: the later requests are read at once.
        if (!fs.existsSync(reading)) {
          fs.writeFileSync(reading, '');
          const until = Date.now() + 600_000;
          while (Atomics.load(drop, 0) !== m.id && Date.now() < until) { /* reading */ }
        }
      } else if (behaviour === 'exit-always' || !fs.existsSync(marker)) {
        // A moment after its ready message, which the reader then has: a crash, not a failed start.
        fs.writeFileSync(marker, ''); setTimeout(() => process.exit(3), 50); return;
      }
    }
    listener(m);
  }),
  postMessage: (m) => parentPort.postMessage(m),
};
// Its connection opens late (a cold disk): the reader has no ready message before a read's deadline.
if (behaviour === 'slow-start') await new Promise((done) => setTimeout(done, 2000));
serveSearchWorker(port, workerData.file, workerData.drop);
`);
    return file;
  };

  it('a worker that exits under a request: the request is sent again to a fresh one, and answers', async () => {
    const r = searchReader(index.db, { entry: entryFile('exit-once', 'exit-once') });
    try {
      expect(await r.warm()).toBe(true);
      const answer = await r.read({ op: 'keyword', typed: q(), options: { limit: 30 } });
      expect(answer.hits.length).toBeGreaterThan(0);
      expect(r.state.started).toBe(2);
      // The worker that exited on its own is counted as ended, and the next one with it after close.
      r.close();
      await r.ended();
      expect(r.state.running).toBe(0);
    } finally {
      r.close();
    }
  });

  it('a worker that exits under every request: the request rejects as failed, after two workers', async () => {
    const r = searchReader(index.db, { entry: entryFile('exit-always', 'exit-always') });
    try {
      expect(await r.warm()).toBe(true);
      const err = await r.read({ op: 'keyword', typed: q(), options: { limit: 30 } }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SearchWorkerError);
      expect((err as SearchWorkerError).reason).toBe('failed');
      expect(r.state.started).toBe(2);
    } finally {
      r.close();
    }
  });

  it('a request past its deadline rejects as late, ends that worker, and the next read starts a fresh one', async () => {
    const r = searchReader(index.db, { entry: entryFile('hang', 'hang') });
    try {
      // Started and ready first: a start slower than the deadline is the next test's case.
      expect(await r.warm()).toBe(true);
      // The worker never answers: without the deadline this read would not return, and the test would time out.
      const err = await r.read({ op: 'cards', ids: [1] }, { deadlineMs: 300 }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SearchWorkerError);
      expect((err as SearchWorkerError).reason).toBe('late');
      expect((err as SearchWorkerError).ms).toBeGreaterThanOrEqual(300);
      await r.ended();
      expect(r.state.running).toBe(0);
      const again = await r.read({ op: 'cards', ids: [1] }, { deadlineMs: 300 }).catch((e: unknown) => e);
      expect((again as SearchWorkerError).reason).toBe('late');
      expect(r.state.started).toBe(2);
    } finally {
      r.close();
    }
  });

  it('a worker not ready within a read\'s deadline: the read rejects as late, and the next refuses at once for the cooldown', async () => {
    const r = searchReader(index.db, { entry: entryFile('slow-start', 'slow-start') });
    try {
      const err = await r.read({ op: 'cards', ids: [1] }, { deadlineMs: 300 }).catch((e: unknown) => e);
      expect((err as SearchWorkerError).reason).toBe('late');
      const again = await r.read({ op: 'cards', ids: [1] }, { deadlineMs: 300 }).catch((e: unknown) => e);
      // Refused by the cooldown before it was queued: that path alone says "a moment ago" and waited 0 ms.
      expect((again as SearchWorkerError).reason).toBe('unavailable');
      expect((again as Error).message).toMatch(/failed to start a moment ago/);
      expect((again as SearchWorkerError).ms).toBe(0);
      expect(r.state.started).toBe(1);
      expect(r.state.coolingUntil).toBeGreaterThan(Date.now());
    } finally {
      r.close();
    }
  });

  it('a read the worker answers with an error (a locked or bad page): a SearchWorkerError, so the search goes on without it; the worker stays', async () => {
    const r = searchReader(index.db, { entry: entryFile('read-fails', 'read-fails') });
    try {
      const err = await r.read({ op: 'cards', ids: [1] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SearchWorkerError);
      expect((err as SearchWorkerError).reason).toBe('failed');
      expect((err as Error).message).toMatch(/database is locked/);
      expect(await r.warm()).toBe(true);
      expect(r.state.started).toBe(1);
    } finally {
      r.close();
    }
  });

  it('a read dropped while a real worker reads it: the worker stops at its next statement, the read rejects at once, and the same worker answers the next', async () => {
    // The reader ends a worker whose read passes its deadline (5 s when none is given), and a loaded machine
    // can take that long to run this worker (2026-12-22): neither read's deadline comes within the test.
    const deadlineMs = 600_000;
    const r = searchReader(index.db, { entry: entryFile('wait-for-drop', 'wait-for-drop'), maxWorkers: 1 });
    try {
      expect(await r.warm()).toBe(true);
      const reading = new AbortController();
      const first = r.read({ op: 'keyword', typed: q(), options: { limit: 30 } }, { signal: reading.signal, deadlineMs }).catch((e: unknown) => e);
      await eventually('the worker reads the request', () => fs.existsSync(path.join(dir, 'wait-for-drop.reading')));
      reading.abort();
      expect(await first).toBeInstanceOf(Error);
      // A worker that did not stop at the drop would read on for ten minutes: this read would outlast the test.
      const next = await r.read({ op: 'cards', ids: [1] }, { deadlineMs });
      expect(next).toHaveLength(1);
      expect(r.state.started).toBe(1);
    } finally {
      r.close();
    }
  });

  it('a read whose signal aborts while it waits leaves the queue at once; the one being read is dropped too', async () => {
    const r = searchReader(index.db, { entry: entryFile('hang-abort', 'hang'), maxWorkers: 1 });
    try {
      const reading = new AbortController();
      const waiting = new AbortController();
      const first = r.read({ op: 'cards', ids: [1] }, { signal: reading.signal }).catch((e: unknown) => e);
      const second = r.read({ op: 'cards', ids: [2] }, { signal: waiting.signal }).catch((e: unknown) => e);
      expect(r.state.pending).toBe(2);
      waiting.abort();
      expect(await second).toBeInstanceOf(Error);
      expect(r.state.pending).toBe(1);
      reading.abort();
      expect(await first).toBeInstanceOf(Error);
      // Aborted before it was asked: rejects without a read.
      const gone = new AbortController();
      gone.abort();
      expect(await r.read({ op: 'cards', ids: [3] }, { signal: gone.signal }).catch((e: unknown) => e)).toBeInstanceOf(Error);
      expect(r.state.started).toBe(1);
    } finally {
      r.close();
    }
  });

  it('a read waiting behind a busy worker starts a second one, which ends after its own shorter idle time', async () => {
    const r = searchReader(index.db, { spareIdleMs: 100 });
    try {
      const [a, b] = await Promise.all([
        r.read({ op: 'keyword', typed: q(), options: { limit: 30 } }),
        r.read({ op: 'keyword', typed: 'the crate dock', options: { limit: 30 } }),
      ]);
      expect(a.hits.length).toBeGreaterThan(0);
      expect(b.hits.length).toBeGreaterThan(0);
      expect(r.state.started).toBe(2);
      await eventually('the spare worker ends after its idle time', () => r.state.running <= 1);
      expect(r.state.running).toBe(1);
      await r.read({ op: 'keyword', typed: q(), options: { limit: 30 } });
      expect(r.state.started).toBe(2);
    } finally {
      r.close();
    }
  });

  it('a read dropped while a worker reads it: every statement after the drop throws instead of reading', async () => {
    const { droppableDb } = await import('../../src/lib/hybrid-search/search-worker-core.js');
    let dropped = false;
    const db = droppableDb(index.db, () => dropped);
    const stmt = db.prepare('SELECT COUNT(*) AS n FROM doc');
    expect((stmt.get() as { n: number }).n).toBeGreaterThan(0);
    expect(db.name).toBe(index.db.name);
    dropped = true;
    expect(() => stmt.get()).toThrow(/dropped/);
    expect(() => db.prepare('SELECT 1').all()).toThrow(/dropped/);
    // A mode switch returns the guarded statement, not the bare one.
    expect(() => db.prepare('SELECT 1').pluck().get()).toThrow(/dropped/);
    expect(() => db.prepare('SELECT 1').raw().all()).toThrow(/dropped/);
  });

  it('an answer that cannot cross to the loop fails that read alone; the worker answers the next', async () => {
    const { serveSearchWorker } = await import('../../src/lib/hybrid-search/search-worker-core.js');
    let listener: ((m: unknown) => void) | undefined;
    const sent: unknown[] = [];
    let refuse = true;
    serveSearchWorker({
      on: (_event, l) => { listener = l; },
      postMessage: (m) => {
        if (refuse && typeof m === 'object' && m !== null && 'answer' in m) { refuse = false; throw new Error('DataCloneError'); }
        sent.push(m);
      },
    }, index.db.name);
    listener!({ id: 1, req: { op: 'cards', ids: [1] } });
    listener!({ id: 2, req: { op: 'cards', ids: [1] } });
    listener!({ close: true });
    expect(sent).toEqual([
      { ready: true },
      { id: 1, ok: false, message: expect.stringMatching(/could not be sent: DataCloneError/) },
      { id: 2, ok: true, answer: expect.any(Array) },
      { closed: true },
    ]);
  });

  it('a build without the worker\'s file: unavailable, and no thread starts', async () => {
    const r = searchReader(index.db, { entry: null });
    try {
      const err = await r.read({ op: 'cards', ids: [1] }).catch((e: unknown) => e);
      expect((err as SearchWorkerError).reason).toBe('unavailable');
      expect(r.state.started).toBe(0);
    } finally {
      r.close();
    }
  });

  it('an in-memory index is read in place', async () => {
    const mem = createSearchIndex({ dbPath: ':memory:' });
    try {
      mem.upsert({ kind: 'task', ref: 'm', title: 'Plum jam', updatedAt: Date.now() });
      const started = _searchWorkersStartedForTesting();
      expect((await mem.searchSemantic('plum jam', { now: NOW, semanticDeadlineMs: 0 }))[0]?.ref).toBe('m');
      expect(await mem.getDocs([{ kind: 'task', ref: 'm' }])).toEqual([mem.getDoc('task', 'm')]);
      expect(_searchWorkersStartedForTesting()).toBe(started);
    } finally {
      mem.close();
    }
  });
});

describe('searchWorkerEntry: where each build keeps the worker\'s file', () => {
  it('the compiled file, from source, a tsup bundle, and a build without it', () => {
    // The compiled file: a second entry under bun's virtual root (scripts/build-binary.mjs).
    expect(searchWorkerEntry('/$bunfs/root/walnut', 'file:///anywhere/dist/cli.js')).toBe('/$bunfs/root/lib/hybrid-search/search-worker.ts');
    expect(fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/build-binary.mjs'), 'utf8')).toMatch(/entrypoints: \[[^\]]*path\.join\(repo, 'src\/lib\/hybrid-search\/search-worker\.ts'\),[^\]]*\]/);
    // From source: beside this module.
    expect(searchWorkerEntry('', 'file:///repo/src/lib/hybrid-search/search-reader.ts')).toBe('/repo/src/lib/hybrid-search/search-worker.ts');
    // A tsup bundle: dist/web/server.js and dist/cli.js find dist/lib/hybrid-search/search-worker.js.
    const dist = path.join(dir, 'dist');
    fs.mkdirSync(path.join(dist, 'lib', 'hybrid-search'), { recursive: true });
    fs.mkdirSync(path.join(dist, 'web'), { recursive: true });
    const built = path.join(dist, 'lib', 'hybrid-search', 'search-worker.js');
    expect(searchWorkerEntry('', `file://${path.join(dist, 'web', 'server.js')}`)).toBeNull();
    fs.writeFileSync(built, '');
    expect(searchWorkerEntry('', `file://${path.join(dist, 'web', 'server.js')}`)).toBe(built);
    expect(searchWorkerEntry('', `file://${path.join(dist, 'cli.js')}`)).toBe(built);
  });
});

const q = (): string => 'crate tunnel replica server';
