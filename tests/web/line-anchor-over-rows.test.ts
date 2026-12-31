/**
 * What stands over a chat's rows ("Load earlier turns", the first prompt's card) can be the first line
 * the box shows, and so the line anchor's. Older rows open under it and over the rows being read: the
 * reader anchor puts the reader's row back, and the line over the rows does not go with it.
 *
 * It takes a chat scrolled up almost to its top whose box gets wider (a panel beside it closes): the line
 * anchor watches the button's line for the next frames, and the window opens older rows meanwhile. The
 * reader anchor's write must stand: the line anchor may not write the button's old place back over it, or
 * the reader's row stands down by all the rows that opened.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor } from '../../web/src/components/sessions/useLineAnchor';
import { useReaderAnchor, type ReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { readLineAnchor } from '../../web/src/components/sessions/line-anchor';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;
const ROWS = 8;
/** The line over the rows is cut by the edge and still the first one on screen. */
const READER_AT = 35;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('the first line the box shows stands over the chat\'s rows', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** The chat with both anchors wired as SessionChatHistory wires them, a button's line over its rows. */
  async function open(): Promise<{ c: Chat; reader: ReaderAnchor; his: () => number; button: () => number }> {
    const c = chat([['Load earlier turns'], ...Array.from({ length: ROWS }, (_r, i) => six(i))], READER_AT);
    c.rows[0]!.removeAttribute('data-message-id');
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: false };
    const selectionActive = () => false;
    let reader: ReaderAnchor | null = null;
    function Chat() {
      const line = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive });
      reader = useReaderAnchor({ boxRef: containerRef, chat: 'c', reading: () => !atBottom.current, onPut: (by) => line.held(by), onClamped: (top) => line.clampedTo(top) }, true);
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame(); // the anchors' first reads
    page.clock += 1000;
    expect(readLineAnchor(c.box)!.node.textContent).toBe('Load earlier turns');
    const hisLine = c.lines[1]![3]!, buttonLine = c.lines[0]![0]!;
    return { c, reader: reader!, his: () => hisLine.getBoundingClientRect().top, button: () => buttonLine.getBoundingClientRect().top };
  }
  const frames = (n = CHASE_FRAMES + 1) => { for (let f = 0; f < n; f++) page.frame(); };
  const widthIs = (c: Chat, width: number) => { c.state.width = width; page.resized(c.box); };
  /** A step of the chat's window: older rows drawn under the button, and the reader's place put back in that commit. */
  const step = (c: Chat, reader: ReaderAnchor) => {
    const swap = <T,>(all: T[]) => { [all[0], all[1]] = [all[1]!, all[0]!]; };
    for (let i = 0; i < 3; i++) {
      const row = c.prepend(six(100 + i));
      c.box.insertBefore(c.rows[1]!, row);
      swap(c.rows); swap(c.lines); swap(c.above);
    }
    expect(reader.put(true)).toBe(true);
  };

  it('older rows opened under it while it is being put back: the reader\'s line stays, in the next frame and after', async () => {
    const { c, reader, his } = await open();
    const was = his();
    widthIs(c, 900);
    step(c, reader);
    expect(his()).toBe(was);
    page.frame();
    expect(his(), 'the frame after the step').toBe(was);
    frames();
    expect(his()).toBe(was);
  });

  it('kept for a width the box left, it is let go of too: the reader\'s line stays as the box is that wide again', async () => {
    const { c, reader, his } = await open();
    const was = his();
    widthIs(c, 900);
    frames();
    page.clock += 1000;
    step(c, reader);
    frames();
    page.clock += 1000;
    widthIs(c, 500);
    frames();
    expect(his()).toBe(was);
  });

  it('the line read since is put back by the next change of width', async () => {
    const { c, reader, his } = await open();
    const was = his();
    widthIs(c, 900);
    step(c, reader);
    // The rows over the reader's line are shorter in the next width, with no frame between.
    for (const i of [1, 2, 3]) c.above[i] = 60;
    widthIs(c, 700);
    frames();
    expect(his()).toBe(was);
  });

  it('with no row opened under it, it is the line put back', async () => {
    const { c, button } = await open();
    const was = button();
    widthIs(c, 900);
    c.state.scrollTop = 0; // an engine's own revert of the write
    c.cover(20);
    widthIs(c, 500);
    frames();
    expect(button()).toBe(was);
  });
});
