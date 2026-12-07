import { describe, it, expect } from 'vitest';
import {
  dragFloorPct,
  evenWeights,
  HOME_COLUMN_MIN_PX,
  homeColumnFloorPx,
  homeRowFloorVars,
  normalizeWeights,
  resizeAtBoundary,
  loadColWeights,
  saveColWeights,
  minColPct,
  sessionAreaPctBesideChat,
  sessionAreaShownPct,
  sessionWidthForCount,
  todoPanelAloneWidth,
  todoPanelWidth,
  usersSessionWidth,
  type QuickQuestionSlot,
} from '../../web/src/pages/columnSizing';

/**
 * THE BUG these cover: session column widths were ONE scalar (`colSplitPct`) —
 * column 0 got `pct`%, and every OTHER column got `100 - pct`%. That is only
 * coherent for exactly two columns; with three the strip summed to 150% and
 * overflowed, so a "3 Panels" option built on the scalar could not lay out.
 *
 * The invariant that replaces it, asserted throughout: weights always sum to 100
 * for ANY column count, and a divider drag only ever trades between its two
 * neighbours.
 */

const sum = (w: number[]) => w.reduce((a, b) => a + b, 0);

function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    raw: map,
  };
}

describe('columnSizing: minColPct (drag floor)', () => {
  it('keeps the familiar 20% floor for the 2-column case', () => {
    expect(minColPct(2)).toBeCloseTo(20);
  });

  it('stays satisfiable at every custom count — a fixed 20% would not be', () => {
    // THE BUG: a fixed 20% floor is unsatisfiable from 5 columns up (5 × 20 = 100
    // leaves nothing to trade, 6 × 20 = 120 is unreachable), so every drag in a
    // 5- or 6-panel layout silently became a no-op.
    for (const n of [2, 3, 4, 5, 6, 8]) {
      expect(n * minColPct(n), `count ${n} must leave slack to trade`).toBeLessThan(100);
    }
  });

  it('never exceeds the even share (a column can always reach its floor)', () => {
    for (const n of [2, 3, 4, 5, 6]) {
      expect(minColPct(n)).toBeLessThanOrEqual(100 / n);
    }
  });
});

describe('columnSizing: evenWeights', () => {
  it('sums to exactly 100 for every supported count', () => {
    // Through the custom-count ceiling (6), plus one above it.
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      expect(sum(evenWeights(n))).toBe(100);
    }
  });

  it('gives the indivisible remainder to the first column', () => {
    // 100/3 = 33.33 — integers would sum to 99, so col 0 absorbs the extra 1.
    expect(evenWeights(3)).toEqual([34, 33, 33]);
  });

  it('returns an empty layout for a zero-column strip', () => {
    expect(evenWeights(0)).toEqual([]);
  });
});

describe('columnSizing: normalizeWeights', () => {
  it('rescales a valid layout to sum to 100', () => {
    const out = normalizeWeights([1, 1, 2], 3);
    expect(sum(out)).toBeCloseTo(100);
    expect(out[2]).toBeCloseTo(50);
  });

  it('resets when the stored length does not match the column count', () => {
    // THE 3-panel regression: a saved 2-column layout must not be stretched
    // across 3 columns (that is exactly how the old scalar overflowed).
    expect(normalizeWeights([60, 40], 3)).toEqual(evenWeights(3));
  });

  it('resets on non-numeric, negative, or non-array data', () => {
    expect(normalizeWeights(['60', '40'], 2)).toEqual(evenWeights(2));
    expect(normalizeWeights([60, -40], 2)).toEqual(evenWeights(2));
    expect(normalizeWeights([60, NaN], 2)).toEqual(evenWeights(2));
    expect(normalizeWeights(null, 2)).toEqual(evenWeights(2));
    expect(normalizeWeights({ 0: 50, 1: 50 }, 2)).toEqual(evenWeights(2));
  });

  it('resets a layout that violates the per-column floor', () => {
    expect(normalizeWeights([95, 5], 2)).toEqual(evenWeights(2));
  });

  it('keeps a layout whose columns are all at or above the floor', () => {
    const floor = minColPct(2);
    const out = normalizeWeights([floor, 100 - floor], 2);
    expect(out[0]).toBeCloseTo(floor);
  });
});

