/**
 * The second walk of a long vector pass (src/core/search/rested-walk.ts): a doc that rested, or
 * changed, after the pass went past it is embedded before the backlog below it, and the pass goes on
 * from where it stood.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRestedWalk, RESTED_WALK_EVERY_MS } from '../../../src/core/search/rested-walk.js';
import { SETTLE_MS } from '../../../src/core/search/settle.js';
import type { Doc, MissingVecCursor } from '../../../src/lib/hybrid-search/index.js';
import { makeTempDir, openTextIndex, paragraphs, vecRows, type TextIndexHandle } from '../../lib/text-embed-index.js';

describe('when it runs', () => {
  it('not in a pass that ends sooner, then again and again, leaving the pass as much run time as it took', () => {
    const walk = createRestedWalk();
    const began = 10 * SETTLE_MS;
    walk.passBegan(began);
    expect(walk.next(began + RESTED_WALK_EVERY_MS - 1, began)).toBeNull();
    let now = began + RESTED_WALK_EVERY_MS;
    expect(walk.next(now, began)).toEqual({ cursor: null, floor: began - SETTLE_MS, opened: true });
    // A yielded batch hands back a null cursor, and the walk stays open.
    walk.went(now, false, null, 15_000);
    expect(walk.next(now, began)).toEqual({ cursor: null, floor: began - SETTLE_MS, opened: false });
    walk.went(now, false, { updatedAt: 5, id: 7 }, 15_000);
    expect(walk.next(now, began)?.cursor).toEqual({ updatedAt: 5, id: 7 });
    now += 3 * RESTED_WALK_EVERY_MS;
    walk.went(now, true, null, 10_000);
    // Hours in which nothing ran (the person at work) are not the pass's turn.
    now += 5 * 60 * 60_000;
    expect(walk.next(now, began)).toBeNull();
    walk.passRan(30_000);
    expect(walk.next(now, began)).toBeNull();
    walk.passRan(10_000);
    expect(walk.next(now, began)?.opened).toBe(true);
    // Batches that ran, but not yet ten minutes.
    walk.went(now, true, null, 1_000);
    walk.passRan(2_000);
    expect(walk.next(now + RESTED_WALK_EVERY_MS - 1, began)).toBeNull();
  });

  it('at once in a pass taken on from the process before, and anew in the next pass', () => {
    const walk = createRestedWalk();
    walk.passBegan(1_000, true);
    expect(walk.next(1_000, 500)?.opened).toBe(true);
    walk.passBegan(2_000);
    expect(walk.next(2_000, 2_000)).toBeNull();
  });
});

describe('on an index', () => {
  const dirs: string[] = [];
  const handles: TextIndexHandle[] = [];
  afterEach(async () => {
    for (const h of handles.splice(0)) await h.close();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('embeds the doc the pass went past, before the rest of the backlog', async () => {
    const dir = makeTempDir('wn-rested-walk-');
    dirs.push(dir);
    const h = openTextIndex(dir);
    handles.push(h);
    const began = Date.now();
    const doc = (ref: string, updatedAt: number): Doc & { note: string } => ({ kind: 'task', ref, title: ref, note: paragraphs(ref, 4, 700), updatedAt });
    for (let i = 0; i < 12; i++) h.index.upsert(doc(`old-${i}`, began - 5 * SETTLE_MS - i));
    const { docId: busy } = h.index.upsert(doc('busy', began - 1_000));
    const walk = createRestedWalk();
    walk.passBegan(began);
    let now = began;
    let cursor: MissingVecCursor | null = null;
    const batch = async (): Promise<boolean> => {
      const rested = walk.next(now, began);
      const r = await h.index.backfillVectors({
        batchDocs: 2, cursor: rested ? rested.cursor : cursor, ...(rested ? { minUpdatedAt: rested.floor } : {}),
        stillChanging: (d) => now - d.updatedAt < SETTLE_MS,
      });
      if (rested) walk.went(now, r.drained, r.cursor, 1); else { cursor = r.cursor; walk.passRan(1); }
      return !rested && r.drained;
    };
    const left = (): number => (h.index.db.prepare('SELECT COUNT(*) AS n FROM doc WHERE id NOT IN (SELECT doc_id FROM doc_vec)').get() as { n: number }).n;
    await batch();
    expect(vecRows(h.index, busy)).toEqual([]);
    now += SETTLE_MS;
    const { docId: later } = h.index.upsert(doc('later', now - SETTLE_MS + 1));
    now += 1;
    await batch();
    expect(vecRows(h.index, busy).length).toBeGreaterThan(1);
    expect(vecRows(h.index, later).length).toBeGreaterThan(1);
    expect(left()).toBeGreaterThan(5);
    for (let i = 0; i < 40 && !await batch(); i++) { /* the pass, from where it stood */ }
    expect(left()).toBe(0);
  });
});
