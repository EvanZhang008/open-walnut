/**
 * Another machine embeds for this index (EmbedderConfig.elsewhere, embed-elsewhere.ts): a query while
 * no warm query worker is here, and passages before this machine's passage worker.
 *
 * Most indexes below name a worker file that does not exist and count what they would start: a
 * search that ranks by meaning there read its vectors, its recall and its rescore with no worker.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createSearchIndex, type EmbedElsewhere, type PassageSource, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { borrowedEmbedder } from '../../src/lib/hybrid-search/borrowed-embedder.js';
import { sampleStoredPassages } from '../../src/lib/hybrid-search/stored-passages.js';
import type { Embedder } from '../../src/lib/hybrid-search/embedder.js';
import { drainBackfill, makeTempDir, paragraphs, TEXT_KINDS } from './text-embed-index.js';

const TEXT_WORKER = new URL('./fixtures/text-embed-worker.cjs', import.meta.url).pathname;

/** Two topics, one axis each: the query shares no word with the doc it means. */
const CAT = /kitten|feline/i;
const vecOf = (text: string): Int8Array => (CAT.test(text) ? Int8Array.from([127, 3, 0, 0]) : Int8Array.from([3, 127, 0, 0]));

interface Fake extends EmbedElsewhere { queries: string[]; asked: Array<{ texts: string[]; doc: PassageSource }>; up: boolean }
function fake(over: Partial<EmbedElsewhere> = {}): Fake {
  const f: Fake = {
    queries: [], asked: [], up: true,
    queryReady: () => f.up,
    query: async (text) => { f.queries.push(text); return { vec: vecOf(text), by: 'other' }; },
    passagesReady: () => f.up,
    passages: async (texts, doc) => { f.asked.push({ texts, doc }); return { rows: texts.map(vecOf), by: 'other' }; },
    ...over,
  };
  return f;
}

let dir = '';
const makeDir = (): string => (dir ||= makeTempDir('wn-elsewhere-'));
const open: SearchIndex[] = [];
function make(elsewhere: EmbedElsewhere | null, opts: { worker?: string; warnings?: string[]; moduleUrl?: () => null } = {}): SearchIndex {
  makeDir();
  const index = createSearchIndex({
    dbPath: path.join(dir, `s${open.length}.sqlite`), kinds: TEXT_KINDS,
    // Its worker's own lines alone: a loaded machine also warns of slow queries.
    logger: (level, msg) => { if ((level === 'warn' || level === 'error') && /embed worker|quarantined/.test(msg)) opts.warnings?.push(msg); },
    embedder: {
      modelId: 'fake/text:' + JSON.stringify({ logFile: path.join(dir, 'local.log') }), dims: 4,
      workerPath: opts.worker ?? path.join(dir, 'no-such-worker.js'), elsewhere: () => elsewhere,
      ...(opts.moduleUrl ? { moduleUrl: opts.moduleUrl } : {}),
    },
  });
  open.push(index);
  return index;
}
const localTexts = (): number => (fs.existsSync(path.join(dir, 'local.log')) ? fs.readFileSync(path.join(dir, 'local.log'), 'utf8').split('\n').filter(Boolean).length : 0);