describe('columnSizing: resizeAtBoundary', () => {
  it('trades width between the two neighbours only, leaving others untouched', () => {
    // Boundary 0 = divider between col 0 and col 1. Col 2 must not move.
    const out = resizeAtBoundary([34, 33, 33], 0, 10);
    expect(out[0]).toBeCloseTo(44);
    expect(out[1]).toBeCloseTo(23);
    expect(out[2]).toBe(33);
    expect(sum(out)).toBeCloseTo(100);
  });

  it('resizes the second divider of a 3-column strip', () => {
    const out = resizeAtBoundary([34, 33, 33], 1, -8);
    expect(out[0]).toBe(34);
    expect(out[1]).toBeCloseTo(25);
    expect(out[2]).toBeCloseTo(41);
    expect(sum(out)).toBeCloseTo(100);
  });

  it('preserves the 100 total for any drag magnitude, including overshoot', () => {
    for (const delta of [-500, -37, -1, 0, 1, 37, 500]) {
      expect(sum(resizeAtBoundary([34, 33, 33], 0, delta))).toBeCloseTo(100);
    }
  });

  it('clamps at the floor instead of collapsing a column', () => {
    const shrinkLeft = resizeAtBoundary([34, 33, 33], 0, -999);
    expect(shrinkLeft[0]).toBeCloseTo(minColPct(3));
    const shrinkRight = resizeAtBoundary([34, 33, 33], 0, 999);
    expect(shrinkRight[1]).toBeCloseTo(minColPct(3));
  });

  it('is a no-op for a boundary outside the strip', () => {
    const w = [34, 33, 33];
    expect(resizeAtBoundary(w, 2, 10)).toBe(w);  // no column right of the last
    expect(resizeAtBoundary(w, -1, 10)).toBe(w);
    expect(resizeAtBoundary([100], 0, 10)).toEqual([100]); // single column
  });

  it('still trades width at custom counts of 5 and 6', () => {
    // Regression for the fixed-20% floor: at these counts every column starts
    // BELOW a 20% floor, so the old clamp rejected the whole drag as a no-op.
    for (const n of [5, 6]) {
      const base = evenWeights(n);
      const out = resizeAtBoundary(base, 1, 5);
      expect(out[1], `count ${n}: left neighbour grew`).toBeGreaterThan(base[1]);
      expect(out[2], `count ${n}: right neighbour shrank`).toBeLessThan(base[2]);
      expect(sum(out)).toBeCloseTo(100);
      // Untouched columns keep their exact share.
      expect(out[0]).toBe(base[0]);
      if (n > 3) expect(out[3]).toBe(base[3]);
    }
  });

  it('a drag stops where CSS would hold the column, so no column but the two neighbours moves', () => {
    // 5 columns in a 1600px strip: 320px each. The model's own floor (10%, 160px) is under
    // the 280px CSS floor, where the flexbox took the difference from every other column.
    const strip = 1600;
    const floor = dragFloorPct(5, strip);
    expect(floor).toBeCloseTo((HOME_COLUMN_MIN_PX / strip) * 100);
    const base = evenWeights(5);
    const out = resizeAtBoundary(base, 0, (90 / strip) * 100, floor);
    expect((out[1] / 100) * strip, 'the right neighbour stops at the CSS floor').toBeCloseTo(HOME_COLUMN_MIN_PX);
    expect((out[0] / 100) * strip).toBeCloseTo(320 + 40);
    expect(out.slice(2)).toEqual(base.slice(2));
    expect(sum(out)).toBeCloseTo(100);
  });

  it('the drag floor is the model floor in a wide strip and the even share in a strip too narrow for 280px each', () => {
    expect(dragFloorPct(3, 6000)).toBe(minColPct(3));
    expect(dragFloorPct(5, 1000)).toBeCloseTo(20);
    // Every column at the even share: nothing to trade.
    expect(resizeAtBoundary(evenWeights(5), 1, 5, dragFloorPct(5, 1000))).toEqual(evenWeights(5));
    expect(dragFloorPct(1, 800)).toBe(minColPct(1));
  });

  it('a neighbour already under the floor is not pushed further under it, and does not jump', () => {
    // Saved in a wider window: column 1 is under this strip's floor.
    const w = [40, 12, 48];
    const floor = 20;
    const pushed = resizeAtBoundary(w, 0, 5, floor);
    expect(pushed).toEqual(w);
    const freed = resizeAtBoundary(w, 1, 3, floor);
    expect(freed[1]).toBeCloseTo(15);
    expect(freed[2]).toBeCloseTo(45);
    expect(resizeAtBoundary(w, 1, -3, floor)).toEqual(w);
  });

  it('applies the delta to the grab-time weights, not as a running sum', () => {
    // The drag handler always passes the total delta from the grab point, so
    // replaying one drag as two calls from the SAME base must be idempotent.
    const base = [34, 33, 33];
    expect(resizeAtBoundary(base, 0, 5)).toEqual(resizeAtBoundary(base, 0, 5));
  });
});

