/**
 * No path of the vector backfill embeds a passage whose text the index already holds a vector for
 * (the class guard of task 9bceb9f2, 2026-12-19).
 *
 * The passage worker ran for much of the day, more than a core inside its batches. The question
 * was whether some path embeds text again: a full pass over docs that have vectors, a restart, a
 * batch cut by its budget and taken up again, a doc changed while its passages were embedding, the
 * model released under memory pressure mid-doc, a re-feed of unchanged docs. This runs all of them over one index, in a seeded order, and after every step checks that each text
 * the worker embedded had no vector in the index (doc_vec or vec_spare, any doc) when the step
 * began.
 *
 * Two paths are outside it, known and left as they are (task 9bceb9f2's readings found neither on
 * the production server): a quarantine (the zero marker) drops the doc's vectors, so the next process's retry
 * embeds the whole doc again; and a `spread` doc past the passage cap keeps the newest
 * SPARES_PER_DOC spares, so a chunk its stride shows again after more changes than that is embedded
 * again. The fixture's docs stay inside both. Rows without a key (an older build's) are not made.
 *
 * The second block pins what the backfill and the upserts now report for the log (wiring.ts batch
 * line): the passages a call ran by kind, and what upserts placed again at the write, which the
 * batch line's `spares` never counted.
 *
 * The embedder is the text-dependent fixture (fixtures/text-embed-worker.cjs): each vector is a
 * function of its text, and it logs the key of each text it embeds.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { Doc, SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { MAX_CHUNKS_PER_DOC } from '../../src/lib/hybrid-search/index.js';
import { REUSE_MAX_TEXT_CHARS } from '../../src/lib/hybrid-search/vector-reuse.js';
import {
  drainBackfill, expectedRows, keysOf, makeTempDir, openTextIndex, paragraphs, passagesOfDoc, vecRows,
  type TextIndexHandle,
} from './text-embed-index.js';

const dirs: string[] = [];
const handles: TextIndexHandle[] = [];
function open(): TextIndexHandle {
  const dir = makeTempDir('wn-no-reembed-');
  dirs.push(dir);
  const h = openTextIndex(dir);
  handles.push(h);
  return h;
}
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** Every passage key the index holds a vector for: placed (doc_vec) or spare (vec_spare). */
function heldKeys(index: SearchIndex): Set<string> {
  const rows = index.db.prepare(
    `SELECT pkey FROM doc_vec WHERE pkey IS NOT NULL UNION SELECT pkey FROM vec_spare`,
  ).all() as Array<{ pkey: string }>;
  return new Set(rows.map((r) => r.pkey));
}

/** Paragraph `i` of a doc: distinct text, 300 to 900 chars. */
const para = (label: string, i: number): string => paragraphs(`${label}-${i}`, 1, 300 + ((i * 137) % 600));
const body = (label: string, from: number, to: number): string =>
  Array.from({ length: to - from }, (_, k) => para(label, from + k)).join('\n\n');

