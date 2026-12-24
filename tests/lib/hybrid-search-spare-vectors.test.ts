/**
 * A change re-embeds only passages whose text the doc never had a vector for
 * (src/lib/hybrid-search/vector-reuse.ts: doc_vec.pkey and the spares in vec_spare).
 *
 * Measured 2026-12-14 with the text-dependent fixture: of the passages a doc's
 * changes sent to the worker, these had a vector for the same text already: the
 * digest (seq 0) of every multi-passage doc at every change, all 40 passages of a
 * doc past REUSE_MAX_TEXT_CHARS (a session with a plan in its summary, a task
 * with a long log), the chunks a `spread` doc past the cap showed again, and the
 * vectors of an embed an upsert raced (refused and thrown away). On the Mac the
 * worker ran at two cores for hours on that.
 *
 * The class guard is the first block: every change shape below, and a seeded
 * run of mixed edits, must embed exactly the passages whose text is new to the
 * doc (none its previous version had a vector for, nor, for a `spread` doc past
 * the cap, any version since), and leave every stored vector the embedding of
 * the passage at its seq. A new way to drop a vector fails it.
 *
 * The embedder is the fixture worker (fixtures/text-embed-worker.cjs): each
 * vector is a function of its text, and it logs the key of each text it embeds.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { Doc } from '../../src/lib/hybrid-search/index.js';
import { MAX_CHUNKS_PER_DOC } from '../../src/lib/hybrid-search/index.js';
import { createWriter } from '../../src/lib/hybrid-search/writer.js';
import { REUSE_MAX_TEXT_CHARS, SPARES_PER_DOC } from '../../src/lib/hybrid-search/vector-reuse.js';
import {
  drainBackfill, expectedRows, keysOf, makeTempDir, openTextIndex, paragraphs, passagesOfDoc, vecRows,
  TEXT_KINDS, type TextIndexHandle,
} from './text-embed-index.js';

const dirs: string[] = [];
const handles: TextIndexHandle[] = [];
function open(knobs: { holdMs?: number } = {}): TextIndexHandle {
  const dir = makeTempDir('wn-spare-vec-');
  dirs.push(dir);
  const h = openTextIndex(dir, knobs);
  handles.push(h);
  return h;
}
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const idOf = (h: TextIndexHandle, doc: Pick<Doc, 'kind' | 'ref'>): number =>
  (h.index.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(doc.kind, doc.ref) as { id: number }).id;
const spareCount = (h: TextIndexHandle, docId: number): number =>
  (h.index.db.prepare('SELECT COUNT(*) AS n FROM vec_spare WHERE doc_id = ?').get(docId) as { n: number }).n;

/** Paragraph `i` of a doc's body: distinct text, about 300 to 900 chars. */
function para(label: string, i: number): string {
  return paragraphs(`${label}-${i}`, 1, 300 + ((i * 137) % 600));
}
const body = (label: string, from: number, to: number): string =>
  Array.from({ length: to - from }, (_, k) => para(label, from + k)).join('\n\n');
/** Paragraphs of about 1000 chars: one passage each, so `to - from` over 39 is past the cap. */
const wide = (label: string, from: number, to: number): string =>
  Array.from({ length: to - from }, (_, k) => paragraphs(`${label}-${from + k}`, 1, 1000)).join('\n\n');

/** A complete doc that keeps its spares: `spread` and past the cap (index.ts sparesKept). */
const keepsSpares = (doc: Doc): boolean =>
  TEXT_KINDS[doc.kind]?.passages?.overflow !== 'tail' && passagesOfDoc(doc).length >= MAX_CHUNKS_PER_DOC;

/**
 * Feeds `versions` of one doc in order, draining after each, and checks each change: the worker
 * embedded exactly the passages whose text is new to the doc, and every stored vector is the
 * embedding of the passage at its seq. New to the doc: not in its previous version, nor, while it
 * keeps its spares (a `spread` doc past the cap), in any version since it began to keep them.
 */