describe('columnSizing: persistence', () => {
  it('stores each column count separately so counts do not clobber each other', () => {
    const s = fakeStorage();
    saveColWeights([60, 40], s);
    saveColWeights([50, 25, 25], s);
    // Opening a 3rd panel must not have destroyed the tuned 2-column layout.
    expect(loadColWeights(2, s)[0]).toBeCloseTo(60);
    expect(loadColWeights(3, s)[0]).toBeCloseTo(50);
  });

  it('round-trips a layout', () => {
    const s = fakeStorage();
    saveColWeights([50, 30, 20], s);
    const out = loadColWeights(3, s);
    expect(out[0]).toBeCloseTo(50);
    expect(out[1]).toBeCloseTo(30);
    expect(out[2]).toBeCloseTo(20);
  });

  it('migrates the legacy 2-column scalar', () => {
    // Users upgrading must keep the split they had, not get reset to 50/50.
    const s = fakeStorage({ 'open-walnut-col-split': '65' });
    const out = loadColWeights(2, s);
    expect(out[0]).toBeCloseTo(65);
    expect(out[1]).toBeCloseTo(35);
  });

  it('does not apply the legacy 2-column scalar to a 3-column strip', () => {
    const s = fakeStorage({ 'open-walnut-col-split': '65' });
    expect(loadColWeights(3, s)).toEqual(evenWeights(3));
  });

  it('falls back to an even split when nothing is stored', () => {
    expect(loadColWeights(3, fakeStorage())).toEqual(evenWeights(3));
  });

  it('survives corrupt stored JSON', () => {
    const s = fakeStorage({ 'open-walnut-col-weights': '{not json' });
    expect(loadColWeights(2, s)).toEqual(evenWeights(2));
  });

  it('survives a storage that throws (private mode / quota)', () => {
    const throwing = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(loadColWeights(3, throwing)).toEqual(evenWeights(3));
    expect(() => saveColWeights([50, 50], throwing)).not.toThrow();
  });

  it('keeps a separate tuned layout per custom count', () => {
    // Switching 2 → 5 → 3 → back must restore each layout verbatim, not a
    // stretched guess: the per-count keying is what makes Custom safe to explore.
    const s = fakeStorage();
    saveColWeights([70, 30], s);
    saveColWeights(evenWeights(5), s);
    saveColWeights([50, 30, 20], s);
    expect(loadColWeights(2, s)[0]).toBeCloseTo(70);
    expect(loadColWeights(5, s)).toHaveLength(5);
    expect(loadColWeights(3, s)[1]).toBeCloseTo(30);
    // A count never tuned falls back to even rather than borrowing another count's.
    expect(loadColWeights(6, s)).toEqual(evenWeights(6));
  });

  it('ignores an empty layout rather than writing a "0" entry', () => {
    const s = fakeStorage();
    saveColWeights([], s);
    expect(s.raw.size).toBe(0);
  });
});

