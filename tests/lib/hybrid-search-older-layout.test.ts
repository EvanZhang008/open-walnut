/**
 * Vectors an older build stored are never put on another text, and an index this build wrote is read
 * right by the release before (src/lib/hybrid-search/vector-slots.ts, vector-reuse.ts, writer.ts
 * relayOut, replica.ts).
 *
 * The splitter changed on 2026-12-24 without dropping the vectors (chunk.ts PASSAGE_POLICY_VERSION).
 * A row below the slot base was written at a position the splitter of its build gave
 * (passagesFromStart), and a row from before 2026-12-14, or in a copy, says so by nothing but its seq.
 * Every case starts from such rows, and checks each stored vector against the embedding of the text
 * it stands for, and which texts the worker was asked for.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { Doc, SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { passagesFromStart } from '../../src/lib/hybrid-search/chunk.js';
import { passageKey, REUSE_MAX_TEXT_CHARS } from '../../src/lib/hybrid-search/vector-reuse.js';
import { slotBase } from '../../src/lib/hybrid-search/vector-slots.js';
import {
  drainBackfill, expectedRows, keysOf, makeTempDir, openTextIndex, paragraphs, passagesOfDoc, TEXT_KINDS, vecRows, type TextIndexHandle,
} from './text-embed-index.js';

const dirs: string[] = [];
const handles: TextIndexHandle[] = [];
function open(): TextIndexHandle {
  const dir = makeTempDir('wn-older-layout-');
  dirs.push(dir);
  const h = openTextIndex(dir);
  handles.push(h);
  return h;
}
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

type Text = Doc & { note: string };
const olderPassages = (d: Text): string[] => passagesFromStart(d, TEXT_KINDS[d.kind]?.passages).passages;
const body = (label: string, n: number): string =>
  Array.from({ length: n }, (_, i) => paragraphs(`${label}-${i}`, 1, 150 + ((i * 137) % 700))).join('\n\n');
const vecOf = (text: string): number[] => expectedRows([text])[0]!.vec;

/** The rows as a build from before wrote them: seq = position in ITS passages, with the key or without. */
function storeAsOlderBuild(index: SearchIndex, docId: number, passages: string[], seqs: number[], keyed: boolean): void {
  const insert = index.db.prepare('INSERT INTO doc_vec (doc_id, seq, vec, pkey) VALUES (?, ?, ?, ?)');
  for (const seq of seqs) insert.run(docId, seq, Buffer.from(Int8Array.from(vecOf(passages[seq]!)).buffer), keyed ? passageKey(passages[seq]!) : null);
}
const rowsOf = (index: SearchIndex, docId: number) =>
  index.db.prepare('SELECT seq, vec, pkey FROM doc_vec WHERE doc_id = ? ORDER BY seq').all(docId) as Array<{ seq: number; vec: Buffer; pkey: string | null }>;
const plain = (b: Buffer): number[] => [...new Int8Array(b.buffer, b.byteOffset, b.byteLength)];

/** A doc the two splitters cut apart: at a position both have a passage, and not the same one. */
function docOf(kind: string, ref: string, size = 34): Text {
  for (let i = 0; i < 20; i++) {
    const d: Text = { kind, ref, title: ref, note: body(`${ref}${i}`, size), updatedAt: 1 };
    const [now, older] = [passagesOfDoc(d), olderPassages(d)];
    if (now.filter((p, at) => older[at] !== undefined && older[at] !== p).length > 3) return d;
  }
  throw new Error('no made-up doc the two splitters cut apart');
}

