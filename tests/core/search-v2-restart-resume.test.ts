/**
 * A full vector pass that a stop cut short is walked on by the next start, from where it stopped
 * (src/core/search/wiring.ts createVectorPassPlanner, VectorPassSnapshot.pass).
 *
 * Why: the next start began the full pass again at the top. On the Mac (2026-12-14) a full walk,
 * paced behind 15 s batches, took longer than the 30 to 60 minutes between deploys, so no full
 * pass drained for 10 hours: every batch of the day was logged with fullPass: true, the top of the
 * table was walked again at every start, and its bottom (its self-heal and quarantine retries)
 * was never reached.
 *
 * The guard: across restarts that each walk only a few calls, the walk scans each doc row at most
 * once per phase and drains, and the drained pass earns the floor its start time allows. The
 * embedder is the text-dependent fixture; the index a temp file reopened as a restarted host would.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  createVectorPassPlanner, LIGHT_PHASE_MAX_NOTE_CHARS, saveVectorPassSnapshot, takeVectorPassSnapshot,
  type VectorPassInFlight, type VectorPassPlanner,
} from '../../src/core/search/wiring.js';
import type { Doc, MissingVecCursor, SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { keysOf, makeTempDir, openTextIndex, paragraphs, passagesOfDoc, type TextIndexHandle } from '../lib/text-embed-index.js';

const dirs: string[] = [];
const handles: TextIndexHandle[] = [];
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const SCAN = 16;

/**
 * At most `calls` backfill calls of a pass as startSearchV2Wiring drives them (light, then all,
 * telling the planner where the walk is after each). Returns what they scanned and whether the
 * pass drained; a pass cut short is aborted as the wiring's stop does.
 */
async function walk(index: SearchIndex, planner: VectorPassPlanner, calls: number, resume?: VectorPassInFlight) {
  let phase: 'light' | 'all' = resume?.phase ?? 'light';
  let cursor: MissingVecCursor | null = resume?.cursor ?? null;
  const floor = resume ? (planner.resumePass(resume), null) : planner.beginPass();
  const out = { full: floor === null, scanned: 0, drained: false };
  for (let n = 0; n < calls; n++) {
    const r = await index.backfillVectors({
      batchDocs: 16, cursor, minUpdatedAt: floor ?? undefined, scanLimit: SCAN,
      maxNoteChars: phase === 'light' ? LIGHT_PHASE_MAX_NOTE_CHARS : undefined,
    });
    out.scanned += r.scanned ?? 0;
    cursor = r.cursor;
    if (r.drained && phase === 'light') { phase = 'all'; cursor = null; planner.passProgress('all', null); continue; }
    if (r.drained) { planner.passDrained(); out.drained = true; return out; }
    planner.passProgress(phase, cursor);
  }
  planner.passAborted();
  return out;
}

function corpus(base: number): Doc[] {
  return Array.from({ length: 120 }, (_, i): Doc => ({
    kind: 'note', ref: `note-${i}`, title: `note ${i}`, note: `body ${i} ${paragraphs(`n${i}`, 1, 120)}`, updatedAt: base + i * 1000,
  }));
}

