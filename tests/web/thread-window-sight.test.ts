/**
 * The view a Threads window watch starts from (tests/e2e/browser/thread-window-sight.ts sightScroll): the
 * key he presses whole in the list's view and a card beside his card in sight. The numbers are the
 * window px read at the start of the every-press news case (thread-list-every-press-stays.spec.ts), on
 * CI 2026-12-20 and locally the same: at 390 px the key scrolled into view alone left no card but his in
 * sight (`tracked` 0, red), so the case measured nothing he looks at. Geometry only, no timing.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { NEIGHBOUR_SEEN_PX, seenOf, sightScroll, type Span } from '../e2e/browser/thread-window-sight';

const move = (r: Span, d: number): Span => ({ top: r.top - d, bottom: r.bottom - d });

describe('sightScroll: the key and a card beside his card in the list view', () => {
  it('390 px (CI 2026-12-20): the card taller than the view, Send flush with its bottom edge, scrolls the card below into sight', () => {
    const view = { top: 184, bottom: 523 };
    const key = { top: 479, bottom: 523 }; // Send
    const below = { top: 539, bottom: 583 };
    const above = { top: 127, bottom: 171 };
    // What the key scrolled into view alone left: no card but his in sight.
    expect(seenOf(below, view) + seenOf(above, view)).toBe(0);
    const d = sightScroll(view, key, below, above)!;
    expect(d).toBe(40);
    expect(seenOf(move(below, d), view)).toBe(NEIGHBOUR_SEEN_PX);
    const k = move(key, d);
    expect(k.top >= view.top && k.bottom <= view.bottom).toBe(true);
  });

  it('800 and 1440 px: a card beside it in sight already, so nothing scrolls', () => {
    expect(sightScroll({ top: 176, bottom: 538 }, { top: 508, bottom: 536 }, { top: 554, bottom: 586 }, { top: 233, bottom: 265 })).toBe(0);
    expect(sightScroll({ top: 142, bottom: 900 }, { top: 505, bottom: 533 }, { top: 551, bottom: 583 }, { top: 230, bottom: 262 })).toBe(0);
  });

  it('the card below too far for the key to stay whole: the card above comes in instead', () => {
    const view = { top: 0, bottom: 300 };
    const key = { top: 0, bottom: 40 };
    const d = sightScroll(view, key, { top: 400, bottom: 440 }, { top: -60, bottom: -20 })!;
    expect(d).toBe(-44);
    expect(seenOf(move({ top: -60, bottom: -20 }, d), view)).toBe(NEIGHBOUR_SEEN_PX);
  });

  it('a neighbour shorter than the seen share is seen whole', () => {
    expect(sightScroll({ top: 0, bottom: 300 }, { top: 250, bottom: 290 }, { top: 310, bottom: 320 }, null)).toBe(20);
  });

  it('no scroll shows the key and a neighbour together: null, so the case says it cannot be walked', () => {
    expect(sightScroll({ top: 0, bottom: 100 }, { top: 10, bottom: 90 }, { top: 200, bottom: 240 }, { top: -200, bottom: -150 })).toBeNull();
    expect(sightScroll({ top: 0, bottom: 100 }, { top: 10, bottom: 90 }, null, null)).toBeNull();
  });

  it('every window watch of the every-press spec starts from toSight', () => {
    const src = fs.readFileSync('tests/e2e/browser/thread-list-every-press-stays.spec.ts', 'utf8');
    const calls = [...src.matchAll(/await watchWindow\(/g)].map((m) => m.index!);
    expect(calls.length).toBeGreaterThan(0);
    for (const at of calls) expect(src.slice(Math.max(0, at - 400), at), `the watch at offset ${at}`).toMatch(/await toSight\(/);
  });
});
