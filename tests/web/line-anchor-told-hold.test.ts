/**
 * An older hold's write of the chat box (the window's restore puts its row back, a fold's row; they
 * write only when the reader anchor holds no place) is told to the line anchor as a hold
 * (useLineAnchor.ts `toldAsHeld`): a chase still putting the reader's line back after a change of the
 * box's size goes on putting it back.
 *
 * 2026-12-20, Chromium, the heavy Home, a reader mid-history: full screen's enter, then its exit while
 * an older page came in. The line anchor put the line read in the column back and watched it for the
 * next frames; the older page's commit put the window's row back, a row below the line, with what lay
 * between them 20 px taller. Untold, the chase's next frame took that write for another writer's
 * scroll and let go of the line: it stood 20 px off.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { toldAsHeld, useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor';
import { useReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { lineAnchorDrift, readLineAnchor, type LineAnchor } from '../../web/src/components/sessions/line-anchor';
import { followResumes, leaveKept, type FollowLeave } from '../../web/src/components/sessions/follow-resume';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;
/** Twelve rows of six 100 px lines, 100 px drawn above each row's lines: 8400 px, the box 800 tall. */
const ROWS = 12;
/** The reader mid-chat, 50 px into a line of row 5: the line at the top is cut by the edge, the one under it read. */
const READER_AT = 4050;
/** A row below the reader's line, whose top the window's restore keeps. */
const BELOW = 6;
/** What grew between the reader's line and that row. */
const GREW = 20;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('an older hold\'s write while the line anchor puts the reader\'s line back', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** The chat with both anchors wired as SessionChatHistory wires them. */
  async function open(at = READER_AT, onKept?: (by: number) => void): Promise<{ c: Chat; door: LineAnchorDoor; read: LineAnchor }> {
    const c = chat(Array.from({ length: ROWS }, (_r, i) => six(i)), at);
    for (let i = 0; i < ROWS; i++) c.above[i] = 100;
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: false };
    const selectionActive = () => false;
    let door: LineAnchorDoor | null = null;
    function Chat() {
      const line = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive, onKept });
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
  // The chat's handler hears the scroll a hold made later than the hold (a busy page: past any quiet time), and nothing
  // about it says whose it was: below the point he left at, it read as his coming back down.
  it('a hold that keeps his line a little over the end takes the point he left at along: the late word of its scroll is not his return', async () => {
    const END = 12 * 700 - 800;
    // He left at the end, and stopped 50 px over it.
    let leave: FollowLeave | null = { leftAt: END, highestSinceLeft: END - 50 };
    const { c, door } = await open(END - 50, (by) => { leave = leaveKept(leave, by); });
    // Earlier rows are drawn above, and the reader anchor puts his line back.
    c.above[1] = 222;
    page.resized(c.rows[1]!);
    expect(c.state.scrollTop).toBe(END - 50 + 122);
    expect(followResumes(leave, c.state.scrollTop, 50)).toBe(false);
    // An older hold that tells of itself the same way (a window step, a fold).
    toldAsHeld(door, c.box, () => { c.above[2] = 200; c.box.scrollTop += 100; });
    expect(followResumes(leave, c.state.scrollTop, 50)).toBe(false);
    // His own way down from there still is.
    expect(followResumes(leave, c.state.scrollTop + 50, 0)).toBe(true);
  });

  // WebKit can take a write of the observer's phase back at the frame's end: the next frame makes it again.
  it('a write the browser takes back is told of once, however often it is made again', async () => {
    const told: number[] = [];
    let leave: FollowLeave | null = { leftAt: READER_AT + 60, highestSinceLeft: READER_AT };
    const { c, read } = await open(READER_AT, (by) => { told.push(by); leave = leaveKept(leave, by); });
    // A wider box: every row over his line is shorter.
    c.state.width = 900;
    for (let i = 0; i < ROWS; i++) c.above[i] = 92;
    page.resized(c.box);
    const put = c.state.scrollTop;
    expect(put).toBeLessThan(READER_AT);
    for (let i = 0; i < 2; i++) { c.state.scrollTop = READER_AT; page.frame(); }
    frames();
    expect(lineAnchorDrift(c.box, read)).toBe(0);
    expect(told.reduce((sum, by) => sum + by, 0)).toBe(put - READER_AT);
    // 10 px up, near the end: no return to it.
    expect(followResumes(leave, c.state.scrollTop - 10, 70)).toBe(false);
  });

  function frames() { for (let f = 0; f <= CHASE_FRAMES; f++) page.frame(); }
  /** Full screen and back: the box wider, its rows shorter, then the column's width again. Between the
   *  exit's resize and the chase's next frame, the window's restore: what lies between the reader's
   *  line and row BELOW grew, and the restore keeps that row's top, by `write`. */
  function round(c: Chat, write: (by: number) => void) {
    c.state.width = 900;
    for (let i = 0; i < ROWS; i++) c.above[i] = 30;
    page.resized(c.box);
    frames();
    page.clock += 1000;
    c.state.width = 500;
    for (let i = 0; i < ROWS; i++) c.above[i] = 100;
    page.resized(c.box); // the line anchor puts the line back, and watches it for the next frames
    c.above[BELOW]! += GREW;
    write(GREW);
    frames();
  }

  it('told as a hold: the line the reader read, where it was', async () => {
    const { c, door, read } = await open();
    round(c, (by) => toldAsHeld(door, c.box, () => { c.box.scrollTop += by; }));
    expect(lineAnchorDrift(c.box, read), 'the line read in the column, where it was').toBe(0);
  });

  it('control: the same write untold is taken for another writer\'s scroll, and the line is let go of', async () => {
    const { c, read } = await open();
    round(c, (by) => { c.box.scrollTop += by; });
    expect(lineAnchorDrift(c.box, read), 'the line let go of: the write stands').toBe(-GREW);
  });

  it('a write that moved nothing tells nothing', async () => {
    const { c } = await open();
    const told: number[] = [];
    toldAsHeld({ held: (by) => told.push(by), settled: () => {}, clampedTo: () => {} }, c.box, () => {});
    expect(told).toEqual([]);
  });
});
