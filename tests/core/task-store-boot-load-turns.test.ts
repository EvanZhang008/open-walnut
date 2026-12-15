/**
 * The task store's boot load decodes its rows in slices of at least 7 ms of the loop each
 * (task-store-load.ts BOOT_DECODE_SLICE_MS), so on a busy loop it waits for few turns.
 *
 * 2026-12-14 to 15, clouddev's host replica: the rows were decoded in 4 ms slices while the session
 * daemon and the session side started on the same loop, and 160 to 330 ms of decoding took 4,168 to
 * 9,469 ms of wall time: each slice gave the loop one turn, and each turn waited behind their
 * synchronous file writes and spawns.
 *
 * Here other work holds the loop 3 ms in every turn it gets, as a start's steps do, and each time
 * the loop was away from it while rows decoded is one slice: a slice ends only once its time is
 * spent, so a slice is never shorter than its size (a busy host only makes it longer). The slice at
 * 4 ms, or the call at the decode's default, is under 7 ms in nearly every slice. The store is sized
 * from a decode measured here first, so the decode spans many slices on a fast machine too.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-boot-load-turns'));
const decode = vi.hoisted(() => ({ calls: 0, onStart: () => {}, onEnd: () => {}, onRow: () => {} }));
vi.mock('../../src/core/task-store-load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-store-load.js')>();
  return {
    ...actual,
    decodeTaskRowsInSlices: async (...args: Parameters<typeof actual.decodeTaskRowsInSlices>) => {
      decode.calls++;
      decode.onStart();
      // Each row the decode reads tells onRow: a turn the loop gave it that decoded no row is no slice.
      const rows = new Proxy(args[0], {
        get(target, key, receiver) {
          if (typeof key === 'string' && key.charCodeAt(0) >= 48 && key.charCodeAt(0) <= 57) decode.onRow();
          return Reflect.get(target, key, receiver);
        },
      });
      try { return await actual.decodeTaskRowsInSlices(rows, args[1], args[2]); } finally { decode.onEnd(); }
    },
  };
});

import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';

/** The shortest a slice may be: the decode's slice is 8 ms, and 4 ms gave 4,000 to 9,500 ms on a start. */
const SLICE_AT_LEAST_MS = 7;
/** The decode's wall time, measured alone, the store is sized to. */
const DECODE_TARGET_MS = 100;
const FIRST_ROWS = 3000;
const MOST_ROWS = 24_000;

function restart(): void {
  taskDb.closeDb();
  tm._resetForTesting();
}

// Rows as heavy as a real store's (about 4 KB of text each, JSON columns, tags).
async function addRows(from: number, n: number): Promise<void> {
  await tm.addTasksBulk(Array.from({ length: n }, (_, k) => {
    const i = from + k;
    return {
      title: `Task ${i}`, project: `Acme ${i % 7}`, status: 'todo', phase: 'TODO', priority: 'none', source: 'local', category: '',
      note: `note ${i} ${'n'.repeat(2500)}`, description: `what ${i} ${'d'.repeat(800)}`, summary: 's'.repeat(300), session_ids: [`s-${i}`, `t-${i}`],
      tags: [`label:t${i % 13}`], ext: { tracker: { id: `ext-${i}`, url: `https://tracker.example/${i}` } },
    };
  }) as never);
}

/** One boot load after a restart: the decode's wall time, with nothing else on the loop. */
async function decodeAlone(): Promise<number> {
  restart();
  let startedAt = 0;
  let ms = 0;
  decode.onStart = () => { startedAt = performance.now(); };
  decode.onEnd = () => { ms = performance.now() - startedAt; };
  await tm.prewarmTaskStore();
  decode.onStart = () => {};
  decode.onEnd = () => {};
  return ms;
}

let rows = 0;
let aloneMs = 0;
beforeAll(async () => {
  restart();
  taskDb.getDb()!.prepare('DELETE FROM tasks').run();
  await addRows(0, FIRST_ROWS);
  rows = FIRST_ROWS;
  // The first decode of a process runs cold (its code not compiled yet): measured after it.
  await decodeAlone();
  const firstMs = await decodeAlone();
  const want = Math.min(MOST_ROWS, Math.ceil(rows * DECODE_TARGET_MS / Math.max(1, firstMs)));
  if (want > rows) { await addRows(rows, want - rows); rows = want; }
  aloneMs = await decodeAlone();
  console.log(`[boot decode] sized: ${FIRST_ROWS} rows decoded in ${firstMs.toFixed(1)} ms alone, so ${rows} rows: ${aloneMs.toFixed(1)} ms`);
  restart();
}, 180_000);

describe('the task store\'s boot load on a busy loop', () => {
  it('holds the loop at least SLICE_AT_LEAST_MS in each slice of its decode, so it waits for few turns', async () => {
    // Other work: 3 ms of the loop in every turn it gets; each time the loop was away from it while
    // the rows decoded is one slice of the decode.
    let stop = false;
    let decoding = false;
    let lastEnd = -1;
    let rowsSince = false;
    const slices: number[] = [];
    const busy = (): void => {
      if (stop) return;
      const t = performance.now();
      if (decoding && lastEnd >= 0 && rowsSince) slices.push(t - lastEnd);
      while (performance.now() - t < 3) { /* a start's synchronous step */ }
      lastEnd = decoding ? performance.now() : -1;
      rowsSince = false;
      setImmediate(busy);
    };
    let startedAt = 0;
    let endedAt = 0;
    decode.calls = 0;
    // Counted from the other work's first turn after the decode began, and only where the decode read
    // rows (it lets the loop's timers and I/O run before its first slice, two immediates); its last
    // (shorter) slice is never counted, since the decode ends before the other work's next turn.
    decode.onStart = () => { decoding = true; lastEnd = -1; startedAt = performance.now(); };
    decode.onEnd = () => { decoding = false; endedAt = performance.now(); };
    decode.onRow = () => { rowsSince = true; };
    setImmediate(busy);
    try {
      expect(await tm.prewarmTaskStore()).toBe(rows);
    } finally { stop = true; decode.onStart = () => {}; decode.onEnd = () => {}; decode.onRow = () => {}; }

    expect(decode.calls, 'the boot load decoded its rows once, in slices').toBe(1);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });
    const sorted = [...slices].sort((a, b) => a - b);
    const shortest = sorted[0] ?? 0;
    console.log(`[boot decode] ${rows} tasks: ${aloneMs.toFixed(1)} ms of decoding alone, ${(endedAt - startedAt).toFixed(1)} ms on the busy loop, ${slices.length} turns of other work between, slices ${shortest.toFixed(1)} to ${(sorted[sorted.length - 1] ?? 0).toFixed(1)} ms (median ${(sorted[sorted.length >> 1] ?? 0).toFixed(1)})`);
    expect(slices.length, 'the decode spans enough slices that their size tells').toBeGreaterThanOrEqual(4);
    expect(shortest, `the shortest of ${slices.length} slices of the decode`).toBeGreaterThanOrEqual(SLICE_AT_LEAST_MS);
  }, 120_000);
});
