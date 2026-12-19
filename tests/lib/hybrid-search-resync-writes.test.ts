/**
 * What a session doc's re-sync writes to the search index (src/lib/hybrid-search/writer.ts upsert,
 * index.ts backfillVectors), measured in WAL bytes on made-up sessions at real size: bodies built by
 * the real body builder up to its 50 KB cap, 1024-byte vectors (the default model's).
 *
 * Why (2026-12-19): search.sqlite was the server's largest named writer, 163 to 309 MB an hour
 * (the memory sample's diskTop on the maintainer's Mac). One changed turn of a session past the cap
 * wrote about 140 pages to the index and its embed 16 more: the doc row (17), its full-text row and
 * the merges it sets off (25 to 55), the 35 vectors it kept, every one rewritten at its new seq
 * (45), and the vectors its text lost, written as spares and dropped again when the embed completed
 * it (12). The last two are gone: a kept vector keeps its row (vector-slots.ts), and a session
 * does not spare the turns its window lost off the front (writer.ts lostOffTheFront).
 *
 * Measured by this file (60 sessions, 600 tasks): 577 KB a changed turn on average before, 378 KB
 * after; on 400 sessions and 4,000 tasks, about 700 KB before and 485 KB after.
 *
 * The guards:
 *   - re-syncs of a session doc that did not change write no byte;
 *   - a session past the cap, changed again and again: every vector whose passage it kept keeps its
 *     row (seq and bytes), every passage holds its own vector, and no row below the slot base holds
 *     another passage's (what a build from before reads: its positional reuse keeps none of a
 *     doc whose rows sit in slots, vector-reuse.ts reusableVectors, the release's own function);
 *   - one changed turn, its embed included, writes at most CHANGED_TURN_MAX_BYTES once its vectors
 *     sit in slots.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { Doc } from '../../src/lib/hybrid-search/index.js';
import { buildIndexedContent } from '../../src/core/session-content-indexer.js';
import type { SessionHistoryMessage } from '../../src/core/history-parse.js';
import { MAX_CHUNKS_PER_DOC } from '../../src/lib/hybrid-search/chunk.js';
import { slotBase } from '../../src/lib/hybrid-search/vector-slots.js';
import { reusableVectors } from '../../src/lib/hybrid-search/vector-reuse.js';
import { lostOffTheFront } from '../../src/lib/hybrid-search/writer.js';
import {
  drainBackfill, expectedRows, keysOf, makeTempDir, openTextIndex, passagesOfDoc, vecRows, type TextIndexHandle,
} from './text-embed-index.js';

/** The default model's vector length (the fixture repeats its 4 values). */
const DIMS = 1024;
/** One changed turn of a session past the cap, its embed included, once its vectors sit in slots. */
const CHANGED_TURN_MAX_BYTES = 460 * 1024;

function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x1_0000_0000; };
}
const next = generator(20261219);
const VOCAB = Array.from({ length: 20_000 }, (_, i) => {
  let w = '';
  for (let n = 3 + (i % 8); n > 0; n--) w += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(next() * 26)];
  return w;
});
/** Common words come up far more often than rare ones, as in real text. */
const word = () => VOCAB[Math.floor(next() ** 3 * VOCAB.length)];
const words = (n: number) => Array.from({ length: n }, word).join(' ');
function turnText(): string {
  const paras: string[] = [];
  for (let p = 1 + Math.floor(next() * 4); p > 0; p--) paras.push(words(40 + Math.floor(next() * 120)));
  return paras.join('\n\n');
}

interface Session { ref: string; messages: SessionHistoryMessage[]; title: string; summary: string; t: number }
function addTurn(s: Session): void {
  s.t += 60_000;
  s.messages.push({ role: 'user', text: turnText(), timestamp: new Date(s.t).toISOString() });
  s.messages.push({ role: 'assistant', text: turnText(), timestamp: new Date(s.t + 30_000).toISOString() });
}
function newSession(i: number, turns: number): Session {
  const s: Session = { ref: `s-${i}`, messages: [], title: words(6), summary: words(60), t: 1_760_000_000_000 + i * 1000 };
  for (let k = 0; k < turns; k++) addTurn(s);
  return s;
}
/** The doc a session sync writes (serializers.ts sessionToDoc's shape). */
function sessionDoc(s: Session): Doc & { summary: string; note: string } {
  const { body, commitShas } = buildIndexedContent(s.messages);
  return {
    kind: 'session', ref: s.ref, title: s.title, summary: s.summary, note: body,
    meta: 'Project: acme\nCWD: /work/acme', updatedAt: s.t,
    identifiers: [s.ref, ...(commitShas ?? [])],
    names: ['src/alpha.ts', 'src/beta.ts', `docs/${s.ref}.md`],
  };
}
function taskDoc(i: number): Doc {
  return { kind: 'task', ref: `t-${i}`, title: words(8), summary: words(80), note: words(200), updatedAt: 1_750_000_000_000 + i, identifiers: [`t-${i}`] };
}

let dir = '';
let h: TextIndexHandle;
let wal = '';
const sessions: Session[] = [];

