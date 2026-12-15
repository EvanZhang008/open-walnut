/**
 * A restart's first vector pass waits out the boot burst (src/core/search/wiring.ts,
 * RESTART_VECTOR_PASS_DELAY_MS).
 *
 * 2026-12-10: the Mac server restarted 25 times in a day. Each start ran its first vector pass
 * 15 s in, during the server's own rise to 2.2-2.8 GB, and started the passage worker (1.7 GB)
 * beside the query worker (1.2 GB) to embed 11 documents. The pass of a restart now waits five
 * minutes; an index the first pass just built has no vectors, so its pass still starts at once.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  FIRST_PASS_DELAY_MS, RESTART_VECTOR_PASS_DELAY_MS, firstVectorPassDelayMs,
} from '../../src/core/search/wiring.js';

describe('the first vector pass of a start', () => {
  it('a restart (nothing built) waits past the boot burst, at least the load pause', () => {
    expect(RESTART_VECTOR_PASS_DELAY_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(firstVectorPassDelayMs(false, 25)).toBe(RESTART_VECTOR_PASS_DELAY_MS);
    // A busier pause than the restart wait is kept.
    expect(firstVectorPassDelayMs(false, RESTART_VECTOR_PASS_DELAY_MS + 1)).toBe(RESTART_VECTOR_PASS_DELAY_MS + 1);
    // The wait is well inside a deploy's 20-minute restart gap: each start still runs a pass.
    expect(FIRST_PASS_DELAY_MS + RESTART_VECTOR_PASS_DELAY_MS).toBeLessThan(20 * 60_000);
  });

  it('an index this start built starts its pass at the load pause', () => {
    expect(firstVectorPassDelayMs(true, 25)).toBe(25);
    expect(firstVectorPassDelayMs(true, 10_000)).toBe(10_000);
  });
});

describe('ratchet: the wiring schedules its first vector pass through firstVectorPassDelayMs', () => {
  it('no first pass schedules the vector backfill at the bare load pause', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/search/wiring.ts'), 'utf8');
    // The first pass's body: firstPass() in startSearchV2Wiring, which its timer or a test runs.
    const from = src.indexOf('const firstPass = (): Promise<void> => {');
    const to = src.indexOf('return firstPassRun;', from);
    expect(from, 'the first pass of startSearchV2Wiring').toBeGreaterThan(-1);
    expect(to, 'the end of the first pass').toBeGreaterThan(from);
    const firstPass = src.slice(from, to);
    expect(firstPass).toMatch(/scheduleVectorBackfill\(firstVectorPassDelayMs\(builtNow, vecBatchPauseMs\(\)\)\)/);
    expect(firstPass).not.toMatch(/scheduleVectorBackfill\(vecBatchPauseMs\(\)\)/);
  });
});