// Home's row goes by what the user opened (standard.md "Panes": width goes by content).
describe("Home's row: the pane just opened gets its share", () => {
  it('the Quick question slot opened beside N columns gets at least one column\'s share', () => {
    expect(sessionAreaPctBesideChat(0)).toBe(0);
    // One old column used to keep 65% and leave the new slot a third of the row.
    expect(sessionAreaPctBesideChat(1)).toBe(50);
    for (const n of [1, 2, 3, 4, 6]) {
      const area = sessionAreaPctBesideChat(n);
      expect(100 - area).toBeCloseTo(area / n);
    }
  });

  it('the task panel width is a share of the window less the collapsed rail, never of Home itself', () => {
    // Expanding the sidebar narrows Home; a share of the viewport does not move with it.
    expect(todoPanelWidth(25)).toBe('max(224px, (100vw - var(--home-rail-width, 56px)) * 0.25)');
    expect(todoPanelWidth(33.37)).toBe('max(224px, (100vw - var(--home-rail-width, 56px)) * 0.3337)');
    expect(todoPanelWidth(25)).not.toMatch(/%/);
  });

  it('the task panel is never narrower than its toolbar needs', () => {
    expect(todoPanelWidth(10)).toMatch(/^max\(224px, /);
  });

  // 2026-11-22 audit: with nothing open beside it, the empty pane kept two thirds of the row while
  // long titles wrapped in the task panel.
  it('with nothing open beside it, the task panel takes the room up to a readable line, never below its usual width', () => {
    expect(todoPanelAloneWidth(null, 33.42)).toBe(
      `max(${todoPanelWidth(33.42)}, min(calc(100vw - var(--home-rail-width, 56px) - 400px), 880px))`,
    );
    // A width the user dragged in this layout is his, as a plain share.
    expect(todoPanelAloneWidth(45, 33.42)).toBe(todoPanelWidth(45));
  });
});

// The session area's width as shown: one derivation from the layout, never two effects writing in
// turn (2026-11-22 review: Quick question opened first, or already open at a load, missed the cap;
// a column added wiped a dragged width; an older version's own width counted as automatic or not).
describe("Home's row: the session area's width is derived from the layout", () => {
  // The panel as useResizablePanel reports it: nothing stored, an older version's own graduated
  // width, an older version's drag (no mark), and a drag of this version (marked).
  const none = { pct: 35, custom: false, dragged: false };
  const olderAuto = { pct: 65, custom: true, dragged: false };
  const olderDrag = { pct: 58.4, custom: true, dragged: false };
  const drag = { pct: 65, custom: true, dragged: true };
  // Every way to reach a layout ends in the same (panel, columns, Quick question open) state, so
  // the order of opening and a reload cannot change what shows.
  const shown = (panel: typeof none, count: number, slot: QuickQuestionSlot | boolean) =>
    sessionAreaShownPct(usersSessionWidth(panel), count, slot === true ? 'shown' : slot === false ? 'closed' : slot);

  it('a width the user dragged is his, in every layout; any other is the program\'s', () => {
    expect(usersSessionWidth(none)).toBeNull();
    expect(usersSessionWidth(olderAuto)).toBeNull();
    expect(usersSessionWidth({ ...olderAuto, pct: 70 })).toBeNull();
    // An older version's drag has no mark and stays his; a marked drag is his whatever its value.
    expect(usersSessionWidth(olderDrag)).toBe(58.4);
    expect(usersSessionWidth(drag)).toBe(65);
    for (const count of [1, 2, 3]) for (const chat of ['closed', 'empty', 'shown'] as const) {
      expect(shown(olderDrag, count, chat)).toBe(58.4);
      expect(shown(drag, count, chat)).toBe(65);
    }
  });

  it('the program\'s width goes by the columns open, opening or closing', () => {
    expect([1, 2, 3, 4, 6].map((n) => shown(none, n, false))).toEqual([65, 65, 70, 70, 70]);
    expect([1, 2, 3].map((n) => shown(olderAuto, n, false))).toEqual([65, 65, 70]);
    expect(sessionWidthForCount(0)).toBe(0);
  });

  it('beside the Quick question slot it is capped so the slot gets a column\'s share, whichever opened first', () => {
    // One column: 65% would leave the slot a third of the row beside it.
    expect(shown(none, 1, true)).toBe(50);
    expect(shown(olderAuto, 1, true)).toBe(50);
    // From two columns the graduated width already leaves the slot its share.
    expect(shown(none, 2, true)).toBe(65);
    expect(shown(none, 3, true)).toBe(70);
    for (const n of [1, 2, 3, 4]) expect(shown(none, n, true)).toBeLessThanOrEqual(sessionAreaPctBesideChat(n));
    // Closing the slot gives the graduated width back, with nothing to restore.
    expect(shown(none, 1, false)).toBe(65);
  });

  it('beside an empty Quick question slot the columns keep the graduated width', () => {
    // 2026-11-22 audit: a CEO chat with no history took half the row and cut the title of the
    // long session beside it. Nothing to read keeps the smaller share; a conversation gets its column's.
    expect([1, 2, 3].map((n) => shown(none, n, 'empty'))).toEqual([65, 65, 70]);
    expect(shown(none, 1, 'shown')).toBe(50);
    // The user's own width still wins over both.
    expect(shown(drag, 1, 'empty')).toBe(65);
    expect(shown(olderDrag, 1, 'empty')).toBe(58.4);
  });
});

describe('Home column floors', () => {
  // 2026-11-22: at 1280 with the task panel, the Scratchpad, an empty Quick question and one
  // session, Quick question got 145px; its header's tools clipped and its name broke in two.
  it('every open column, Quick question included, asks for its floor', () => {
    expect(HOME_COLUMN_MIN_PX).toBe(280);
    expect(homeColumnFloorPx(1, true)).toBe(560);
    expect(homeColumnFloorPx(1, false)).toBe(280);
    expect(homeColumnFloorPx(0, true)).toBe(280);
    expect(homeColumnFloorPx(3, true)).toBe(1120);
    expect(homeColumnFloorPx(-1, false)).toBe(0);
  });

  it('the row carries the numbers its CSS reads, and a phone none', () => {
    const vars = homeRowFloorVars({ columns: 1, chatShown: true, sideBars: 1, todoWidth: 'calc(100vw * 0.3)', phone: false })!;
    expect(vars).toEqual({
      '--home-column-min': '280px', '--home-chat-min': '280px', '--home-columns': '1',
      '--home-row-floor': '560px', '--home-side-bars': '1', '--home-todo-w': 'calc(100vw * 0.3)',
    });
    // Quick question closed: it asks for nothing; no task panel: it takes no room.
    const closed = homeRowFloorVars({ columns: 2, chatShown: false, sideBars: 0, todoWidth: null, phone: false })!;
    expect(closed['--home-chat-min']).toBe('0px');
    expect(closed['--home-row-floor']).toBe('560px');
    expect(closed['--home-todo-w']).toBe('0px');
    // No column (Quick question alone): the per-column share never divides by zero.
    expect(homeRowFloorVars({ columns: 0, chatShown: true, sideBars: 0, todoWidth: null, phone: false })!['--home-columns']).toBe('1');
    expect(homeRowFloorVars({ columns: 1, chatShown: true, sideBars: 2, todoWidth: null, phone: true })).toBeUndefined();
  });
});