describe('a full pass cut short by a stop', () => {
  it('the next starts walk on from where it stopped: each row scanned once a phase, then it drains and earns its floor', async () => {
    const dir = makeTempDir('wn-restart-resume-');
    dirs.push(dir);
    const h = openTextIndex(dir);
    handles.push(h);
    const base = Date.now() - 3_600_000;
    const docs = corpus(base);
    for (const d of docs) h.index.upsert(d);

    // Process 1: no floor trusted (a first start, or after a crash): its first pass is full.
    let index = h.index;
    let planner = createVectorPassPlanner();
    const startedAt = Date.now();
    let step = await walk(index, planner, 3);
    expect(step.full).toBe(true);
    let scanned = step.scanned;
    let starts = 1;
    while (!step.drained) {
      saveVectorPassSnapshot(index, planner);
      index = h.reopen();
      const snap = takeVectorPassSnapshot(index);
      expect(snap?.pass).toBeDefined();
      planner = createVectorPassPlanner();
      planner.restore(snap!);
      step = await walk(index, planner, 3, snap!.pass);
      scanned += step.scanned;
      if (++starts > 40) throw new Error('the full pass never drained across restarts');
    }
    // Both phases walk the table once in all: nothing is walked twice for a restart.
    expect(scanned).toBe(2 * docs.length);
    expect(starts).toBeGreaterThan(2);
    // The next full pass is an interval after it drained; its verdict is the first start's: the
    // floor is that start, less the margin.
    const s = planner.state();
    expect(s.lastFullPassAt).toBeGreaterThanOrEqual(startedAt);
    expect(s.lastFullPassAt).toBeLessThanOrEqual(Date.now());
    const next = planner.beginPass();
    expect(next).not.toBeNull();
    expect(next!).toBeLessThanOrEqual(startedAt);
  });

  it('a doc written while a cut pass waited for the next start is still embedded', async () => {
    const dir = makeTempDir('wn-restart-resume-');
    dirs.push(dir);
    const h = openTextIndex(dir);
    handles.push(h);
    const base = Date.now() - 3_600_000;
    const docs = corpus(base);
    for (const d of docs) h.index.upsert(d);
    const p1 = createVectorPassPlanner();
    await walk(h.index, p1, 400); // drains: everything has vectors
    // The next process's full pass is cut, after a write of an old-timestamp doc the walk is
    // already past (a note restored with its old mtime).
    p1.requireFullPass();
    await walk(h.index, p1, 2);
    const restored: Doc = { ...docs[100]!, note: 'restored text that needs a vector', updatedAt: base + 1000 };
    expect(h.index.upsert(restored).changed).toBe(true);
    p1.observeUpsert(restored.updatedAt);
    saveVectorPassSnapshot(h.index, p1);

    const index = h.reopen();
    const snap = takeVectorPassSnapshot(index)!;
    expect(snap.pass).toBeDefined();
    const p2 = createVectorPassPlanner();
    p2.restore(snap);
    const before = h.embedded().length;
    expect((await walk(index, p2, 400, snap.pass)).drained).toBe(true);
    // The resumed walk, or the floor pass after it, embeds it.
    if (!h.embedded().slice(before).includes(keysOf(passagesOfDoc(restored))[0]!)) {
      expect((await walk(index, p2, 400)).drained).toBe(true);
    }
    expect(h.embedded().slice(before)).toEqual(keysOf(passagesOfDoc(restored)));
  });

  it('a record of a pass is refused when it is malformed or from a clock ahead, and an older record still reads', () => {
    const dir = makeTempDir('wn-restart-resume-');
    dirs.push(dir);
    const h = openTextIndex(dir);
    handles.push(h);
    const write = (v: unknown) => h.index.writeHostMeta('walnut.vec-pass.v1', JSON.stringify(v));
    write({ floor: null, fullAt: 0, low: null });
    expect(takeVectorPassSnapshot(h.index)).toBeNull(); // no floor and no pass: nothing to trust
    write({ floor: null, fullAt: 0, low: null, pass: { startedAt: 5, phase: 'sideways', cursor: null } });
    expect(takeVectorPassSnapshot(h.index)).toBeNull();
    write({ floor: null, fullAt: 0, low: null, pass: { startedAt: Date.now() + 3_600_000, phase: 'all', cursor: null } });
    expect(takeVectorPassSnapshot(h.index)).toBeNull();
    write({ floor: 10, fullAt: 0, low: null, pass: { startedAt: 5, phase: 'all', cursor: { updatedAt: 'x', id: 1 } } });
    expect(takeVectorPassSnapshot(h.index)).toBeNull();
    write({ floor: null, fullAt: 0, low: 7, pass: { startedAt: 5, phase: 'all', cursor: { updatedAt: 9, id: 3 } } });
    expect(takeVectorPassSnapshot(h.index)).toEqual({ floor: null, fullAt: 0, low: 7, pass: { startedAt: 5, phase: 'all', cursor: { updatedAt: 9, id: 3 } } });
    write({ floor: 10, fullAt: 4, low: null }); // what a build before this one wrote
    expect(takeVectorPassSnapshot(h.index)).toEqual({ floor: 10, fullAt: 4, low: null });
  });

  it('a planner between passes hands over no pass, and a rebuild drops the one in flight', () => {
    const p = createVectorPassPlanner();
    p.beginPass();
    p.passProgress('all', { updatedAt: 5, id: 2 });
    p.passDrained();
    expect(p.snapshot()?.pass).toBeUndefined();
    p.beginPass();
    p.passProgress('light', { updatedAt: 9, id: 4 });
    p.passAborted();
    expect(p.snapshot()?.pass).toBeUndefined(); // a floor pass (the last one drained) is not resumed
    p.requireFullPass();
    p.beginPass();
    p.passProgress('light', { updatedAt: 9, id: 4 });
    p.requireFullPass();
    expect(p.snapshot()).toBeNull();
  });
});
