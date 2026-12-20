/**
 * A line the line anchor keeps for a width the box left (useLineAnchor.ts `origin`) is let go of by
 * a row drawn in after it (news: the box shows what came since), never by older rows drawn in above
 * it (the review column's reach back, a window step, "Load earlier turns").
 *
 * 2026-12-20, Chromium, the heavy Home, a reader mid-history: full screen's enter, then its exit right
 * away, while the review column's reach back drew older rows in above. Those rows let go of the line
 * kept for the column's width; the exit's commit put the window's hold back, a place read in full
 * screen's width, and the line anchor, with no line kept, let that place stand: 1252 px off the line.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor';
import { useReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { lineAnchorDrift, readLineAnchor, type LineAnchor } from '../../web/src/components/sessions/line-anchor';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;
/** Twelve rows of six 100 px lines, 100 px drawn above each row's lines: 8400 px, the box 800 tall. */
const ROWS = 12;
/** The reader mid-chat, 50 px into a line: the line at the top is cut by the edge, the one under it read. */
const READER_AT = 4050;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('a line kept for the column\'s width, and rows drawn in while the box is away', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** The chat with both anchors wired as SessionChatHistory wires them. */
  async function open(): Promise<{ c: Chat; door: LineAnchorDoor; read: LineAnchor }> {
    const c = chat(Array.from({ length: ROWS }, (_r, i) => six(i)), READER_AT);
    for (let i = 0; i < ROWS; i++) c.above[i] = 100;
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: false };
    const selectionActive = () => false;
    let door: LineAnchorDoor | null = null;
    function Chat() {
      const line = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive });
      door = line;
      const reader = useReaderAnchor({ boxRef: containerRef, chat: 'c', reading: () => !atBottom.current, onPut: (by) => line.held(by), onClamped: (top) => line.clampedTo(top) }, true);
      useLayoutEffect(() => { reader.settle(); });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame(); // the anchors' first reads
    page.clock += 1000;
    return { c, door: door!, read: readLineAnchor(c.box)! };
  }
  function frames() { for (let f = 0; f <= CHASE_FRAMES; f++) page.frame(); }
  /** The box at `width`, `above` px over each row's lines (the rows' wrap at that width), told as a resize. */
  function resize(c: Chat, width: number, above: number) {
    c.state.width = width;
    for (let i = 0; i < c.above.length; i++) c.above[i] = above;
    page.resized(c.box);
    frames();
    page.clock += 1000;
  }
  /** Full screen: the box wider, its rows shorter; then the round's exit, the column's width again,
   *  in a commit that writes a place of its own first (the window's hold, read in the other width). */
  async function round(c: Chat, whileAway: () => void) {
    resize(c, 900, 30);
    whileAway();
    frames();
    page.clock += 1000;
    c.box.scrollTop += 250;
    resize(c, 500, 100);
  }

  it('older rows drawn in above while away: back at the column\'s width, the line the reader read', async () => {
    const { c, door, read } = await open();
    await round(c, () => {
      // The reach back: six older lines above every row, its hold keeping the place (told through the door).
      const row = c.prepend(six(99));
      c.box.scrollTop += 600;
      door.held(600);
      page.changed(c.box, [row]);
    });
    expect(lineAnchorDrift(c.box, read), 'the line read in the column, where it was').toBe(0);
  });

  it('control: a row drawn in after the line (news) lets go of it: the place written since stands', async () => {
    const { c, read } = await open();
    await round(c, () => {
      const row = document.createElement('div');
      row.setAttribute('data-message-id', 'news');
      c.box.appendChild(row);
      page.changed(c.box, [row]);
    });
    expect(lineAnchorDrift(c.box, read), 'the line let go of: the write before the resize stands').not.toBe(0);
  });
});
