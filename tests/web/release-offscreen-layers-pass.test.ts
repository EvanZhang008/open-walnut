/**
 * A release pass of a WebKit session history (release-offscreen-layers.ts), as a reader would see
 * it: which rows go out, for how long, that the reader's place holds, and when a pass runs.
 *
 * Graphics-leak round 6 (2026-12-01, the Mac app's engine, two columns of 20 long replies): every
 * change of a column's width left one surface per code block off the view in the app process
 * (six task panel toggles: 762 surfaces, 1.15 GB), and a column opened on a long session kept the
 * surfaces of every row it drew above the view (4.1 GB of GPU surfaces for two columns). A pass
 * after the width settles, and after rows are drawn, takes them down (81 surfaces; 1.0 GB). The
 * hook tests are the guard: a width change releases every row off the view, above and below, and
 * so does the first draw.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import {
  DRAWN_ANIMATION, endLayerRelease, layerReleaseState, releaseRows, rowsOffView, useReleaseOffscreenLayers, type FrameClock,
} from '../../web/src/components/sessions/release-offscreen-layers';
import { insideLayerRelease, isLayerReleaseStyleWrite } from '../../web/src/utils/layer-release-mark';
import { resetWheelScrollsForTest, watchWheelScrolls } from '../../web/src/utils/wheel-scrolled';
import { pressed, pressServing, resetPressServedForTests } from '../../web/src/utils/press-served';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));
import { isBoxPaintMutation } from '../../web/src/utils/page-find';

const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const RELEASE = 'data-layer-release';
const row = (top: number, height: number) => ({ top, bottom: top + height, height });

describe('the history drawn again', () => {
  it('starts an empty animation each time a history enters the drawing, named as the hook listens for', () => {
    const css = readFileSync(new URL('../../web/src/styles/globals.css', import.meta.url), 'utf8');
    expect(css).toContain(`@keyframes ${DRAWN_ANIMATION} {`);
    expect(css).toMatch(new RegExp(`\\.session-history \\{ animation: ${DRAWN_ANIMATION} 1ms; \\}`));
  });
});

describe('rowsOffView', () => {
  const view = { top: 100, bottom: 900 };
  it('takes rows wholly above or below the view by more than the margin, never one on screen', () => {
    const rows = [row(-1500, 1300), row(-250, 300), row(200, 400), row(950, 100), row(1200, 800)];
    // -250..50 ends 50 above the view (inside the 200 px margin); 950 starts 50 below it.
    expect(rowsOffView(rows, view)).toEqual([0, 4]);
  });
  it('never takes a row with no box of its own', () => {
    expect(rowsOffView([{ top: 0, bottom: 0, height: 0 }, row(5000, 0), row(-3000, 500)], view)).toEqual([2]);
  });
});

/** A history box 800 px tall at `pageTop` on the page (0, the top, unless a test moves it), scrolled to `scrollTop`, with rows of the given heights stacked in it. */
function history(heights: number[], scrollTop: number) {
  const box = document.createElement('div');
  const state = { scrollTop, scrolls: 0, pageTop: 0 };
  const rows = heights.map((h, i) => {
    const r = document.createElement('div');
    r.setAttribute('data-message-id', `m${i}`);
    r.textContent = `row ${i}`;
    box.appendChild(r);
    return r;
  });
  const offsets = heights.map((_, i) => heights.slice(0, i).reduce((a, b) => a + b, 0));
  rows.forEach((r, i) => {
    r.getBoundingClientRect = () => ({ top: state.pageTop + offsets[i]! - state.scrollTop, bottom: state.pageTop + offsets[i]! + heights[i]! - state.scrollTop, height: heights[i]!, left: 0, right: 500, width: 500, x: 0, y: 0, toJSON() {} }) as DOMRect;
  });
  box.getBoundingClientRect = () => ({ top: state.pageTop, bottom: state.pageTop + 800, height: 800, left: 0, right: 500, width: 500, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const total = heights.reduce((a, b) => a + b, 0);
  Object.defineProperty(box, 'scrollHeight', { get: () => total });
  Object.defineProperty(box, 'clientHeight', { get: () => 800 });
  Object.defineProperty(box, 'scrollTop', { get: () => state.scrollTop, set: (v: number) => { state.scrollTop = v; state.scrolls++; } });
  document.body.appendChild(box);
  return { box, rows, state };
}

/** Frames run only when the test says so. */
function frameClock() {
  let queue: Array<() => void> = [];
  const clock: FrameClock = { request: (cb) => { queue.push(cb); return queue.length; }, cancel: () => {} };
  const frame = () => { const now = queue; queue = []; now.forEach((cb) => cb()); };
  return { clock, frame, pending: () => queue.length };
}
const marked = (rows: HTMLElement[]) => rows.flatMap((r, i) => (r.hasAttribute(RELEASE) ? [i] : []));

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: SAFARI_MAC, maxTouchPoints: 0 } });
  Object.assign(document, { getSelection: () => null });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
