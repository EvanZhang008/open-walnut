/**
 * The line anchor's `settled` door (web/src/components/sessions/useLineAnchor.ts): a hold that reads
 * the reader's place runs once the line anchor is done with a change of the box's size.
 *
 * 2026-12-19, the heavy Home, both engines: going full screen widens the chat box and opens the
 * review column in the same commit. The column's reach back (SessionChatHistory.tsx) read the box in
 * that commit's effect, before the frame's ResizeObserver let the line anchor put the reader's line
 * back: the box stood where the browser left it in the new width, 253 px off its end. A reader
 * following the end was taken for one who had left it, that place was held while rows came in
 * above, and after a round of full screen the chat stood 944 px from its end, from the end and
 * from 2400 px above it alike.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor';
import { lineAnchorDrift, readLineAnchor, type LineAnchor } from '../../web/src/components/sessions/line-anchor';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** The column's rows: 100 px drawn above each row's lines; full screen's wider rows: 50. */
const COLUMN = { width: 500, above: 100 };
const FULL = { width: 900, above: 50 };
/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;

beforeAll(installLineAnchorPage);
beforeEach(() => page.reset());

describe('the line anchor\'s settled door', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** Twelve rows of six lines in the column; `top` null: at the end, following it. */
  async function open(top: number | null): Promise<{ c: Chat; door: LineAnchorDoor; atBottom: { current: boolean } }> {
    const c = chat(Array.from({ length: 12 }, (_r, i) => six(i)), 0);
    for (let i = 0; i < c.rows.length; i++) c.above[i] = COLUMN.above;
    c.state.width = COLUMN.width;
    c.state.scrollTop = top ?? c.box.scrollHeight;
    let door: LineAnchorDoor | null = null;
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: top === null };
    function Chat() {
      door = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive: () => false });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame(); // the anchor's first read
    return { c, door: door!, atBottom };
  }

  /** The box's new width laid out (every row rewrapped); its observer not told yet. */
  function widen(c: Chat, to: { width: number; above: number }) {
    c.state.width = to.width;
    for (let i = 0; i < c.rows.length; i++) c.above[i] = to.above;
  }

  it('runs at once when the box has the size the line anchor last saw', async () => {
    const { door } = await open(3130);
    const run = vi.fn();
    door.settled(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('waits through the line put back after a change of width, and runs once, with the line where the reader saw it', async () => {
    const { c, door } = await open(3130);
    const read: LineAnchor = readLineAnchor(c.box)!;
    expect(read.dy).toBe(-30);
    const seen: Array<number | null> = [];
    const run = () => { seen.push(lineAnchorDrift(c.box, read)); };
    // The commit that widens the box asks before the frame's observers run (an effect of it).
    widen(c, FULL);
    door.settled(run);
    door.settled(run);
    expect(seen, 'not before the line anchor saw the new width').toEqual([]);
    page.resized(c.box);
    expect(seen, 'not while the line is being put back').toEqual([]);
    for (let f = 1; f < CHASE_FRAMES; f++) page.frame();
    expect(seen).toEqual([]);
    page.frame();
    expect(seen, 'once, at the chase\'s end, the line back where it was').toEqual([0]);
    for (let f = 0; f < 3; f++) page.frame();
    expect(seen).toEqual([0]);
  });

  it('keeps a reader at the end at the end, and following it, when the run reads the box', async () => {
    const { c, door, atBottom } = await open(null);
    let seen: { gap: number; following: boolean } | null = null;
    const run = () => { seen = { gap: c.box.scrollHeight - c.box.scrollTop - c.box.clientHeight, following: atBottom.current }; };
    // Wider rows are shorter in all: the browser leaves the box short of the new layout's end.
    widen(c, FULL);
    c.state.scrollTop = c.box.scrollHeight - c.box.clientHeight - 253;
    door.settled(run);
    expect(seen).toBeNull();
    page.resized(c.box);
    for (let f = 0; f < CHASE_FRAMES; f++) page.frame();
    expect(seen, 'the end kept, and followed').toEqual({ gap: 0, following: true });
  });

  it('runs at the end of a resize that puts nothing back (another writer moved the box)', async () => {
    const { c, door } = await open(3130);
    const run = vi.fn();
    widen(c, FULL);
    c.box.scrollTop = 900; // a jump, in the same commit
    door.settled(run);
    expect(run).not.toHaveBeenCalled();
    page.resized(c.box);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs when the reader\'s own input ends the chase', async () => {
    const { c, door } = await open(3130);
    const run = vi.fn();
    widen(c, FULL);
    door.settled(run);
    page.resized(c.box);
    expect(run).not.toHaveBeenCalled();
    c.box.dispatchEvent(new window.Event('wheel'));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a box hidden meanwhile waits until it shows again', async () => {
    const { c, door } = await open(3130);
    const run = vi.fn();
    c.state.width = 0;
    door.settled(run);
    page.resized(c.box);
    expect(run, 'hidden: the line anchor keeps its anchor for when it shows').not.toHaveBeenCalled();
    c.state.width = COLUMN.width;
    page.resized(c.box);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs what still waits when the box goes', async () => {
    const { c, door } = await open(3130);
    const run = vi.fn();
    widen(c, FULL);
    door.settled(run);
    expect(run).not.toHaveBeenCalled();
    await act(async () => { root!.unmount(); });
    root = undefined;
    expect(run).toHaveBeenCalledTimes(1);
  });
});