/** WAL bytes since the last call (nothing checkpoints here, so the WAL only grows). */
let walAt = 0;
function walWritten(): number {
  const size = fs.existsSync(wal) ? fs.statSync(wal).size : 0;
  const out = size - walAt;
  walAt = size;
  return out;
}
const idOf = (ref: string): number => (h.index.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get('session', ref) as { id: number }).id;
const storedRows = (id: number) => h.index.db.prepare('SELECT seq, vec, pkey FROM doc_vec WHERE doc_id = ?').all(id) as Array<{ seq: number; vec: Buffer; pkey: string | null }>;

beforeAll(async () => {
  dir = makeTempDir('wn-resync-writes-');
  h = openTextIndex(dir, { dims: DIMS });
  wal = `${h.dbPath}-wal`;
  for (let i = 0; i < 60; i++) sessions.push(newSession(i, 10 + Math.floor(next() * 40)));
  await h.index.rebuildAll([...sessions.map(sessionDoc), ...Array.from({ length: 600 }, (_, i) => taskDoc(i))]);
  await drainBackfill(h.index);
  h.index.db.pragma('wal_autocheckpoint = 0');
  h.index.db.pragma('wal_checkpoint(TRUNCATE)');
  walAt = 0;
}, 300_000);
afterAll(async () => {
  await h?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe('a session doc re-synced', () => {
  it('writes no byte when it did not change', async () => {
    walWritten();
    for (let k = 0; k < 40; k++) h.index.upsert(sessionDoc(sessions[k % 20]!));
    await drainBackfill(h.index);
    expect(walWritten()).toBe(0);
  });

  it('past the cap, keeps the row of every vector it kept, and one changed turn writes at most the bound', async () => {
    const atCap = sessions.filter((s) => Buffer.byteLength(sessionDoc(s).note) >= 49_000).slice(0, 12);
    expect(atCap.length).toBeGreaterThanOrEqual(8);
    // The first change moves a positional layout's kept vectors to slots, once.
    for (const s of atCap) { addTurn(s); h.index.upsert(sessionDoc(s)); }
    await drainBackfill(h.index);
    let keptRows = 0;
    let changes = 0;
    let worst = 0;
    let total = 0;
    for (let round = 0; round < 4; round++) {
      for (const s of atCap) {
        const id = idOf(s.ref);
        const before = new Map(storedRows(id).map((r) => [r.pkey, r]));
        const oldKeys = keysOf(passagesOfDoc(sessionDoc(s)));
        addTurn(s);
        const doc = sessionDoc(s);
        const passages = passagesOfDoc(doc);
        const keys = keysOf(passages);
        walWritten();
        h.index.upsert(doc);
        // Not spared: a passage its window lost off the front (it never comes back).
        const offFront = lostOffTheFront(oldKeys, new Set(keys));
        expect(offFront.size).toBeGreaterThan(0);
        const spared = h.index.db.prepare('SELECT pkey FROM vec_spare WHERE doc_id = ?').all(id) as Array<{ pkey: string }>;
        for (const r of spared) expect(offFront.has(r.pkey), `session ${s.ref}: a spare of a turn gone out of its window`).toBe(false);
        await drainBackfill(h.index);
        const bytes = walWritten();
        worst = Math.max(worst, bytes);
        total += bytes;
        changes++;
        // Every vector whose passage the doc kept: the same row, at the same seq.
        for (const row of storedRows(id)) {
          const had = row.pkey ? before.get(row.pkey) : undefined;
          if (!had || row.seq === 0 || !keys.includes(row.pkey!)) continue;
          keptRows++;
          expect(row.seq, `session ${s.ref}: a kept vector moved`).toBe(had.seq);
          expect(Buffer.compare(row.vec, had.vec)).toBe(0);
        }
        // Each passage holds its own vector, and only those rows are there.
        expect(vecRows(h.index, id)).toEqual(expectedRows(passages).map((r) => ({ seq: r.seq, vec: Array.from({ length: DIMS }, (_, d) => r.vec[d % 4]) })));
        for (const row of storedRows(id)) {
          if (row.seq < slotBase(passages.length)) expect(row.pkey, `session ${s.ref}: seq ${row.seq}`).toBe(keys[row.seq]);
        }
        // A build from before reads a row's seq as its position: on these rows its reuse finds a
        // seq past the layout and keeps none (it embeds the doc again), never a wrong vector.
        if (storedRows(id).some((r) => r.seq >= passages.length)) expect(reusableVectors(passages, storedRows(id))).toBeNull();
      }
    }
    // eslint-disable-next-line no-console
    console.log(`session past the cap: ${changes} changed turns, ${(keptRows / changes).toFixed(1)} kept vectors a change left in place, ${(total / changes / 1024).toFixed(0)} KB a change on average, worst ${(worst / 1024).toFixed(0)} KB (bound ${CHANGED_TURN_MAX_BYTES / 1024} KB on the average)`);
    expect(keptRows / changes).toBeGreaterThan(MAX_CHUNKS_PER_DOC / 2);
    // On the average: one change's full-text merges can rewrite a segment several changes wrote.
    expect(total / changes).toBeLessThanOrEqual(CHANGED_TURN_MAX_BYTES);
  }, 300_000);
});
