/**
 * The made-up day (passage-day-sim.ts) at a sixth of its size: each of the two rules of 2026-12-24
 * takes its part of what the vector backfill embeds, and together they let its passes end. The full
 * table is the file's own run.
 */
import { describe, expect, it } from 'vitest';
import { SETTLE_MS } from '../../src/core/search/settle.js';
import { makeUpDay, runDay, type SimOptions } from './passage-day-sim.js';

const SHARE = 1 / 6;

describe('one made-up day of the vector backfill', () => {
  const day = makeUpDay({ turnScale: 0.2, share: SHARE });
  // The model always there and as fast as six of these days need, so what is embedded is what is asked for.
  const run = (o: Pick<SimOptions, 'split' | 'settleMs'>) => runDay(day, { ...o, away: 0, passagesPerHour: 700 * SHARE });
  const before = run({ split: 'from-start', settleMs: 0 });

  it('boundaries read from the text near them embed less', () => {
    expect(run({ split: 'anchors', settleMs: 0 }).embedded).toBeLessThan(0.9 * before.embedded);
  });

  it('docs that wait until they rest embed less again', () => {
    const now = run({ split: 'anchors', settleMs: SETTLE_MS });
    expect(now.embedded).toBeLessThan(0.7 * before.embedded);
    expect(now.drains).toBeGreaterThan(1.3 * before.drains);
  });

  it('on an index with a backlog and the older vectors, a doc at rest waits less, and the backlog gets its share', () => {
    // A backlog no day of this one ends.
    const index = { split: 'anchors', settleMs: SETTLE_MS, backlog: 20_000 * SHARE, upgraded: true } as const;
    const pass = { ...index, away: 0, passagesPerHour: 700 * SHARE };
    const alone = runDay(day, pass);
    const now = runDay(day, { ...pass, rested: true });
    expect(alone.waitP50).toBeGreaterThan(4);
    expect(now.waitP50).toBeLessThan(0.8 * alone.waitP50);
    expect(now.leftOld).toBeLessThan(0.5 * 20_000 * SHARE);
  });

  it('the day has the shape it was made for', () => {
    const { session, task } = before.upserts;
    expect(session.passages / session.n).toBeGreaterThan(20);
    expect(task.passages / task.n).toBeGreaterThan(8);
    expect(day.shape.anchors.lengths.reduce((a, b) => a + b, 0) / day.shape.anchors.lengths.length)
      .toBeGreaterThan(0.9 * (day.shape['from-start'].lengths.reduce((a, b) => a + b, 0) / day.shape['from-start'].lengths.length));
  });
});