describe.each(['task', 'session'])('rows of an older build (%s)', (kind) => {
  it.each([true, false])('a complete doc that changes: every vector it keeps is of the passage it stands for (keyed: %s)', async (keyed) => {
    const h = open();
    const v1 = docOf(kind, 'changes');
    const { docId } = h.index.upsert(v1);
    const older = olderPassages(v1);
    storeAsOlderBuild(h.index, docId, older, older.map((_, i) => i), keyed);
    const v2 = { ...v1, note: `${v1.note}\n\n${paragraphs('later', 1)}`, updatedAt: 2 };
    const r = h.index.upsert(v2);
    const now = passagesOfDoc(v2);
    const both = now.filter((p) => older.includes(p));
    expect(both.length).toBeGreaterThan(1);
    expect(r.reusedVectors).toBe(both.length - 1); // the digest waits for the rest
    for (const row of vecRows(h.index, docId)) expect(row.vec).toEqual(vecOf(now[row.seq]!));
    await drainBackfill(h.index);
    expect(h.embedded().sort()).toEqual(keysOf(now.filter((p) => !older.includes(p))).sort());
    expect(vecRows(h.index, docId)).toEqual(expectedRows(now));
  });

  it.each([true, false])('a half-embedded doc that did not change: the backfill goes on by text, not by position (keyed: %s)', async (keyed) => {
    const h = open();
    const v = docOf(kind, 'half');
    const { docId } = h.index.upsert(v);
    const older = olderPassages(v);
    const held = older.map((_, i) => i).filter((i) => i > 0 && i % 3 !== 0);
    storeAsOlderBuild(h.index, docId, older, held, keyed);
    await drainBackfill(h.index);
    const now = passagesOfDoc(v);
    const had = new Set(held.map((i) => older[i]!));
    expect(vecRows(h.index, docId)).toEqual(expectedRows(now));
    expect(h.embedded().sort()).toEqual(keysOf(now.filter((p) => !had.has(p))).sort());
  });
});

/** Paragraphs of a text past REUSE_MAX_TEXT_CHARS, which an upsert does not split. */
const LONG = 150;

it.each(['task', 'session'])('a half-embedded doc too long for an upsert to split keeps its vectors when the backfill goes on (%s)', async (kind) => {
  const h = open();
  const v = docOf(kind, 'long', LONG);
  expect(v.note.length).toBeGreaterThan(REUSE_MAX_TEXT_CHARS);
  const { docId } = h.index.upsert(v);
  const older = olderPassages(v);
  const held = older.map((_, i) => i).filter((i) => i > 0 && i % 3 !== 0);
  storeAsOlderBuild(h.index, docId, older, held, false);
  await drainBackfill(h.index);
  const now = passagesOfDoc(v);
  const had = new Set(held.map((i) => older[i]!));
  expect(now.filter((p) => had.has(p)).length).toBeGreaterThan(1);
  expect(vecRows(h.index, docId)).toEqual(expectedRows(now));
  expect(h.embedded().sort()).toEqual(keysOf(now.filter((p) => !had.has(p))).sort());
});