describe('no path embeds a passage the index holds a vector for', () => {
  it('full passes, restarts, budget cuts, changes mid-doc, memory pressure and re-feeds, each at least once, then in a seeded order', async () => {
    const h = open();
    let step = '';
    const violations: string[] = [];
    const guarded = new WeakSet<SearchIndex>();
    /** Every backfill call of `ix` checked on its own: what it embedded had no vector when it began. */
    const guard = (ix: SearchIndex): SearchIndex => {
      if (guarded.has(ix)) return ix;
      guarded.add(ix);
      const real = ix.backfillVectors.bind(ix);
      ix.backfillVectors = async (opts) => {
        const held = heldKeys(ix);
        const before = h.embedded().length;
        const r = await real(opts);
        for (const k of h.embedded().slice(before)) if (held.has(k)) violations.push(`${step}: ${k}`);
        return r;
      };
      return ix;
    };
    let index = guard(h.index);
    const reopen = (): void => { index = guard(h.reopen()); };

    // A corpus of every shape the walk meets: one-passage docs (light phase), multi-passage tasks
    // and notes, a note past the passage cap (spread stride), sessions under and past the cap (a
    // tail window that slides), and a session past REUSE_MAX_TEXT_CHARS (not split by its upsert:
    // its vectors wait as spares for the backfill).
    const docs = new Map<string, Doc>();
    let clock = 1_000;
    const put = (doc: Doc): void => { docs.set(`${doc.kind}:${doc.ref}`, doc); index.upsert(doc); };
    for (let i = 0; i < 6; i++) put({ kind: 'note', ref: `short-${i}`, title: `short ${i}`, note: `a short note ${i}`, updatedAt: clock++ });
    for (let i = 0; i < 2; i++) put({ kind: 'task', ref: `task-${i}`, title: `task ${i}`, summary: `what task ${i} delivers`, note: body(`t${i}`, 0, 10), updatedAt: clock++ });
    put({ kind: 'note', ref: 'note-0', title: 'note 0', note: body('n0', 0, 14), updatedAt: clock++ });
    put({ kind: 'note', ref: 'note-big', title: 'a long design note', note: body('nb', 0, 80), updatedAt: clock++ });
    put({ kind: 'session', ref: 's-small', title: 'a short session', note: body('ss', 0, 12), updatedAt: clock++ });
    put({ kind: 'session', ref: 's-long', title: 'a long session', note: body('sl', 0, 90), updatedAt: clock++ });
    put({ kind: 'session', ref: 's-plan', title: 'a session with a plan', summary: paragraphs('plan', 18, 900), note: body('sp', 0, 90), updatedAt: clock++ });
    expect(passagesOfDoc(docs.get('note:note-big')!)).toHaveLength(MAX_CHUNKS_PER_DOC);
    expect(passagesOfDoc(docs.get('session:s-long')!)).toHaveLength(MAX_CHUNKS_PER_DOC);
    const plan = docs.get('session:s-plan')!;
    expect(plan.title.length + plan.summary!.length + plan.note!.length).toBeGreaterThan(REUSE_MAX_TEXT_CHARS);
    step = 'first drain';
    await drainBackfill(index);
    expect(h.embedded().length).toBeGreaterThan(0);

    let seed = 9_123;
    const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
    const grow: Record<string, number> = {};
    /** A change to one doc (`ref`, else one at random): text added at its end, a paragraph edited, or its window slid. */
    const change = (ref?: string): void => {
      const keys = [...docs.keys()];
      const key = ref ? keys.find((k) => k.endsWith(`:${ref}`))! : keys[rand(keys.length)]!;
      const doc = docs.get(key)!;
      const g = (grow[key] = (grow[key] ?? 0) + 1);
      const op = rand(3);
      let note = doc.note ?? '';
      if (op === 0) note = `${note}\n\n${para(`${doc.ref}-add`, g)}`;
      else if (op === 1) {
        const parts = note.split('\n\n');
        parts[rand(parts.length)] = para(`${doc.ref}-edit`, g);
        note = parts.join('\n\n');
      } else note = `${note.split('\n\n').slice(1).join('\n\n') || note}\n\n${para(`${doc.ref}-slide`, g)}`;
      put({ ...doc, note, updatedAt: clock++ });
    };

    const kinds: Record<string, () => Promise<void>> = {
      'full pass with nothing changed': async () => { await drainBackfill(index); },
      'restart, then a full pass': async () => { reopen(); await drainBackfill(index); },
      // Changes, then calls cut by a 1 ms budget (one passage each), a restart mid-way, the rest.
      'budget-cut batches across a restart': async () => {
        for (const ref of ['s-long', 'note-big', 's-plan']) change(ref);
        for (let i = 0; i < 4; i++) await index.backfillVectors({ batchDocs: 16, budgetMs: 1 });
        reopen();
        await drainBackfill(index, { budgetMs: 1 });
      },
      // A change lands while a doc is half embedded: the half stays, and the new text joins it.
      'a change mid-doc': async () => {
        change('task-0');
        change('s-long');
        for (let i = 0; i < 3; i++) await index.backfillVectors({ batchDocs: 16, budgetMs: 1 });
        change('s-long');
        change('task-0');
        await drainBackfill(index);
      },
      // The model is released under memory pressure with a doc half done, then comes back.
      'memory pressure mid-doc': async () => {
        change('note-big');
        change('s-plan');
        for (let i = 0; i < 2; i++) await index.backfillVectors({ batchDocs: 16, budgetMs: 1 });
        await index.suspendEmbedder();
        expect(await index.backfillVectors({ batchDocs: 16 })).toMatchObject({ embedded: 0, drained: false });
        index.resumeEmbedder();
        await drainBackfill(index);
      },
      // A boot's re-feed: every doc again, unchanged, and one with only its meta moved.
      'a re-feed of unchanged docs': async () => {
        for (const doc of docs.values()) index.upsert(doc);
        const task = docs.get('task:task-1')!;
        put({ ...task, meta: `Host: elsewhere ${clock}`, updatedAt: clock++ });
        await drainBackfill(index);
      },
      'plain changes and a drain': async () => {
        for (let c = 0; c < 4; c++) change();
        await drainBackfill(index);
      },
    };
    const names = Object.keys(kinds);
    const order = [...names, ...Array.from({ length: 8 }, () => names[rand(names.length)]!)];
    for (const [n, name] of order.entries()) {
      step = `${n + 1}. ${name}`;
      await kinds[name]!();
    }
    expect(violations).toEqual([]);
    // Each stored vector is still the embedding of the passage at its seq, and the run embedded text.
    for (const doc of docs.values()) {
      const id = (index.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(doc.kind, doc.ref) as { id: number }).id;
      expect(vecRows(index, id)).toEqual(expectedRows(passagesOfDoc(doc)));
    }
  }, 180_000);
});

