/**
 * A change of a chat box's size while WebKit's layer release has rows of it out of the layout
 * (web/src/components/sessions/release-offscreen-layers.ts): the line anchor (useLineAnchor) owns
 * every change of the box's size, and keeps the line read.
 *
 * 2026-12-13, CI WebKit (tests/e2e/browser/session-reader-line-anchor.spec.ts): the window made
 * narrower while a batch was out. The rows out kept their old height while the line anchor put the
 * line back, and the pass, cancelled 0.5 s later by its own width watch, put back the top of the
 * row it read BEFORE the change: the row had rewrapped above the line, and the line read went
 * 264 px down in both panes (side by side: 524 and 1071 px). So:
 *   - the line anchor brings the rows back before it measures anything, with no scroll of the
 *     pass's own;
 *   - a pass never puts back a place it read in another size of the box.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor } from '../../web/src/components/sessions/useLineAnchor';
import { releaseRows, type FrameClock } from '../../web/src/components/sessions/release-offscreen-layers';
import { chat, installPage, page, RELEASE, six } from './reader-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** Frames of the release pass, run only when the test says so. */
function frameClock() {
  let queue: Array<() => void> = [];
  const clock: FrameClock = { request: (cb) => { queue.push(cb); return queue.length; }, cancel: () => {} };
  return { clock, frame: () => { const now = queue; queue = []; now.forEach((cb) => cb()); } };
}

/** Ten rows of 600 px, the reader at 4000 (row 6 on top); rows 0 and 1 are far above the view. */
const tenRows = () => chat(Array.from({ length: 10 }, (_r, i) => six(i)), 4000);

beforeAll(installPage);
beforeEach(() => page.reset());

describe('a release pass across a change of the box\'s size', () => {
  it('puts back no place it read in the old size: the row on top rewrapped, and its old top is not the line read', () => {
    const c = tenRows();
    const f = frameClock();
    releaseRows(c.box, [c.rows[0]!, c.rows[1]!], () => false, undefined, f.clock, 2);
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(true);
    // The box gets narrower while the rows are out: each row wraps to more lines.
    c.state.width = 400;
    for (let i = 0; i < c.rows.length; i++) c.above[i] = 120;
    const writes = c.state.writes;
    f.frame(); f.frame(); // the batch comes back
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(false);
    expect(c.state.writes - writes, 'the pass wrote a place read in the old size').toBe(0);
  });

  it('still puts back its place when the box kept its size and a row came back another height', () => {
    const c = tenRows();
    const f = frameClock();
    releaseRows(c.box, [c.rows[0]!, c.rows[1]!], () => false, undefined, f.clock, 2);
    c.above[0] = 120;
    f.frame(); f.frame();
    expect(c.state.scrollTop).toBe(4120);
  });
});

describe('the line anchor at a change of the box\'s size', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });
  async function mount(box: HTMLElement) {
    const containerRef = { current: box as HTMLDivElement };
    const isAtBottom = { current: false };
    function Probe() {
      useLineAnchor({ containerRef, isAtBottom, shown: null, selectionActive: () => false });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
  }

  it('brings the rows a layer release has out back before it measures, and the pass writes no place of its own', async () => {
    const c = tenRows();
    await mount(c.box);
    const f = frameClock();
    const left: number[][] = [];
    releaseRows(c.box, [c.rows[0]!, c.rows[1]!, c.rows[2]!], () => false, undefined, f.clock, 2, (rest) => left.push(rest.map((r) => c.rows.indexOf(r))));
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(true);
    // A box of the same size told again (a row inside resized): the pass goes on.
    page.resized(c.box);
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(true);
    // The window gets narrower.
    c.state.width = 400;
    const writes = c.state.writes;
    page.resized(c.box);
    expect(c.rows[0]!.hasAttribute(RELEASE), 'a row out keeps its old height while the line is measured').toBe(false);
    expect(c.rows[1]!.hasAttribute(RELEASE)).toBe(false);
    expect(left, 'the pass ended, the row it never took left for the next').toEqual([[2]]);
    f.frame(); f.frame(); f.frame();
    expect(c.rows[2]!.hasAttribute(RELEASE)).toBe(false);
    expect(c.state.writes - writes, 'no scroll of the pass after the change').toBe(0);
  });
});