describe('a change to meta only', () => {
  it.each([
    ['no keys', 34, false, true], ['no keys, too long to split', LONG, false, true], ['keys, too long to split', LONG, true, true],
    ['no keys, half embedded', 34, false, false],
  ])('leaves every vector where it is (%s)', async (_, size, keyed, complete) => {
    const h = open();
    const v1 = docOf('task', 'meta', size);
    const { docId } = h.index.upsert({ ...v1, meta: 'Project: one' });
    const older = olderPassages(v1);
    storeAsOlderBuild(h.index, docId, older, older.map((__, i) => i).filter((i) => complete || i % 3 !== 0), keyed);
    const before = rowsOf(h.index, docId);
    expect(h.index.upsert({ ...v1, meta: 'Project: two', updatedAt: 2 })).toMatchObject({ changed: true, reusedVectors: before.length });
    expect(rowsOf(h.index, docId)).toEqual(before);
    if (!complete) return;
    await drainBackfill(h.index);
    expect(h.embedded()).toEqual([]);
    expect(rowsOf(h.index, docId)).toEqual(before);
  });

  it('embeds a doc again whose rows without a key cannot be of its text', async () => {
    const h = open();
    const v1 = docOf('task', 'meta');
    const { docId } = h.index.upsert({ ...v1, meta: 'Project: one' });
    const older = olderPassages(v1);
    storeAsOlderBuild(h.index, docId, [...older, 'of a longer text'], [...older, ''].map((_, i) => i), false);
    h.index.upsert({ ...v1, meta: 'Project: two', updatedAt: 2 });
    expect(rowsOf(h.index, docId)).toEqual([]);
    await drainBackfill(h.index);
    expect(vecRows(h.index, docId)).toEqual(expectedRows(passagesOfDoc(v1)));
  });

  it('keeps the passages an older build laid out, and embeds nothing', async () => {
    const h = open();
    const v1 = docOf('task', 'meta');
    const { docId } = h.index.upsert({ ...v1, meta: 'Project: one' });
    const older = olderPassages(v1);
    storeAsOlderBuild(h.index, docId, older, older.map((_, i) => i), true);
    const before = rowsOf(h.index, docId);
    expect(h.index.upsert({ ...v1, meta: 'Project: two', updatedAt: 2 })).toMatchObject({ changed: true, reusedVectors: older.length, same: older.length });
    await drainBackfill(h.index);
    expect(h.embedded()).toEqual([]);
    expect(rowsOf(h.index, docId)).toEqual(before);
    // The next change of the text reads them by their keys.
    const v3 = { ...v1, note: `${v1.note}\n\n${paragraphs('later', 1)}`, updatedAt: 3 };
    h.index.upsert(v3);
    await drainBackfill(h.index);
    expect(vecRows(h.index, docId)).toEqual(expectedRows(passagesOfDoc(v3)));
  });

  it('a text of the same length is another text', async () => {
    const h = open();
    const v1 = docOf('task', 'length');
    const { docId } = h.index.upsert(v1);
    await drainBackfill(h.index);
    const v2 = { ...v1, note: `${v1.note.slice(0, -1)}!`, updatedAt: 2 };
    h.index.upsert(v2);
    await drainBackfill(h.index);
    expect(vecRows(h.index, docId)).toEqual(expectedRows(passagesOfDoc(v2)));
  });
});

describe('going back to the release before', () => {
  /**
   * How that release (vector-slots.ts of 2026-12-19, readHeldRows and coveredPositions) goes on with a
   * half-embedded doc: a row below the slot base holds the passage at its seq, its key not even read,
   * and a slot row the passage its key names. Position in its own passages -> vector.
   */
  function heldByTheReleaseBefore(rows: Array<{ seq: number; vec: Buffer; pkey: string | null }>, passages: string[]): Map<number, number[]> {
    const out = new Map<number, number[]>();
    const base = slotBase(passages.length);
    for (const r of rows) if (r.seq < base && r.seq < passages.length) out.set(r.seq, plain(r.vec));
    const keys = passages.map(passageKey);
    for (const r of rows) {
      const p = r.seq >= base && r.pkey ? keys.indexOf(r.pkey) : -1;
      if (p > 0 && !out.has(p)) out.set(p, plain(r.vec));
    }
    return out;
  }

  it.each(['task', 'session'])('a doc this build half embedded, or changed, gives it no vector of another text (%s)', async (kind) => {
    const h = open();
    let v = docOf(kind, 'back');
    const { docId } = h.index.upsert(v);
    const check = (what: string): void => {
      const passages = olderPassages(v);
      const held = heldByTheReleaseBefore(rowsOf(h.index, docId), passages);
      for (const [p, vec] of held) if (p > 0) expect(vec, `${what}: its passage ${p}`).toEqual(vecOf(passages[p]!));
    };
    // Half embedded, a call that stops at once after another, past the place where the two splitters part.
    const parted = passagesOfDoc(v).findIndex((p, i) => olderPassages(v)[i] !== p);
    for (let i = 0; i < 60 && rowsOf(h.index, docId).length < parted + 2; i++) await h.index.backfillVectors({ budgetMs: 0 });
    const half = rowsOf(h.index, docId);
    expect(half.length).toBeGreaterThan(parted);
    expect(half.some((r) => r.seq === 0)).toBe(false);
    check('half embedded');
    await drainBackfill(h.index);
    // Changed, and waiting for its new passages.
    for (let s = 0; s < 4; s++) {
      v = { ...v, note: `${paragraphs(`front${s}`, 1, 300)}\n\n${v.note}\n\n${paragraphs(`back${s}`, 1, 500)}`, updatedAt: s + 2 };
      h.index.upsert(v);
      expect(rowsOf(h.index, docId).some((r) => r.seq === 0)).toBe(false);
      check(`change ${s}`);
      if (s % 2) await drainBackfill(h.index);
    }
  });
});

