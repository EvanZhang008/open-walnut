/**
 * The coverage probes of a search (query.ts: one MATCH per query word over the candidate docs, for
 * the coverage, the body coverage and the note-only focus) are read off the loop thread when the
 * search is async (searchSemantic), in one worker read for the whole search. The answer must be the
 * one the synchronous path (search) gives: the same docs, in the same order, with the same scores.
 * EXPECTED was captured from the synchronous path before the probes moved (trunk fa86f29abf).
 *
 * The index is a file: an in-memory one is read in place, and would never reach the worker.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSearchIndex, type ScoredHit, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { _probeReadsForTesting, _resetProbeFallbackLogForTesting } from '../../src/lib/hybrid-search/query.js';
import { _keptWorkersStartedForTesting, ReaderClosedError, readOffThread } from '../../src/lib/sqlite-read-worker.js';

const FILLER = 'The crate rides the pallet and the dock crew stacks it before the round. ';

let dir = '';
let index: SearchIndex;
const warns: Array<{ msg: string; data?: Record<string, unknown> }> = [];

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-coverage-off-loop-'));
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

describe('coverage probes read off the loop thread', () => {
  it.each(QUERIES)('%s: searchSemantic answers what the synchronous search answered', async (q) => {
    const sync = index.search(q, { limit: 30 });
    const before = _probeReadsForTesting();
    const async = await index.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
    const after = _probeReadsForTesting();
    // A query with candidates reads its probes on the worker, once; none falls back to this thread.
    expect(after.here).toBe(before.here);
    expect(after.offThread - before.offThread).toBe(sync.length > 0 ? 1 : 0);
    if (process.env.CAPTURE_COVERAGE) console.info(`CAPTURE ${JSON.stringify(q)}: ${JSON.stringify(shape(sync))},`);
    expect(shape(async)).toEqual(shape(sync));
    async.forEach((h, i) => expect(h.score).toBeCloseTo(sync[i]!.score, 9));
    if (!process.env.CAPTURE_COVERAGE) expect(shape(sync)).toEqual(EXPECTED[q]);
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

describe('a worker that cannot read the index', () => {
  it('the probes are read on the loop: the same answer, and one throttled warning with the error', async () => {
    _resetProbeFallbackLogForTesting();
    const file = path.join(dir, 'search.sqlite');
    const q = 'tunnel server replica redesign';
    const sync = index.search(q, { limit: 30 });
    // A handle that has not searched yet: its worker starts on its first search, and opens the
    // index by its path; the open handle keeps reading the moved file.
    const fresh = createSearchIndex({ dbPath: file, ...opts() });
    fs.renameSync(file, `${file}.moved`);
    try {
      const before = _probeReadsForTesting();
      warns.length = 0;
      // The first: the worker fails to open. The second: inside the cooldown, refused at once.
      const first = await fresh.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
      const second = await fresh.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
      const after = _probeReadsForTesting();
      expect(after.here - before.here).toBe(2);
      expect(after.offThread).toBe(before.offThread);
      expect(shape(first)).toEqual(shape(sync));
      expect(shape(second)).toEqual(shape(sync));
      const fallback = warns.filter((w) => /coverage probes could not be read on a worker/.test(w.msg));
      expect(fallback).toHaveLength(1);
      expect(String(fallback[0]!.data?.error)).not.toBe('');
    } finally {
      fs.renameSync(`${file}.moved`, file);
      fresh.close();
    }
  });
});

describe('the kept worker of a handle', () => {
  const q = 'crate tunnel replica server';
  it('one worker serves every search of a handle', async () => {
    const h = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    try {
      const started = _keptWorkersStartedForTesting();
      const before = _probeReadsForTesting();
      for (let i = 0; i < 5; i++) await h.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
      expect(_keptWorkersStartedForTesting() - started).toBe(1);
      expect(_probeReadsForTesting().offThread - before.offThread).toBe(5);
    } finally {
      h.close();
    }
  });

  it('a search in flight when its handle closes ends as a search on a closed handle does: no read on the loop, no warning', async () => {
    _resetProbeFallbackLogForTesting();
    const h = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    const before = _probeReadsForTesting();
    warns.length = 0;
    // The search runs up to its probe read, then waits on the worker; the handle closes then.
    const inFlight = h.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
    h.close();
    await expect(inFlight).rejects.toBeInstanceOf(ReaderClosedError);
    expect(_probeReadsForTesting()).toEqual(before);
    expect(warns.filter((w) => /coverage probes/.test(w.msg))).toEqual([]);
  });

  it('each handle owns its own, by handle and not by file: closing one leaves the other reading on its worker', async () => {
    const a = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    const b = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), ...opts() });
    try {
      const started = _keptWorkersStartedForTesting();
      await a.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
      await b.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
      expect(_keptWorkersStartedForTesting() - started).toBe(2);
      a.close();
      const before = _probeReadsForTesting();
      const hits = await b.searchSemantic(q, { limit: 30, semanticDeadlineMs: 0 });
      expect(hits.length).toBeGreaterThan(0);
      expect(_probeReadsForTesting()).toEqual({ offThread: before.offThread + 1, here: before.here });
      expect(_keptWorkersStartedForTesting() - started).toBe(2);
    } finally {
      try { a.close(); } catch { /* closed */ }
      b.close();
    }
  });
});