beforeEach(() => { document.body.innerHTML = ''; });

describe('releaseRows', () => {
  it('takes rows off the view out in batches, one frame each, keeping their height', () => {
    // Twenty 600 px rows; the view shows 6000..6800 (rows 10 and 11); row 9 ends at its top edge
    // and row 11 runs past its bottom, both inside the 200 px margin; row 12 starts 400 px below.
    const { box, rows } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    const off = rowsOffView(rows.map((r) => r.getBoundingClientRect()), box.getBoundingClientRect());
    expect(off).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 19]);
    releaseRows(box, off.map((i) => rows[i]!), () => false, undefined, f.clock, 8);
    const firstBatch = marked(rows);
    expect(firstBatch).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(rows[0]!.style.getPropertyValue('--layer-release-h')).toBe('600px');
    f.frame(); // the frame drawn without them
    expect(marked(rows)).toEqual(firstBatch);
    f.frame(); // put back
    expect(marked(rows)).toEqual([]);
    expect(rows[0]!.style.getPropertyValue('--layer-release-h') || '').toBe('');
    const seen = new Set<number>();
    while (f.pending() > 0) { f.frame(); marked(rows).forEach((i) => seen.add(i)); }
    expect([...seen].sort((a, b) => a - b)).toEqual([8, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(marked(rows)).toEqual([]);
  });

  it('leaves a row alone that holds a box the reader scrolled by wheel (WebKit would keep that box\'s node for good)', () => {
    // A tool's output box in row 1 the reader scrolled with the wheel; row 2's box only the page scrolled.
    const { box, rows } = history(Array(20).fill(600), 6000);
    const handlers = new Map<string, (e: Event) => void>();
    resetWheelScrollsForTest();
    watchWheelScrolls({ addEventListener: (t: string, fn: (e: Event) => void) => handlers.set(t, fn), removeEventListener: () => {} } as unknown as Window);
    const inner = (row: HTMLElement) => { const b = document.createElement('pre'); b.appendChild(document.createElement('span')); row.appendChild(b); return b; };
    const scrolledByHand = inner(rows[1]!);
    const scrolledByPage = inner(rows[2]!);
    handlers.get('wheel')!({ target: scrolledByHand.firstChild } as unknown as Event);
    handlers.get('scroll')!({ target: scrolledByHand } as unknown as Event);
    handlers.get('scroll')!({ target: scrolledByPage } as unknown as Event);
    const f = frameClock();
    const taken: number[][] = [];
    releaseRows(box, rows.slice(0, 4), () => false, (out) => taken.push(out.map((r) => rows.indexOf(r))), f.clock, 8);
    expect(marked(rows)).toEqual([0, 2, 3]);
    expect(taken).toEqual([[0, 2, 3]]);
    resetWheelScrollsForTest();
  });

  it('puts a batch back at once, leaves the scroll alone and stops when anyone scrolls', () => {
    const { box, rows, state } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    const taken: number[][] = [];
    const left: number[][] = [];
    releaseRows(box, [rows[0]!, rows[1]!, rows[18]!, rows[19]!], () => true, (out) => taken.push(out.map((r) => rows.indexOf(r))), f.clock, 2,
      (rest) => left.push(rest.map((r) => rows.indexOf(r))));
    expect(marked(rows)).toEqual([0, 1]);
    // The reader scrolls 300 px up while the rows are out; a row comes back taller.
    state.scrollTop = 5700;
    box.dispatchEvent(new window.Event('scroll'));
    expect(marked(rows)).toEqual([]);
    expect(state.scrollTop).toBe(5700);
    expect(state.scrolls).toBe(0); // the pass wrote no scroll of its own
    f.frame(); f.frame(); f.frame();
    expect(marked(rows)).toEqual([]);
    // Rows 18 and 19 never went out: the pass says so, and the caller can take them next time.
    expect(taken).toEqual([[0, 1]]);
    expect(left).toEqual([[18, 19]]);
  });

  it('puts a batch back at once for whoever is about to measure the rows, writes no scroll and ends the pass', () => {
    // 2026-12-12: hidden lines drawn into rows that were out took their room a frame later, after
    // the reader's place had been put back without them (late-draw-hold.ts asks for the rows first).
    const { box, rows, state } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    const left: number[][] = [];
    releaseRows(box, [rows[0]!, rows[1]!, rows[18]!, rows[19]!], () => false, undefined, f.clock, 2, (rest) => left.push(rest.map((r) => rows.indexOf(r))));
    expect(marked(rows)).toEqual([0, 1]);
    endLayerRelease(box);
    expect(marked(rows)).toEqual([]);
    expect(rows[0]!.getAttribute('style') ?? '').not.toContain('--layer-release-h');
    expect(state.scrolls).toBe(0);
    expect(left).toEqual([[18, 19]]);
    // Nothing is out any more: asked again, or of a box no pass holds, it does nothing.
    endLayerRelease(box);
    endLayerRelease(document.createElement('div'));
    f.frame(); f.frame(); f.frame();
    expect(marked(rows)).toEqual([]);
    expect(left).toEqual([[18, 19]]);
  });

  it('page find sees the rows out for the frame as shown and does not recount for their height writes', () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    const text = document.createElement('span');
    rows[0]!.appendChild(text);
    releaseRows(box, [rows[0]!], () => false, undefined, f.clock);
    expect(rows[0]!.hasAttribute(RELEASE)).toBe(true);
    expect(insideLayerRelease(text)).toBe(true);
    const styleWrite = (target: Node) => ({ type: 'attributes', attributeName: 'style', target, addedNodes: [], removedNodes: [] }) as unknown as MutationRecord;
    expect(isLayerReleaseStyleWrite(styleWrite(rows[0]!))).toBe(true);
    expect(isBoxPaintMutation(styleWrite(rows[0]!))).toBe(true);
    // Another row's style, or the released row's text, still recounts.
    expect(isBoxPaintMutation(styleWrite(rows[5]!))).toBe(false);
    expect(isBoxPaintMutation({ type: 'childList', target: rows[0]!, addedNodes: [text], removedNodes: [] } as unknown as MutationRecord)).toBe(false);
    f.frame(); f.frame();
    expect(rows[0]!.hasAttribute(RELEASE)).toBe(false);
    expect(insideLayerRelease(text)).toBe(false);
    expect(isLayerReleaseStyleWrite(styleWrite(rows[0]!))).toBe(true); // the put-back write is its own too
  });

  it('holds the reader at the live end, or on the row on screen, when a row comes back another height', () => {
    const live = history(Array(10).fill(600), 5200);
    const f = frameClock();
    releaseRows(live.box, [live.rows[0]!], () => true, undefined, f.clock);
    live.state.scrollTop = 5100; // a row put back shifted the content
    f.frame(); f.frame();
    expect(live.state.scrollTop).toBe(5200);

    const mid = history(Array(10).fill(600), 3000);
    const g = frameClock();
    releaseRows(mid.box, [mid.rows[0]!], () => false, undefined, g.clock);
    const anchor = mid.rows[5]!;
    const was = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => ({ ...was(), top: was().top + 12 }) as DOMRect;
    g.frame(); g.frame();
    expect(mid.state.scrollTop).toBe(3012);
  });

  it('says what its hold scrolled the box by: no move of the reader for whoever tells one by the box\'s place', () => {
    const mid = history(Array(10).fill(600), 3000);
    const f = frameClock();
    const wrote: number[] = [];
    releaseRows(mid.box, [mid.rows[0]!], () => false, undefined, f.clock, undefined, undefined, (by) => wrote.push(by));
    const anchor = mid.rows[5]!;
    const was = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => ({ ...was(), top: was().top - 24 }) as DOMRect;
    f.frame(); f.frame();
    expect(mid.state.scrollTop).toBe(2976);
    expect(wrote).toEqual([-24]);
    // A row that came back where it was: nothing written, nothing said.
    const same = history(Array(10).fill(600), 3000);
    const g = frameClock();
    releaseRows(same.box, [same.rows[0]!], () => false, undefined, g.clock, undefined, undefined, (by) => wrote.push(by));
    g.frame(); g.frame();
    expect(same.state.scrolls).toBe(0);
    expect(wrote).toEqual([-24]);
  });

  it('holds the reader on their row in the box when the box itself moves on the page while the rows are out', () => {
    // Home moved far up off the window (utils/home-away.ts) when the pass took the rows, shown again
    // before they came back: 2026-12-12 in WebKit, a place held in the window scrolled the box by the
    // whole distance, to its end (row 361 at -1201 came back as row 377 at -1259).
    const away = history(Array(10).fill(600), 3000);
    away.state.pageTop = -100_000;
    const f = frameClock();
    releaseRows(away.box, [away.rows[0]!], () => false, undefined, f.clock);
    expect(marked(away.rows)).toEqual([0]);
    away.state.pageTop = 0;
    f.frame(); f.frame();
    expect(marked(away.rows)).toEqual([]);
    expect(away.state.scrollTop).toBe(3000);
    expect(away.state.scrolls).toBe(0);

    // The other way (Home leaving while the rows are out), and a bar opening above the column that
    // pushes it down while a row comes back 12 px taller: only the row's move in the box is put back.
    const leaving = history(Array(10).fill(600), 3000);
    const g = frameClock();
    releaseRows(leaving.box, [leaving.rows[0]!], () => false, undefined, g.clock);
    leaving.state.pageTop = -100_000;
    g.frame(); g.frame();
    expect(marked(leaving.rows)).toEqual([]);
    expect(leaving.state.scrollTop).toBe(3000);
    expect(leaving.state.scrolls).toBe(0);

    const pushed = history(Array(10).fill(600), 3000);
    const h = frameClock();
    releaseRows(pushed.box, [pushed.rows[0]!], () => false, undefined, h.clock);
    pushed.state.pageTop = 48;
    const anchor = pushed.rows[5]!;
    const was = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => ({ ...was(), top: was().top + 12 }) as DOMRect;
    h.frame(); h.frame();
    expect(pushed.state.scrollTop).toBe(3012);
  });

  it('holds a row, never a part of the box drawn above the rows (a sticky map at the box\'s top)', () => {
    // The thread map and the contents sit first in the box, stuck at its top: held by one, the pass
    // put back nothing, whatever the rows did. This one has a box of its own (40 px), so only its
    // being no row of the timeline leaves it out.
    const { box, rows, state } = history(Array(10).fill(600), 3000);
    const stuck = document.createElement('div');
    stuck.getBoundingClientRect = () => ({ top: state.pageTop + 12, bottom: state.pageTop + 52, height: 40, left: 0, right: 500, width: 500, x: 0, y: 0, toJSON() {} }) as DOMRect;
    box.insertBefore(stuck, box.firstChild);
    const f = frameClock();
    releaseRows(box, [rows[0]!], () => false, undefined, f.clock);
    const anchor = rows[5]!;
    const was = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => ({ ...was(), top: was().top + 12 }) as DOMRect;
    f.frame(); f.frame();
    expect(state.scrollTop).toBe(3012);
  });

  it('never holds a row with no box (drawn display: contents, its rect all zeros wherever the box is)', () => {
    // Taken while Home is away, such a row would seem to sit 100,000 px below the box's top, and to
    // have moved that far once Home shows.
    const { box, rows, state } = history(Array(10).fill(600), 3000);
    const boxless = document.createElement('div');
    boxless.setAttribute('data-message-id', 'live');
    boxless.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
    box.insertBefore(boxless, box.firstChild);
    state.pageTop = -100_000;
    const f = frameClock();
    releaseRows(box, [rows[0]!], () => false, undefined, f.clock);
    state.pageTop = 0;
    f.frame(); f.frame();
    expect(state.scrollTop).toBe(3000);
    expect(state.scrolls).toBe(0);
  });

  it('a cancel while a press is served puts the batch back without reading the place (holding it reads every box)', () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    const pass = releaseRows(box, [rows[0]!, rows[1]!], () => false, undefined, f.clock, 8);
    expect(marked(rows)).toEqual([0, 1]);
    let reads = 0;
    for (const el of [box, ...rows]) { const rect = el.getBoundingClientRect; el.getBoundingClientRect = () => { reads++; return rect(); }; }
    try {
      pressed();
      pass.cancel();
      expect(marked(rows), 'put back').toEqual([]);
      expect(reads, 'no box read while the press is served').toBe(0);
    } finally { resetPressServedForTests(); }
  });

  it('writes no place into a box whose rows left with their history (a kept box the next session took)', () => {
    // Experiment stable_chat_scrollers: the scroll box outlives a switch; the old session's pass
    // puts its rows back after they left, and the box's scroll is the new session's.
    const { box, rows, state } = history(Array(10).fill(600), 5200);
    box.setAttribute('data-kept', 'history');
    const f = frameClock();
    releaseRows(box, [rows[0]!], () => true, undefined, f.clock);
    for (const r of rows) r.remove();
    state.scrollTop = 0;
    state.scrolls = 0;
    f.frame(); f.frame();
    expect(state.scrollTop).toBe(0);
    expect(state.scrolls).toBe(0);
  });
});

