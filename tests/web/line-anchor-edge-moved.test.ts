/**
 * A notice that comes in over a chat, or goes, moves the box's top edge and nothing else: the line the
 * reader reads stays where it stands on the screen (useLineAnchor.ts).
 *
 * 2026-12-24: "This session's folder is gone" came in over a chat and every line in it went down with the
 * box's top, 170 px at 1440 and 260 px at 390, under the card just pressed. The line was put back at its
 * distance from the edge, which had moved.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor } from '../../web/src/components/sessions/useLineAnchor';
import { useReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { ROWS_HELD_EVENT } from '../../web/src/components/sessions/line-anchor';
import { chat, page, rect, six } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

const FRAMES = 6;
const NOTICE = 170;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('the box\'s top edge moves, its width as it was', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** A chat read at `at`, whose box starts `edge` px down the screen. */
  async function open(at: number) {
    const c = chat(Array.from({ length: 12 }, (_r, i) => six(i)), at);
    const full = c.state.view;
    let edge = 0;
    for (const el of c.lines.flat()) {
      const inBox = el.getBoundingClientRect.bind(el);
      el.getBoundingClientRect = () => { const r = inBox(); return rect(r.top + edge, r.height); };
    }
    c.box.getBoundingClientRect = () => rect(edge, c.state.view);
    const containerRef = { current: c.box as HTMLDivElement };
    const isAtBottom = { current: false };
    const selectionActive = () => false;
    function Chat() { useLineAnchor({ containerRef, isAtBottom, shown: null, selectionActive }); return null; }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame();
    const line = c.lines.flat().find((el) => el.getBoundingClientRect().top >= 0)!;
    return {
      c, seen: () => line.getBoundingClientRect().top,
      /** What stands over the box is `px` tall from now on. */
      over: (px: number) => { edge = px; c.state.view = full - px; page.resized(c.box); },
      settle: () => { for (let f = 0; f < FRAMES; f++) page.frame(); page.clock += 1000; },
    };
  }

  it('keeps the line where it stands as a notice comes and as it goes', async () => {
    const { seen, over, settle } = await open(2050);
    const was = seen();
    over(NOTICE);
    expect(seen(), 'before the frame is drawn').toBe(was);
    settle();
    expect(seen()).toBe(was);
    over(0);
    settle();
    expect(seen()).toBe(was);
  });

  it('keeps it through a second notice that comes while the first is still being made up for', async () => {
    const { seen, over, settle } = await open(2050);
    const was = seen();
    over(NOTICE);
    page.frame();
    over(NOTICE + 48);
    settle();
    expect(seen()).toBe(was);
  });

  it('keeps it when a part over the chat scrolled the box to keep its rows, in the same frame', async () => {
    const { c, seen, over, settle } = await open(2050);
    const was = seen();
    // The floating top leaves its room (44 px less above the rows), and stands in the flow from now on.
    c.state.scrollTop -= 44;
    for (const el of c.lines.flat()) {
      const now = el.getBoundingClientRect.bind(el);
      el.getBoundingClientRect = () => { const r = now(); return rect(r.top - 44, r.height); };
    }
    c.box.dispatchEvent(Object.defineProperty(new window.Event(ROWS_HELD_EVENT), 'detail', { value: -44 }));
    over(NOTICE);
    settle();
    expect(seen()).toBe(was);
  });

  it('keeps nothing of a line the chat could not bring back at its start: the next change of height moves nothing', async () => {
    const { c, seen, over, settle } = await open(50);
    over(NOTICE);
    settle();
    c.scrollBy(-c.state.scrollTop + 40);
    page.frame();
    over(0);
    settle();
    expect(c.state.scrollTop, 'as far as it goes').toBe(0);
    const { height } = c.box.getBoundingClientRect();
    c.scrollBy(700);
    const was = seen();
    c.state.view = height - 30;
    page.resized(c.box);
    settle();
    expect(seen()).toBe(was);
  });

  // 2026-12-24: the panel's header took one more row some frames after the chat came back from full screen,
  // and the line he had stood 19 px higher in the box after each round.
  it.each([
    ['where he left it', 0, 1], ['where he left it', 0, 4], ['at a place he scrolled to meanwhile', -300, 1], ['at a place he scrolled to meanwhile', -300, 4],
  ])('keeps it %s (%i px) through a round to another width whose header wraps again %i frames later', async (_what, by, frames) => {
    const { c, seen, over, settle } = await open(2050);
    over(NOTICE);
    settle();
    const { width } = c.state;
    let inBox = seen() - NOTICE;
    for (let round = 0; round < 2; round++) {
      c.state.width = width + 400;
      over(NOTICE - 43);
      settle();
      // A push at the other width: the line kept there stands elsewhere in the box than the one kept for the first.
      over(NOTICE - 30);
      settle();
      if (by) {
        c.box.dispatchEvent(new window.Event('wheel'));
        c.scrollBy(by);
        page.frame();
        inBox = seen() - (NOTICE - 30);
      }
      c.state.width = width;
      over(NOTICE - 19);
      for (let f = 0; f < frames; f++) page.frame();
      over(NOTICE);
      settle();
      expect(seen() - NOTICE, `round ${round + 1}`).toBe(inBox);
    }
    // Settled: what comes over the chat now is a push again, and moves no line.
    const was = seen();
    over(NOTICE + 48);
    settle();
    expect(seen()).toBe(was);
  });

  it('makes way at the very start of the chat: its first rows are never covered', async () => {
    const { c, seen, over, settle } = await open(0);
    over(NOTICE);
    settle();
    expect(c.state.scrollTop).toBe(0);
    expect(seen()).toBe(NOTICE);
  });
});

describe('a part over the chat scrolled it to keep its rows where they stand', () => {
  it('is no scroll of the reader for the reader anchor: what grows later puts nothing back twice', async () => {
    const c = chat(Array.from({ length: 12 }, (_r, i) => six(i)), 2050);
    const boxRef = { current: c.box };
    const put: number[] = [];
    function Chat() { useReaderAnchor({ boxRef, chat: 'c', reading: () => true, onPut: (by) => put.push(by) }, true); return null; }
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(createElement(Chat)); });
    const was = c.lines[4]![0]!.getBoundingClientRect().top;
    // The floating top takes its 44 px of room over the first row, and the chat is scrolled by as much.
    c.cover(44);
    c.box.scrollTop += 44;
    c.box.dispatchEvent(Object.defineProperty(new window.Event(ROWS_HELD_EVENT), 'detail', { value: 44 }));
    c.box.dispatchEvent(new window.Event('scroll'));
    page.clock += 1000;
    page.resized(c.rows[1]!);
    expect(put).toEqual([]);
    expect(c.lines[4]![0]!.getBoundingClientRect().top).toBe(was);
    await act(async () => { root.unmount(); });
  });
});