afterEach(async () => {
  for (const i of open.splice(0)) { await i.stopEmbedder().catch(() => {}); i.close(); }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

function seed(index: SearchIndex): void {
  index.upsert({ kind: 'note', ref: 'cat', title: 'A kitten naps on the couch', updatedAt: 1_000 });
  index.upsert({ kind: 'note', ref: 'bill', title: 'Quarterly invoice totals', updatedAt: 2_000 });
}

describe('a machine that gave its model back', () => {
  it('still embeds new text and finds by meaning, and starts no worker', async () => {
    const warnings: string[] = [];
    const other = fake();
    const index = make(other, { warnings });
    seed(index);
    await index.suspendEmbedder();
    expect(await drainBackfill(index)).toMatchObject({ embedded: 2 });
    const states: string[] = [];
    const hits = await index.searchSemantic('sleeping feline', { semanticDeadlineMs: 20_000, onSemantic: (s) => states.push(s) });
    expect(states).toEqual(['ok']);
    expect(hits[0]?.ref).toBe('cat');
    expect(index.embedShortTexts.running()).toEqual({ query: false, passage: false });
    // A worker that was asked for would have warned: its file does not exist.
    expect(warnings).toEqual([]);
    expect(index.embedCounts()).toMatchObject({ query: { other: { texts: 1 } }, passage: { other: { texts: 2 } } });
  });

  it('asks once for a text however its searches differ, and reads a cached one with no worker', async () => {
    const other = fake();
    const index = make(other);
    seed(index);
    await index.suspendEmbedder();
    await drainBackfill(index);
    for (const kinds of [undefined, ['note'], ['task', 'note']]) {
      expect((await index.searchSemantic('sleeping feline', { semanticDeadlineMs: 20_000, kinds }))[0]?.ref).toBe('cat');
    }
    expect(other.queries).toEqual(['sleeping feline']);
  });

  it('passes over a doc no other machine may read, tells how far down it waits, and quarantines nothing', async () => {
    const warnings: string[] = [];
    const other = fake();
    const take = other.passages;
    other.passages = async (texts, doc, space) => (doc.ref === 'cat' ? 'kept' : take(texts, doc, space));
    const index = make(other, { warnings });
    seed(index);
    await index.suspendEmbedder();
    const r = await index.backfillVectors({});
    expect(r).toMatchObject({ embedded: 1, passagesBy: { other: { passages: 1 } }, waiting: { docs: 1, lowestUpdatedAt: 1_000 } });
    expect(r.stalled).toBeUndefined();
    expect(index.db.prepare('SELECT count(*) AS n FROM doc_vec').get()).toEqual({ n: 1 });
    expect(warnings).toEqual([]);
  });

  it('holds its place while the other machine has no room, and with none at all does what it did before', async () => {
    const other = fake({ passages: async () => 'busy' });
    const index = make(other);
    seed(index);
    await index.suspendEmbedder();
    expect(await index.backfillVectors({})).toMatchObject({ embedded: 0, drained: false, yielded: 'busy', cursor: null });
    other.up = false;
    expect(await index.backfillVectors({})).toEqual({ embedded: 0, drained: false, cursor: null });
    const states: string[] = [];
    await index.searchSemantic('kitten', { semanticDeadlineMs: 20_000, onSemantic: (s) => states.push(s) });
    expect(states).toEqual(['skipped']);
  });
});

describe('a machine whose model may load', () => {
  it('does not run it when told not to: what the other may not read waits, and so does all of it once the other is gone', async () => {
    const other = fake();
    const take = other.passages;
    other.passages = async (texts, doc, space) => (doc.ref === 'cat' ? 'kept' : take(texts, doc, space));
    const index = make(other, { worker: TEXT_WORKER });
    seed(index);
    expect(await index.backfillVectors({ notHere: true })).toMatchObject({ embedded: 1, passagesBy: { other: { passages: 1 } }, waiting: { docs: 1, lowestUpdatedAt: 1_000 } });
    other.passages = async () => null;
    expect(await index.backfillVectors({ notHere: true })).toMatchObject({ embedded: 0, drained: false, yielded: 'busy' });
    expect(index.embedShortTexts.running().passage).toBe(false);
    expect(localTexts()).toBe(0);
    expect(await index.backfillVectors({})).toMatchObject({ embedded: 1, passagesBy: { local: { passages: 1 } } });
  });

  it('waits no longer than its caller for a slow answer, loads nothing meanwhile, and keeps the answer', async () => {
    let answer: (v: { vec: Int8Array; by: string }) => void = () => {};
    const other = fake({ query: () => new Promise((resolve) => { answer = resolve; }) });
    const index = make(other, { worker: TEXT_WORKER });
    seed(index);
    await drainBackfill(index);
    await index.releasePassageWorker();
    const states: string[] = [];
    const search = () => index.searchSemantic('sleeping feline', { semanticDeadlineMs: 60, onSemantic: (s) => states.push(s) });
    await search(); // the answer never came: only its own wait can have ended it
    expect(states).toEqual(['timeout']);
    expect(index.embedShortTexts.running().query).toBe(false);
    answer({ vec: vecOf('feline'), by: 'other' });
    const late = await index.searchSemantic('sleeping feline', { semanticDeadlineMs: 20_000, onSemantic: (s) => states.push(s) });
    expect(states).toEqual(['timeout', 'ok']);
    expect(late[0]?.ref).toBe('cat');
    expect(index.embedShortTexts.running().query).toBe(false);
  });

  it('does not call an answer whole while its recall is still being read', async () => {
    // The vector is there at once; no time at all is left for the recall behind it.
    const index = make(fake(), { worker: TEXT_WORKER });
    seed(index);
    await drainBackfill(index);
    const states: string[] = [];
    const search = (ms: number) => index.searchSemantic('sleeping feline', { semanticDeadlineMs: ms, onSemantic: (s) => states.push(s) });
    // 1 ms: its first read waits for the vector worker's start, which no machine does in that time.
    expect(await search(1)).toEqual([]);
    expect(states).toEqual(['timeout']);
    expect((await search(20_000))[0]?.ref).toBe('cat');
    expect(states).toEqual(['timeout', 'ok']);
  });

  it('embeds here when the other machine refuses, query and passages, as with no other machine', async () => {
    const other = fake({ query: async () => null, passages: async () => null });
    const index = make(other, { worker: TEXT_WORKER });
    seed(index);
    await drainBackfill(index);
    expect(localTexts()).toBe(2);
    const states: string[] = [];
    await index.searchSemantic('kitten', { semanticDeadlineMs: 20_000, onSemantic: (s) => states.push(s) });
    expect(states).toEqual(['ok']);
    expect(index.embedShortTexts.running().query).toBe(true);
    // Warm now: the other machine is not asked.
    other.query = async () => { throw new Error('asked while warm'); };
    await index.searchSemantic('invoice', { semanticDeadlineMs: 20_000, onSemantic: (s) => states.push(s) });
    expect(states).toEqual(['ok', 'ok']);
  });

  it('gives a long doc the same rows as its own worker, taking what comes in parts', async () => {
    const { createRequire } = await import('node:module');
    const { textVec } = createRequire(import.meta.url)('./fixtures/text-vec.cjs') as { textVec: (t: string) => Int8Array };
    const doc = { kind: 'note', ref: 'long', title: 'Long', note: paragraphs('long', 12), updatedAt: 5 };
    const sizes: number[] = [];
    const parts = fake({ passages: async (texts) => { sizes.push(texts.length); return { rows: texts.slice(0, 3).map(textVec), by: 'other' }; } });
    const [there, here] = [make(parts), make(null, { worker: TEXT_WORKER })];
    for (const index of [there, here]) { index.upsert(doc); await drainBackfill(index); }
    const rows = (i: SearchIndex) => i.db.prepare('SELECT seq, hex(vec) AS vec, pkey FROM doc_vec ORDER BY seq').all();
    expect(rows(there)).toEqual(rows(here));
    expect(rows(there).length).toBeGreaterThan(8);
    expect(sizes[0]).toBe(8);
  });

  it('never offers the passages of an index that only borrows this model', async () => {
    const other = fake();
    const lender = make(other, { worker: TEXT_WORKER });
    const borrower = createSearchIndex({ dbPath: path.join(dir, 'borrower.sqlite'), kinds: TEXT_KINDS, borrowEmbedder: lender });
    open.push(borrower);
    seed(borrower);
    await drainBackfill(borrower);
    expect(other.asked).toEqual([]);
    expect(localTexts()).toBe(2);
    // Its queries are the lender's, and with the lender's worker away its own file is still read.
    await lender.suspendEmbedder();
    const states: string[] = [];
    await borrower.searchSemantic('sleeping feline', { semanticDeadlineMs: 20_000, onSemantic: (s) => states.push(s) });
    expect(states).toEqual(['ok']);
    expect(other.queries).toEqual(['sleeping feline']);
  });
});

describe('the warm-up of a machine that gave its model back', () => {
  it('reaches the other machine every time, never a cache', async () => {
    const other = fake();
    const index = make(other);
    await index.suspendEmbedder();
    expect(await index.warmQueryWorker(20_000)).toBe(true);
    await expect.poll(async () => { await index.warmQueryWorker(20_000); return new Set(other.queries).size; }).toBeGreaterThanOrEqual(2);
    // No text twice: the other machine keeps a cache of its own.
    expect(new Set(other.queries).size).toBe(other.queries.length);
  });
});

describe('a model given back while the other machine takes nothing', () => {
  it('holds the walk where it is: no stall, which would wait for the next sweep', async () => {
    const warnings: string[] = [];
    let taking = false;
    const other = fake({ passages: async (texts) => (taking ? { rows: texts.map(vecOf), by: 'other' } : null) });
    const index = make(other, { warnings });
    seed(index);
    await index.suspendEmbedder();
    const held = await index.backfillVectors({ batchDocs: 4 });
    expect(held).toMatchObject({ embedded: 0, drained: false });
    expect(held.stalled).toBeUndefined();
    expect(warnings).toEqual([]);
    taking = true;
    expect(await drainBackfill(index)).toMatchObject({ embedded: 2 });
  });
});

describe('a machine without the model library', () => {
  it('passes over a doc no other machine may read, and the docs after it are embedded there', async () => {
    const other = fake({ passages: async (texts, doc) => (doc.ref === 'cat' ? 'kept' : { rows: texts.map(vecOf), by: 'other' }) });
    const index = make(other, { moduleUrl: () => null });
    seed(index);
    index.upsert({ kind: 'note', ref: 'old', title: 'An older note', updatedAt: 1 });
    expect(await drainBackfill(index)).toMatchObject({ embedded: 2 });
    const refs = (index.db.prepare('SELECT ref FROM doc WHERE id IN (SELECT doc_id FROM doc_vec) ORDER BY ref').all() as Array<{ ref: string }>).map((r) => r.ref);
    expect(refs).toEqual(['bill', 'old']);
  });
});

describe('an index that borrows this model', () => {
  it('says so when its own recall was not read, instead of answering that nothing is near', async () => {
    const vec = vecOf('kitten');
    const lender = { embedQuery: async () => ({ vec, recall: [] }), recallRead: async () => null } as unknown as Embedder;
    const borrowed = borrowedEmbedder({ embedder: lender, modelId: 'fake/text', dims: 4 }, path.join(makeDir(), 'b.sqlite'), async () => [1]);
    expect(await borrowed.embedQuery('feline', 1_000, 5)).toMatchObject({ recall: [], recallMissing: true });
    // Its docs could not be listed in time: the same, never an empty recall that reads as complete.
    const unlisted = borrowedEmbedder({ embedder: lender, modelId: 'fake/text', dims: 4 }, path.join(makeDir(), 'c.sqlite'), async () => null);
    expect(await unlisted.embedQuery('feline', 1_000, 5)).toMatchObject({ recall: [], recallMissing: true });
  });
});

describe('stored passages to compare with', () => {
  it('gives the event loop its turn during a long scan, and ends with the index', async () => {
    const index = make(fake());
    for (let i = 0; i < 20; i++) index.upsert({ kind: 'note', ref: `n${i}`, title: `Note ${i}`, updatedAt: i + 1 });
    await drainBackfill(index);
    let clock = 0;
    let turns = 0;
    let closed = false;
    const scan = () => sampleStoredPassages(index.db, (d) => [d.title], 4, 4, () => false, {
      now: () => (clock += 0.4), turn: async () => { turns++; if (turns === 3) closed = true; }, closed: () => closed,
    });
    await scan();
    // Ended at its third turn, not at the 20th doc.
    expect(turns).toBe(3);
  });

  it('finds them behind newer docs that have no vectors, and takes a long doc only when there is no short one', async () => {
    const index = make(fake());
    index.upsert({ kind: 'note', ref: 'long', title: 'Long', note: paragraphs('long', 12), updatedAt: 3_000 });
    await drainBackfill(index);
    expect((await index.storedPassages(4, () => true)).map((p) => p.ref)).toEqual(['long']);
    seed(index);
    await drainBackfill(index);
    index.upsert({ kind: 'note', ref: 'new', title: 'No vector yet', updatedAt: 4_000 });
    expect((await index.storedPassages(4, () => true)).map((p) => p.ref).sort()).toEqual(['bill', 'cat']);
  });

  it('gives texts with the vectors stored for exactly them, only of docs the caller allows', async () => {
    const index = make(fake());
    seed(index);
    await drainBackfill(index);
    const got = await index.storedPassages(4, (d) => d.ref === 'cat');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'note', ref: 'cat' });
    expect([...got[0]!.vec]).toEqual([...vecOf(got[0]!.text)]);
  });
});
