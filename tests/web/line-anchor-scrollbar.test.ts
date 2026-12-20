/**
 * The chat box's scroll bar coming or going changes its clientWidth and leaves its border box as it
 * was: the line anchor (web/src/components/sessions/useLineAnchor.ts) compares clientWidth and
 * clientHeight with the size it last saw, so it watches the content box as well as the border box
 * (a padding change is the other way round: tests/web/anchors-padding-size.test.ts).
 *
 * Review of 2026-12-20 (66f69e3af9 watched the border box alone): the app draws a 6 px scroll bar and
 * the chat box has no scrollbar-gutter. A chat that grew past one screen got its scroll bar with no
 * delivery; from then on every read of the anchor stopped at "a change of size not seen yet", the
 * reader scrolled up, and the next full screen took their place for another writer's and put
 * nothing back.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor } from '../../web/src/components/sessions/useLineAnchor';
import { useReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { lineAnchorDrift, readLineAnchor } from '../../web/src/components/sessions/line-anchor';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;
/** The app's scroll bar (web/src/styles/globals.css ::-webkit-scrollbar). */
const SCROLLBAR = 6;
const ROWS = 12;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('the chat box\'s scroll bar comes', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  async function open(): Promise<Chat> {
    const c = chat(Array.from({ length: ROWS }, (_r, i) => six(i)), 4000);
    for (let i = 0; i < ROWS; i++) c.above[i] = 100;
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: false };
    function Chat() {
      const line = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive: () => false });
      const reader = useReaderAnchor({ boxRef: containerRef, chat: 'c', reading: () => !atBottom.current, onPut: (by) => line.held(by), onClamped: (top) => line.clampedTo(top) }, true);
      useLayoutEffect(() => { reader.settle(); });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame(); // the anchors' first reads
    page.clock += 1000;
    return c;
  }
  function frames() { for (let f = 0; f <= CHASE_FRAMES; f++) page.frame(); }

  it('then the reader scrolls and enters full screen: the line they read, where it was', async () => {
    const c = await open();
    c.state.width -= SCROLLBAR;
    page.contentChanged(c.box);
    frames();
    page.clock += 1000;
    c.scrollBy(-1250);
    page.frame(); // the read after the scroll
    page.clock += 1000;
    const read = readLineAnchor(c.box)!;
    // Full screen: wider, its rows shorter.
    c.state.width = 900;
    for (let i = 0; i < ROWS; i++) c.above[i] = 30;
    page.resized(c.box);
    frames();
    expect(lineAnchorDrift(c.box, read), 'the line the reader read, where they read it').toBe(0);
  });

  it('control: with no scroll bar change, the same scroll and full screen keep the line', async () => {
    const c = await open();
    c.scrollBy(-1250);
    page.frame();
    page.clock += 1000;
    const read = readLineAnchor(c.box)!;
    c.state.width = 900;
    for (let i = 0; i < ROWS; i++) c.above[i] = 30;
    page.resized(c.box);
    frames();
    expect(lineAnchorDrift(c.box, read)).toBe(0);
  });
});
