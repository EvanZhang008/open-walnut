/**
 * The row of the reader's line while a change of the chat box's size waits for the line anchor
 * (useLineAnchor.ts `keptRow`): the size changed in a commit, and the anchor's ResizeObserver comes
 * after that frame's layout. A pass that keeps the reader's row on screen reads it in that layout
 * (useWindowEnd.ts `focus`), where the row at the box's top is the one the browser left there in the
 * new size; it asks `keptRow` first (tests/web/window-end-kept-row.test.ts).
 *
 * 2026-12-20, Chromium, the heavy Home, a reader mid-history: the exit of full screen and an older
 * page's pass in one frame. The pass read the row the narrow column showed at full screen's
 * scrollTop, kept 150 rows below that one and dropped the reader's: 37892 px off.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor';
import { readLineAnchor } from '../../web/src/components/sessions/line-anchor';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;
/** Twelve rows of six 100 px lines, 100 px drawn above each row's lines; the box 800 tall. */
const ROWS = 12;
/** The reader in row 5 (rows 700 px tall), 50 px into a line. */
const READER_AT = 4050;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('the row of the line a change of size waits to put back', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  async function open(atBottom = false): Promise<{ c: Chat; door: LineAnchorDoor; row: string }> {
    const c = chat(Array.from({ length: ROWS }, (_r, i) => six(i)), READER_AT);
    for (let i = 0; i < ROWS; i++) c.above[i] = 100;
    const containerRef = { current: c.box as HTMLDivElement };
    const following = { current: atBottom };
    let door: LineAnchorDoor | null = null;
    function Chat() {
      door = useLineAnchor({ containerRef, isAtBottom: following, shown: null, selectionActive: () => false });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame(); // the anchor's first read
    page.clock += 1000;
    return { c, door: door!, row: readLineAnchor(c.box)!.row! };
  }
  function frames() { for (let f = 0; f <= CHASE_FRAMES; f++) page.frame(); }
  /** The box at `width`, its rows `above` px over their lines: laid out, its observer not run yet. */
  function laidOut(c: Chat, width: number, above: number) {
    c.state.width = width;
    for (let i = 0; i < ROWS; i++) c.above[i] = above;
  }

  it('the box laid out in a new size, its observer to come: the row of the line read', async () => {
    const { c, door, row } = await open();
    expect(row).toBe('m5');
    expect(door.keptRow(), 'the box has the size last seen').toBeNull();
    laidOut(c, 900, 30);
    expect(door.keptRow()).toBe('m5');
    page.resized(c.box);
    frames();
    expect(door.keptRow(), 'handled: the box has the size last seen').toBeNull();
  });

  it('back at the width the box left: the row of the line kept for it, not the row at the top now', async () => {
    const { c, door } = await open();
    laidOut(c, 900, 30);
    page.resized(c.box);
    frames();
    page.clock += 1000;
    // Away, a hold moves the box a whole row on (told through the door: no move of the reader), and the
    // anchor is read again there: the line kept for the column's width is still the one read in it.
    c.box.scrollTop += 630;
    door.held(630);
    c.box.dispatchEvent(new window.Event('scroll'));
    page.frame();
    page.clock += 1000;
    expect(readLineAnchor(c.box)?.row, 'the line read in full screen now').toBe('m6');
    // Full screen's scrollTop in the column's layout: another row is at the top.
    laidOut(c, 500, 600);
    expect(readLineAnchor(c.box)?.row, 'the row the browser left at the top').not.toBe('m5');
    expect(door.keptRow()).toBe('m5');
  });

  it('away from the width the box left: the row of the line read there', async () => {
    const { c, door } = await open();
    laidOut(c, 900, 30);
    page.resized(c.box);
    frames();
    page.clock += 1000;
    c.box.scrollTop += 630;
    door.held(630);
    c.box.dispatchEvent(new window.Event('scroll'));
    page.frame();
    page.clock += 1000;
    // Another width again (not the column's): the line read in full screen goes back.
    laidOut(c, 700, 60);
    expect(door.keptRow()).toBe('m6');
  });

  it('a box that follows the end keeps no row', async () => {
    const { c, door } = await open(true);
    laidOut(c, 900, 30);
    expect(door.keptRow()).toBeNull();
  });
});