describe('what the backfill and the upserts report for the log', () => {
  it('passages by kind per call, and per kind what the upserts placed again', async () => {
    const h = open();
    const index = h.index;
    const task: Doc = { kind: 'task', ref: 'counted', title: 'counted', note: body('c', 0, 10), updatedAt: 1 };
    const session: Doc = { kind: 'session', ref: 'counted-s', title: 'counted session', note: body('cs', 0, 8), updatedAt: 2 };
    index.upsert(task);
    index.upsert(session);
    // New docs: nothing to place again, not split by the upsert.
    expect(index.takeUpsertVectorCounts()).toEqual({
      task: { docs: 1, passages: 0, reused: 0, unsplit: 1, same: 0, compared: 0 },
      session: { docs: 1, passages: 0, reused: 0, unsplit: 1, same: 0, compared: 0 },
    });
    const r = await index.backfillVectors({ batchDocs: 16 });
    expect(r.passagesByKind).toEqual({ task: passagesOfDoc(task).length, session: passagesOfDoc(session).length });
    expect(r.passages).toBe(passagesOfDoc(task).length + passagesOfDoc(session).length);

    // A paragraph more: the upsert places every vector whose passage text is unchanged.
    const grown = { ...task, note: `${task.note}\n\n${para('c', 10)}`, updatedAt: 3 };
    const before = new Set(keysOf(passagesOfDoc(task)));
    const kept = passagesOfDoc(grown).filter((p, seq) => seq > 0 && before.has(keysOf([p])[0]!)).length;
    expect(index.upsert(grown).reusedVectors).toBe(kept);
    index.upsert(session); // unchanged: not counted
    expect(index.takeUpsertVectorCounts()).toEqual({
      // `same` counts the digest too, whose vector waits for the new passages.
      task: { docs: 1, passages: passagesOfDoc(grown).length, reused: kept, unsplit: 0, same: kept + 1, compared: passagesOfDoc(grown).length },
    });
    expect(index.takeUpsertVectorCounts()).toEqual({}); // taken
    const after = await index.backfillVectors({ batchDocs: 16 });
    expect(after.passagesByKind).toEqual({ task: after.passages });
    // A call that ran no inference reports no kinds.
    expect((await index.backfillVectors({ batchDocs: 16 })).passagesByKind).toBeUndefined();
  }, 60_000);
});