describe('a follower\'s copy', () => {
  const put = (from: SearchIndex, to: SearchIndex, d: Text, keys: boolean): number => {
    const docs = from.replica.exportDocs([{ kind: d.kind, ref: d.ref }]);
    expect(docs[0]!.vectors.length).toBeGreaterThan(3);
    to.replica.importDocs(docs.map((x) => ({ ...x, vectors: x.vectors.map((v) => (keys ? v : { seq: v.seq, vec: v.vec })), tag: 't' })));
    return (to.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(d.kind, d.ref) as { id: number }).id;
  };

  it('holds each vector with its key, so a write of its own keeps the ones whose text it kept', async () => {
    const [leader, copy] = [open(), open()];
    const v1 = docOf('task', 'copied');
    leader.index.upsert(v1);
    await drainBackfill(leader.index);
    const id = put(leader.index, copy.index, v1, true);
    expect(rowsOf(copy.index, id)).toEqual(rowsOf(leader.index, (leader.index.db.prepare('SELECT id FROM doc').get() as { id: number }).id));
    const v2 = { ...v1, note: `${v1.note}\n\n${paragraphs('there', 1)}`, updatedAt: 2 };
    const r = copy.index.upsert(v2);
    const now = passagesOfDoc(v2);
    expect(r.reusedVectors).toBe(now.filter((p) => passagesOfDoc(v1).includes(p)).length - 1);
    for (const row of vecRows(copy.index, id)) expect(row.vec).toEqual(vecOf(now[row.seq]!));
  });

  it.each(['the build before', 'this build'])('from a source that sends no keys (rows laid out by %s): no vector on another text', async (by) => {
    const [leader, copy] = [open(), open()];
    const v1 = docOf('task', 'keyless');
    const { docId } = leader.index.upsert(v1);
    const older = olderPassages(v1);
    if (by === 'this build') await drainBackfill(leader.index);
    else storeAsOlderBuild(leader.index, docId, older, older.map((_, i) => i), true);
    const id = put(leader.index, copy.index, v1, false);
    const v2 = { ...v1, note: `${v1.note}\n\n${paragraphs('there', 1)}`, updatedAt: 2 };
    copy.index.upsert(v2);
    const now = passagesOfDoc(v2);
    const rows = vecRows(copy.index, id);
    for (const row of rows) expect(row.vec).toEqual(vecOf(now[row.seq]!));
    // Rows of this build sit in slots, which say nothing without a key: none is reused.
    if (by === 'this build') expect(rows).toEqual([]);
    else expect(rows.length).toBeGreaterThan(0);
  });
});

describe('what the upserts report', () => {
  it('`same` counts the passages whose text was there before, with or without a vector', async () => {
    const h = open();
    const v1 = docOf('session', 'same');
    h.index.upsert(v1);
    await drainBackfill(h.index);
    h.index.takeUpsertVectorCounts();
    // Two changes before the backfill comes: the second finds the first one's new passages without vectors.
    const v2 = { ...v1, note: `${v1.note}\n\n${paragraphs('a', 3, 1_300)}`, updatedAt: 2 };
    const v3 = { ...v2, note: `${v2.note}\n\n${paragraphs('b', 1, 1_300)}`, updatedAt: 3 };
    const count = (was: Text, now: Text): number => passagesOfDoc(now).filter((p) => passagesOfDoc(was).includes(p)).length;
    const r2 = h.index.upsert(v2);
    const r3 = h.index.upsert(v3);
    expect([r2.same, r3.same]).toEqual([count(v1, v2), count(v2, v3)]);
    expect(r3.same!).toBeGreaterThan(r3.reusedVectors!);
    const total = passagesOfDoc(v2).length + passagesOfDoc(v3).length;
    expect(h.index.takeUpsertVectorCounts()).toEqual({
      session: { docs: 2, passages: total, reused: r2.reusedVectors! + r3.reusedVectors!, unsplit: 0, same: r2.same! + r3.same!, compared: total },
    });
  });
});