describe('useReleaseOffscreenLayers', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  let widthWatchers: Array<(entries: Array<{ contentRect: { width: number } }>) => void>;
  let frames: Array<() => void>;
  let rowWatchers: Array<(records: Array<{ target: Node; addedNodes: Node[] }>) => void>;
  beforeEach(() => {
    rowWatchers = [];
    vi.useFakeTimers();
    widthWatchers = [];
    frames = [];
    Object.assign(globalThis, {
      ResizeObserver: class { constructor(cb: (e: Array<{ contentRect: { width: number } }>) => void) { widthWatchers.push(cb); } observe() {} disconnect() {} },
      MutationObserver: class { constructor(cb: (r: Array<{ target: Node; addedNodes: Node[] }>) => void) { rowWatchers.push(cb); } observe() {} disconnect() {} },
      requestAnimationFrame: (cb: () => void) => frames.push(cb),
      cancelAnimationFrame: () => {},
    });
  });
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    resetPressServedForTests();
    vi.useRealTimers();
  });
  const runFrames = (n: number, rows: HTMLElement[], seen: Set<number>) => {
    for (let k = 0; k < n; k++) { const now = frames; frames = []; now.forEach((cb) => cb()); marked(rows).forEach((i) => seen.add(i)); }
  };

  it('releases every row off the view, above and below, once the width stops changing', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: false };
    function Probe() { useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    const watch = widthWatchers.at(-1)!;
    watch([{ contentRect: { width: 500 } }]); // the first size: no change
    // The pass after the rows were drawn runs first, and ends.
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    runFrames(40, rows, new Set());
    expect(marked(rows)).toEqual([]);
    watch([{ contentRect: { width: 440 } }]); // the task panel opened beside it
    watch([{ contentRect: { width: 420 } }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(399); });
    expect(marked(rows)).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const seen = new Set<number>(marked(rows));
    runFrames(40, rows, seen);
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(marked(rows)).toEqual([]);
  });

  // The browser specs wait on this, not on a silence window (review of 9bceb9f2 round 2: a 1 s window
  // read the place before the 'drawn' pass the exit owes, 1.5 s after it was asked).
  it('says, for the browser specs, whether a pass runs, is planned or is owed, until all are done', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: false };
    function Probe() { useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    const watch = widthWatchers.at(-1)!;
    watch([{ contentRect: { width: 500 } }]);
    // The box's first show plans a 'drawn' pass.
    expect(layerReleaseState(box)).toEqual({ running: false, due: true, owed: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(layerReleaseState(box)?.running).toBe(true);
    runFrames(40, rows, new Set());
    expect(layerReleaseState(box)).toEqual({ running: false, due: false, owed: false });
    // A width change: planned for 400 ms, then a pass runs, then nothing.
    watch([{ contentRect: { width: 440 } }]);
    expect(layerReleaseState(box)).toEqual({ running: false, due: true, owed: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(layerReleaseState(box)).toEqual({ running: true, due: false, owed: false });
    runFrames(40, rows, new Set());
    expect(layerReleaseState(box)).toEqual({ running: false, due: false, owed: false });
    // A pass asked while a press is being served waits for it: planned.
    watch([{ contentRect: { width: 420 } }]);
    pressed();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(layerReleaseState(box)).toEqual({ running: false, due: true, owed: false });
    await act(async () => { runFrames(1, rows, new Set()); await vi.advanceTimersByTimeAsync(1); });
    expect(layerReleaseState(box)?.running).toBe(true);
  });

  // A batch kept out past a press stayed out as the page pressed for showed: Home shown again from
  // Org, its chat's rows still out (2026-12-14, WebKit, home-hidden-keeps-place.spec.ts).
  it('a batch out comes back in its own frame while a press is served, reading nothing; the reader\'s place is held by the next step, in its turn', async () => {
    const { box, rows, state } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    releaseRows(box, [rows[0]!, rows[1]!], () => false, undefined, f.clock, 8);
    expect(marked(rows)).toEqual([0, 1]);
    // A row above the reader's comes back 24 px taller (a table gaining its scrollbar).
    const anchor = rows[10]!;
    const at = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => { const r = at(); return marked(rows).length ? r : ({ ...r, top: r.top + 24, bottom: r.bottom + 24 }) as DOMRect; };
    let readsInPress = 0;
    for (const el of [box, ...rows]) { const rect = el.getBoundingClientRect; el.getBoundingClientRect = () => { if (pressServing()) readsInPress++; return rect(); }; }
    pressed();
    f.frame(); // the frame drawn without them
    f.frame(); // its own frame
    expect(marked(rows), 'back in its own frame').toEqual([]);
    expect(readsInPress, 'no box read while the press is served').toBe(0);
    expect(state.scrolls, 'the place waits for the press').toBe(0);
    f.frame(); // the next step, due while the press is served: it waits for its turn
    expect(state.scrolls).toBe(0);
    // The frame drawn after the press, and the task after its paint: served, the place held.
    await act(async () => { runFrames(1, rows, new Set()); await vi.advanceTimersByTimeAsync(1); });
    expect(pressServing()).toBe(false);
    expect(state.scrollTop, 'the reader\'s row where it was').toBe(6024);
    expect(readsInPress).toBe(0);
  });

  it('a place owed to the next step is dropped once anyone scrolls the box first', async () => {
    const { box, rows, state } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    releaseRows(box, [rows[0]!], () => false, undefined, f.clock, 8);
    const anchor = rows[10]!;
    const at = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => { const r = at(); return marked(rows).length ? r : ({ ...r, top: r.top + 24, bottom: r.bottom + 24 }) as DOMRect; };
    pressed();
    f.frame(); f.frame();
    expect(marked(rows)).toEqual([]);
    // The reader scrolls before the press was served: his scroll stands.
    state.scrollTop = 5000;
    box.dispatchEvent(new window.Event('scroll'));
    f.frame();
    await act(async () => { runFrames(1, rows, new Set()); await vi.advanceTimersByTimeAsync(1); });
    expect(pressServing()).toBe(false);
    expect(state.scrollTop).toBe(5000);
  });

  it('after a place owed is held, the next batch goes out a frame later: the scroll event of that hold ends nothing', async () => {
    const { box, rows, state } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    const pass = releaseRows(box, rows.slice(0, 4), () => false, undefined, f.clock, 2);
    expect(marked(rows)).toEqual([0, 1]);
    const anchor = rows[10]!;
    const at = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => { const r = at(); return marked(rows).length || state.scrollTop > 6000 ? r : ({ ...r, top: r.top + 24, bottom: r.bottom + 24 }) as DOMRect; };
    pressed();
    f.frame(); f.frame(); // back, its place owed
    f.frame(); // the next step waits for the press
    await act(async () => { runFrames(1, rows, new Set()); await vi.advanceTimersByTimeAsync(1); });
    expect(state.scrollTop, 'the place held').toBe(6024);
    expect(marked(rows), 'no batch out in the same turn').toEqual([]);
    // The scroll event of that write, at the next frame, before its callbacks.
    box.dispatchEvent(new window.Event('scroll'));
    f.frame();
    expect(marked(rows), 'the next batch').toEqual([2, 3]);
    expect(pass.running).toBe(true);
  });

  it('a place owed outlives endLayerRelease: its callers measure from after the rows came back', async () => {
    const { box, rows, state } = history(Array(20).fill(600), 6000);
    const f = frameClock();
    releaseRows(box, [rows[0]!], () => false, undefined, f.clock, 8);
    const anchor = rows[10]!;
    const at = anchor.getBoundingClientRect;
    anchor.getBoundingClientRect = () => { const r = at(); return marked(rows).length || state.scrollTop > 6000 ? r : ({ ...r, top: r.top + 24, bottom: r.bottom + 24 }) as DOMRect; };
    pressed();
    f.frame(); f.frame();
    expect(marked(rows)).toEqual([]);
    // A late draw's hold (late-draw-hold.ts) ends the pass's hold on the box before it measures; its
    // place is read after the rows came back, so it writes nothing for the 24 px.
    endLayerRelease(box);
    f.frame();
    await act(async () => { runFrames(1, rows, new Set()); await vi.advanceTimersByTimeAsync(1); });
    expect(pressServing()).toBe(false);
    expect(state.scrollTop, 'the owed place still held').toBe(6024);
  });

  it('a pass due while a press is served plans once the page drew what the press did', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    let readsInPress = 0;
    const rect = box.getBoundingClientRect;
    box.getBoundingClientRect = () => { if (pressServing()) readsInPress++; return rect(); };
    const atBottom = { current: false };
    function Probe() { useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1499); });
    pressed();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(readsInPress, 'its plan waits: no row read').toBe(0);
    expect(marked(rows)).toEqual([]);
    // The frame drawn after the press, and the task after its paint: served.
    await act(async () => { runFrames(1, rows, new Set()); await vi.advanceTimersByTimeAsync(1); });
    expect(pressServing()).toBe(false);
    const seen = new Set<number>(marked(rows));
    runFrames(40, rows, seen);
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(readsInPress).toBe(0);
  });

  it('a pass that waited for a press plans nothing once a reply started meanwhile (the settled pass after it does)', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    let reads = 0;
    const rect = box.getBoundingClientRect;
    box.getBoundingClientRect = () => { reads++; return rect(); };
    const atBottom = { current: false };
    function Probe({ streaming }: { streaming: boolean }) { useReleaseOffscreenLayers({ current: box }, streaming, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe, { streaming: false })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1499); });
    pressed();
    // Its pass comes due while the press is served: it waits.
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await act(async () => { root!.render(createElement(Probe, { streaming: true })); });
    await act(async () => { runFrames(1, rows, new Set()); await vi.advanceTimersByTimeAsync(1); });
    expect(pressServing()).toBe(false);
    runFrames(40, rows, new Set());
    expect(reads, 'no plan read the rows').toBe(0);
    expect(marked(rows)).toEqual([]);
  });

  it('releases the rows off the view once they are drawn, each once', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: false };
    function Probe() { useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1499); });
    expect(marked(rows)).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const seen = new Set<number>(marked(rows));
    runFrames(40, rows, seen);
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 19]);
    // A reader who stays put: no row is taken twice.
    await act(async () => { root!.render(createElement(Probe)); await vi.advanceTimersByTimeAsync(3000); });
    const again = new Set<number>(marked(rows));
    runFrames(40, rows, again);
    expect([...again]).toEqual([]);
  });

  it('releases only the rows whose content was drawn again since the last pass', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: false };
    function Probe() { useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    runFrames(40, rows, new Set());
    // The history read again on open re-renders the content of rows 2 and 15, and of row 10 on screen.
    const inner = (i: number) => { const el = document.createElement('span'); rows[i]!.appendChild(el); return el; };
    rowWatchers.at(-1)!([{ target: inner(2), addedNodes: [] }, { target: rows[15]!, addedNodes: [] }, { target: inner(10), addedNodes: [] }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    const seen = new Set<number>(marked(rows));
    runFrames(40, rows, seen);
    expect([...seen].sort((a, b) => a - b)).toEqual([2, 15]);
  });

  it('releases the rows off the view again when the same box is drawn again (its column moved)', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: true };
    function Probe() { useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    runFrames(40, rows, new Set());
    // The history's empty animation starts again (globals.css): WebKit painted every row anew.
    const shown = new window.Event('animationstart');
    Object.defineProperty(shown, 'animationName', { value: DRAWN_ANIMATION });
    box.dispatchEvent(shown);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    const seen = new Set<number>(marked(rows));
    runFrames(40, rows, seen);
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it('follows a box drawn anew while the hook stays (a session opened in the column)', async () => {
    const first = history(Array(20).fill(600), 6000);
    const ref: { current: HTMLElement | null } = { current: first.box };
    const atBottom = { current: false };
    function Probe() { useReleaseOffscreenLayers(ref, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    runFrames(40, first.rows, new Set());
    // The column now shows another session in a new box; nothing streams, nothing else changes.
    const next = history(Array(20).fill(600), 6000);
    ref.current = next.box;
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    const seen = new Set<number>(marked(next.rows));
    runFrames(40, next.rows, seen);
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it('a width pass a scroll cut short takes the rows it left once the scroll is quiet', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: false };
    function Probe() { useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    const watch = widthWatchers.at(-1)!;
    watch([{ contentRect: { width: 500 } }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    runFrames(40, rows, new Set());
    watch([{ contentRect: { width: 420 } }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    // The first batch (16 of the 17 rows off the view) is out when the reader scrolls.
    expect(marked(rows)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18]);
    box.dispatchEvent(new window.Event('scroll'));
    expect(marked(rows)).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    box.dispatchEvent(new window.Event('scroll')); // still scrolling: the owed pass waits
    await act(async () => { await vi.advanceTimersByTimeAsync(1499); });
    expect(marked(rows)).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const seen = new Set<number>(marked(rows));
    runFrames(40, rows, seen);
    expect([...seen]).toEqual([19]);
    // Nothing more is owed: no pass after it.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    const after = new Set<number>(marked(rows));
    runFrames(40, rows, after);
    expect([...after]).toEqual([]);
  });

  it('a reply starting puts a pass in flight back at once', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: false };
    let streaming = false;
    function Probe() { useReleaseOffscreenLayers({ current: box }, streaming, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(marked(rows).length).toBeGreaterThan(0);
    streaming = true;
    await act(async () => { root!.render(createElement(Probe)); });
    expect(marked(rows)).toEqual([]);
  });

  it('does nothing outside a Mac desktop WebKit, not even a render of its own', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const ua = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', maxTouchPoints: 0 } });
    try {
      let renders = 0;
      const atBottom = { current: false };
      function Probe() { renders += 1; useReleaseOffscreenLayers({ current: box }, false, atBottom); return null; }
      root = createRoot(document.createElement('div'));
      await act(async () => { root!.render(createElement(Probe)); });
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      runFrames(40, rows, new Set());
      expect(renders).toBe(1);
      expect(marked(rows)).toEqual([]);
      expect(widthWatchers).toHaveLength(0);
    } finally {
      Object.defineProperty(globalThis, 'navigator', ua);
    }
  });

  it('waits for a reply to settle before a width pass', async () => {
    const { box, rows } = history(Array(20).fill(600), 6000);
    const atBottom = { current: false };
    let streaming = true;
    function Probe() { useReleaseOffscreenLayers({ current: box }, streaming, atBottom); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    widthWatchers.at(-1)!([{ contentRect: { width: 500 } }]);
    widthWatchers.at(-1)!([{ contentRect: { width: 420 } }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(marked(rows)).toEqual([]);
    streaming = false;
    await act(async () => { root!.render(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    const seen = new Set<number>(marked(rows));
    runFrames(40, rows, seen);
    expect(seen.has(0) && seen.has(19)).toBe(true);
  });
});

describe('a release pass and the line anchor (useLineAnchor.ts)', () => {
  const read = (file: string) => readFileSync(new URL(`../../web/src/components/sessions/${file}`, import.meta.url), 'utf8');

  it('what a hold scrolled the box by reaches the line anchor, which takes it for no move of the reader', () => {
    // 2026-12-13, WebKit, the user's chat copy: a hold's 24 px in the narrow column of the Files
    // window read as the reader scrolling there, the line kept for the width the box left was let
    // go, and the chat came back 653 px off. Each of the three links is needed.
    expect(read('release-offscreen-layers.ts')).toContain('wrote(box.scrollTop - before);');
    expect(read('SessionChatHistory.tsx')).toContain('useReleaseOffscreenLayers(containerRef, isStreaming, isAtBottom, lineAnchor.held);');
    expect(read('useLineAnchor.ts')).toContain('door.current = (by) => { if (origin) origin.at += by; topAtRead += by; clampTop += by; if (chasing) chaseHeld(by); };');
  });
});