async function expectOnlyNewText(h: TextIndexHandle, versions: Doc[]): Promise<{ embedded: number; passages: number }> {
  let had = new Set<string>();
  let embedded = 0;
  let passages = 0;
  for (const [step, doc] of versions.entries()) {
    const before = h.embedded().length;
    h.index.upsert(doc);
    await drainBackfill(h.index);
    const keys = keysOf(passagesOfDoc(doc));
    const fresh = [...new Set(keys.filter((k) => !had.has(k)))].sort();
    const now = h.embedded().slice(before);
    expect({ step, embedded: [...now].sort() }).toEqual({ step, embedded: fresh });
    expect(vecRows(h.index, idOf(h, doc))).toEqual(expectedRows(passagesOfDoc(doc)));
    had = keepsSpares(doc) ? new Set([...had, ...keys]) : new Set(keys);
    embedded += now.length;
    passages += keys.length;
  }
  return { embedded, passages };
}

describe('a change embeds only the passages whose text is new to the doc', () => {
  it('a task note that grows a paragraph at a time: its digest is not embedded again', async () => {
    const h = open();
    const versions = Array.from({ length: 6 }, (_, s): Doc => ({
      kind: 'task', ref: 'grow', title: 'rotate the marina keys', note: body('log', 0, 12 + s), updatedAt: s + 1,
    }));
    await expectOnlyNewText(h, versions);
  });

  it('a session whose window slides (tail policy past the cap)', async () => {
    const h = open();
    const versions = Array.from({ length: 6 }, (_, s): Doc => ({
      kind: 'session', ref: 'slide', title: 'a long session', note: wide('turn', 2 * s, 50 + 2 * s), updatedAt: s + 1,
    }));
    expect(passagesOfDoc(versions[0]!)).toHaveLength(MAX_CHUNKS_PER_DOC);
    await expectOnlyNewText(h, versions);
  });

  it(`a doc past the split bound (${REUSE_MAX_TEXT_CHARS} chars) that grows: only its new text, and the upsert does not split it`, async () => {
    const h = open();
    const base = { kind: 'session', ref: 'big', title: 'a session with a plan', summary: paragraphs('plan', 18, 900) };
    const versions = Array.from({ length: 5 }, (_, s): Doc => ({ ...base, note: wide('turn', 0, 55 + s), updatedAt: s + 1 }));
    for (const v of versions) expect(v.title.length + v.summary!.length + v.note!.length).toBeGreaterThan(REUSE_MAX_TEXT_CHARS);
    await expectOnlyNewText(h, versions);
  });

  it('a structured doc past the cap (spread): a chunk shown again keeps its vector', async () => {
    const h = open();
    const versions = Array.from({ length: 8 }, (_, s): Doc => ({
      kind: 'note', ref: 'spread', title: 'a long design note', note: wide('section', 0, 45 + s), updatedAt: s + 1,
    }));
    expect(passagesOfDoc(versions[0]!)).toHaveLength(MAX_CHUNKS_PER_DOC);
    await expectOnlyNewText(h, versions);
  });

  it('an edit in the middle, a paragraph in front, text removed and put back, and meta alone', async () => {
    const h = open();
    const v0: Doc = { kind: 'task', ref: 'edits', title: 'edits', note: body('p', 0, 14), meta: 'Project: one', updatedAt: 1 };
    const mid = body('p', 0, 14).replace(para('p', 6), para('changed', 6));
    await expectOnlyNewText(h, [
      v0,
      { ...v0, note: mid, updatedAt: 2 },
      { ...v0, note: `${para('front', 0)}\n\n${mid}`, updatedAt: 3 },
      { ...v0, note: body('p', 0, 9), updatedAt: 4 },
      { ...v0, note: body('p', 0, 14), updatedAt: 5 },
      { ...v0, note: body('p', 0, 14), meta: 'Project: two', updatedAt: 6 },
    ]);
  });

  it('a seeded run of mixed edits on kinds of both policies', async () => {
    const h = open();
    let seed = 42;
    const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
    for (const kind of ['note', 'session']) {
      let paras = Array.from({ length: 30 }, (_, i) => para(`${kind}-start`, i));
      const versions: Doc[] = [];
      for (let s = 0; s < 14; s++) {
        const op = rand(4);
        if (op === 0) paras = [...paras, ...Array.from({ length: 1 + rand(5) }, (_, i) => para(`${kind}-add${s}`, i))];
        else if (op === 1) paras = paras.map((p, i) => (i === rand(paras.length) ? para(`${kind}-edit${s}`, i) : p));
        else if (op === 2) paras = paras.slice(rand(3));
        else paras = [...paras.slice(0, 10), ...Array.from({ length: 25 }, (_, i) => para(`${kind}-wide${s}`, i)), ...paras.slice(10)];
        versions.push({ kind, ref: `mixed-${kind}`, title: `mixed ${kind}`, note: paras.join('\n\n'), updatedAt: s + 1 });
      }
      await expectOnlyNewText(h, versions);
    }
  });

  it('an embed an upsert raced gives its vectors to the new text', async () => {
    const h = open({ holdMs: 40 });
    const v1: Doc = { kind: 'task', ref: 'race', title: 'moving target', note: body('old', 0, 10), updatedAt: 1 };
    const { docId } = h.index.upsert(v1);
    const run = h.index.backfillVectors({ batchDocs: 16 });
    // Wait on the work, not a clock: a few passages in, the doc grows.
    for (let i = 0; i < 400 && h.embedded().length < 4; i++) await new Promise((r) => setTimeout(r, 25));
    expect(h.embedded().length).toBeGreaterThanOrEqual(4);
    const v2: Doc = { ...v1, note: `${v1.note}\n\n${para('new', 0)}`, updatedAt: 2 };
    h.index.upsert(v2);
    expect((await run).embedded).toBe(0); // the write for v1 was refused
    const sent = new Set(h.embedded());
    const before = h.embedded().length;
    await drainBackfill(h.index);
    const again = h.embedded().slice(before).filter((k) => sent.has(k));
    expect(again).toEqual([]);
    expect(vecRows(h.index, docId)).toEqual(expectedRows(passagesOfDoc(v2)));
  });
});

describe('the keys and spares themselves', () => {
  it('a restart keeps the keys: the first change after it splits only the new text', () => {
    const dir = makeTempDir('wn-spare-keys-');
    dirs.push(dir);
    const h = openTextIndex(dir);
    handles.push(h);
    const v1: Doc = { kind: 'task', ref: 'keys', title: 'keys', note: body('k', 0, 12), updatedAt: 1 };
    const id = h.index.upsert(v1).docId;
    const p1 = passagesOfDoc(v1);
    // As the backfill writes them: each vector with the key of its text.
    createWriter(h.index.db).writeVectors(id, expectedRows(p1).map((r) => Int8Array.from(r.vec)), undefined, keysOf(p1));
    let splits = 0;
    // A writer of a restarted process: no keys in memory.
    const writer = createWriter(h.index.db, { passagesOf: (d) => { splits++; return passagesOfDoc(d); } });
    const v2 = { ...v1, note: `${v1.note}\n\n${para('k', 12)}`, updatedAt: 2 };
    expect(writer.upsert(v2).reusedVectors).toBe(p1.length - 1);
    expect(splits).toBe(1);
  });

  it('a doc past the split bound whose rows an older build partly wrote (no key on one) keeps its keyed rows', async () => {
    const h = open();
    const big: Doc = { kind: 'session', ref: 'mixed-rows', title: 'mixed rows', summary: paragraphs('plan', 18, 900), note: wide('turn', 0, 55), updatedAt: 1 };
    const id = h.index.upsert(big).docId;
    const p = passagesOfDoc(big);
    const keys = keysOf(p);
    // seq 3 as an older build writes it: no key.
    createWriter(h.index.db).writeVectors(id, expectedRows(p).map((r) => Int8Array.from(r.vec)), undefined, keys.map((k, seq) => (seq === 3 ? undefined : k)) as string[]);
    // A change to meta only: every row stays, the one without a key too.
    h.index.upsert({ ...big, meta: 'Host: elsewhere', updatedAt: 2 });
    const before = h.embedded().length;
    await drainBackfill(h.index);
    expect(h.embedded().slice(before)).toEqual([]);
    // Its text changes: the row without a key cannot be told apart, the keyed ones stay.
    const later: Doc = { ...big, note: `${big.note}\n\n${paragraphs('later', 1)}`, updatedAt: 3 };
    h.index.upsert(later);
    await drainBackfill(h.index);
    const now = passagesOfDoc(later);
    const lost = keysOf(now).filter((k) => k === keys[3] || !keys.includes(k));
    expect(lost.length).toBeLessThan(now.length - 5);
    expect(h.embedded().slice(before).sort()).toEqual(lost.sort());
    expect(vecRows(h.index, id)).toEqual(expectedRows(now));
  });

  it('spares never outnumber SPARES_PER_DOC, and a doc that is not past the cap keeps none once complete', async () => {
    const h = open();
    let v: Doc = { kind: 'session', ref: 'bounded', title: 'bounded', note: body('t', 0, 70), updatedAt: 1 };
    h.index.upsert(v);
    await drainBackfill(h.index);
    const id = idOf(h, v);
    for (let s = 1; s <= 6; s++) {
      v = { ...v, note: body('t', 12 * s, 70 + 12 * s), updatedAt: 1 + s };
      h.index.upsert(v);
      expect(spareCount(h, id)).toBeLessThanOrEqual(SPARES_PER_DOC);
      await drainBackfill(h.index);
      expect(spareCount(h, id)).toBe(0); // a tail doc never shows a dropped chunk again
    }
    const small: Doc = { kind: 'note', ref: 'small', title: 'small', note: body('s', 0, 8), updatedAt: 1 };
    h.index.upsert(small);
    await drainBackfill(h.index);
    h.index.upsert({ ...small, note: body('s', 1, 9), updatedAt: 2 });
    await drainBackfill(h.index);
    expect(spareCount(h, idOf(h, small))).toBe(0);
  });

  it('a removed doc takes its spares with it', async () => {
    const h = open();
    const v: Doc = { kind: 'note', ref: 'gone', title: 'gone', note: wide('g', 0, 45), updatedAt: 1 };
    h.index.upsert(v);
    await drainBackfill(h.index);
    const id = idOf(h, v);
    h.index.upsert({ ...v, note: wide('g', 0, 46), updatedAt: 2 });
    await drainBackfill(h.index);
    expect(spareCount(h, id)).toBeGreaterThan(0);
    h.index.remove('note', 'gone');
    expect((h.index.db.prepare('SELECT COUNT(*) AS n FROM vec_spare').get() as { n: number }).n).toBe(0);
  });

  it('a spare is never placed under another model, also after an older build swapped the model', async () => {
    const dir = makeTempDir('wn-spare-model-');
    dirs.push(dir);
    const h = openTextIndex(dir);
    handles.push(h);
    const v: Doc = { kind: 'note', ref: 'm', title: 'model', note: wide('m', 0, 45), updatedAt: 1 };
    h.index.upsert(v);
    await drainBackfill(h.index);
    h.index.upsert({ ...v, note: wide('m', 0, 46), updatedAt: 2 });
    await drainBackfill(h.index);
    const id = idOf(h, v);
    expect(spareCount(h, id)).toBeGreaterThan(0);
    // This code swaps the model: the vectors and the spares go.
    const swapped = h.reopen({ holdMs: 1 });
    expect(swapped.vectorsWiped).toBe(true);
    expect(spareCount(h, id)).toBe(0);
    await drainBackfill(swapped);
    swapped.upsert({ ...v, note: wide('m', 0, 47), updatedAt: 3 });
    await drainBackfill(swapped);
    expect(spareCount(h, id)).toBeGreaterThan(0);
    // An older build swaps it (it drops doc_vec and knows no spares), then this code opens the
    // file under that model: the spares were kept under another model and go.
    const model = (swapped.db.prepare(`SELECT value FROM meta WHERE key = 'embed_model'`).get() as { value: string }).value;
    const older = JSON.stringify({ ...JSON.parse(model.slice('fake/text:'.length)), holdMs: 2 });
    swapped.db.exec(`DELETE FROM doc_vec`);
    swapped.db.prepare(`UPDATE meta SET value = ? WHERE key = 'embed_model'`).run(`fake/text:${older}`);
    const after = h.reopen({ holdMs: 2 });
    expect(after.vectorsWiped).toBe(false);
    expect(spareCount(h, id)).toBe(0);
  });

  it('the kinds of the fixture are the policies these cases need', () => {
    expect(TEXT_KINDS.session!.passages?.overflow).toBe('tail');
    expect(TEXT_KINDS.note!.passages).toBeUndefined(); // the default, spread
  });
});
