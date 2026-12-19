/**
 * A clamp the line anchor's ResizeObserver never sees (web/src/components/sessions/useLineAnchor.ts
 * `clampedTo`, told by reader-anchor.ts `onClamped`, wired in SessionChatHistory.tsx).
 *
 * The class: the box is laid out at a new size where its rows are shorter in all, so the browser
 * clamps scrollTop to that layout's end; then, before any frame, it is laid out again and its
 * content gets taller. The observer runs once, after both, and meets the box short of its end at a
 * place no writer made. Taken for another writer's scroll, the reader's line was let go.
 *
 * 2026-12-19, the heavy Home, both engines, a reader 2400 px above the end: going full screen laid
 * the box out at the sheet's width (1005 px, the content 20380 high: scrollTop clamped to 19594),
 * then with the review column open (1232 px, 20633 high), 253 px short of the end. The place held
 * from there was 209 px above the end in full screen and 944 px after the exit.
 *
 * The reader anchor reads the box in each commit, so it sees that first layout: it tells the line
 * anchor where the box was clamped, and a box still there at the resize is the clamp's. A box the
 * reader or another writer moved elsewhere meanwhile, or a clamp told and read past since, is not.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor';
import { useReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { lineAnchorDrift, readLineAnchor, type LineAnchor } from '../../web/src/components/sessions/line-anchor';
import { chat, drawAgain, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;
/** Twelve rows of six 100 px lines, 100 px drawn above each row's lines: 8400 px, the box 800 tall. */
const ROWS = 12;
/** The reader, 600 px above the end: a place mid-chat. */
const READER_AT = 7000;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('a clamp in a layout the line anchor\'s observer does not see', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** The chat with both anchors wired as SessionChatHistory wires them. `commit` lays out what it is given, in a commit. */
  async function open() {
    const c = chat(Array.from({ length: ROWS }, (_r, i) => six(i)), READER_AT);
    for (let i = 0; i < ROWS; i++) c.above[i] = 100;
    c.state.width = 500;
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: false };
    const clamps: number[] = [];
    // One for the chat's life, as the chat's own is: a new one each render runs the line anchor's effect again.
    const selectionActive = () => false;
    let door: LineAnchorDoor | null = null;
    let change: () => void = () => {};
    function Chat(_p: { n: number }) {
      const line = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive });
      door = line;
      const reader = useReaderAnchor({
        boxRef: containerRef, chat: 'c', reading: () => !atBottom.current,
        onPut: (by) => line.held(by),
        onClamped: (top) => { clamps.push(top); line.clampedTo(top); },
      }, true);
      // The commit's own change, laid out by the reads after it; then the chat's last layout effect.
      useLayoutEffect(() => { change(); change = () => {}; });
      useLayoutEffect(() => { reader.settle(); });
      return null;
    }
    root = createRoot(document.createElement('div'));
    let n = 0;
    await act(async () => { root!.render(createElement(Chat, { n: n++ })); });
    page.frame(); // the anchors' first reads
    const read: LineAnchor = readLineAnchor(c.box)!;
    const commit = (what: () => void) => act(async () => { change = what; root!.render(createElement(Chat, { n: n++ })); });
    return { c, door: door!, read, clamps, commit };
  }

  /** A layout at `width`, `above` px over each row's lines: the browser keeps the clamp it makes there. */
  function layOut(c: Chat, width: number, above: number) {
    c.state.width = width;
    for (let i = 0; i < ROWS; i++) c.above[i] = above;
    c.state.scrollTop = c.box.scrollTop;
  }
  const gap = (c: Chat) => c.box.scrollHeight - c.box.scrollTop - c.box.clientHeight;
  function frames() { for (let f = 0; f <= CHASE_FRAMES; f++) page.frame(); }

  it('two sizes before the frame, the rows shorter at the first: the line comes back', async () => {
    const { c, read, clamps, commit } = await open();
    // At 700 px the rows are 600 px: 7200 in all, and the box is clamped to 6400, its end there.
    await commit(() => layOut(c, 700, 0));
    expect(c.box.scrollTop).toBe(6400);
    // At 900 px, before the frame: the rows 630 px, 7560 in all, the box 360 px short of its end.
    await commit(() => layOut(c, 900, 30));
    expect(gap(c)).toBe(360);
    page.resized(c.box);
    frames();
    expect(lineAnchorDrift(c.box, read), 'the line the reader read, where they read it').toBe(0);
    expect(clamps, 'told by the reader anchor, which read the box in that layout').toEqual([6400]);
  });

  it('one size, the content taller after the clamp: the line comes back', async () => {
    const { c, read, clamps, commit } = await open();
    await commit(() => layOut(c, 700, 0));
    // What lands under the place (three more lines at the end of the last row): the box is left short of its end.
    await commit(() => drawAgain(c, ROWS - 1, [...six(ROWS - 1), 'late 0', 'late 1', 'late 2']));
    expect(c.box.scrollTop).toBe(6400);
    expect(gap(c)).toBe(300);
    page.resized(c.box);
    frames();
    expect(lineAnchorDrift(c.box, read)).toBe(0);
    expect(clamps).toEqual([6400]);
  });

  it('the reader scrolled elsewhere before the frame: that place stands', async () => {
    const { c, read, commit } = await open();
    await commit(() => layOut(c, 700, 0));
    await commit(() => layOut(c, 900, 30));
    // The scrollbar dragged (no wheel, no key): only a scroll, to another place than the clamp's.
    c.scrollBy(-500);
    expect(c.box.scrollTop).toBe(5900);
    const writes = c.state.writes;
    page.resized(c.box);
    frames();
    expect(c.state.writes, 'the line anchor writes nothing').toBe(writes);
    expect(c.box.scrollTop).toBe(5900);
    expect(lineAnchorDrift(c.box, read)).not.toBe(0);
  });

  it('a clamp told, then read past at the size last seen: another writer later at that top is a writer', async () => {
    const { c, door, read } = await open();
    door.clampedTo(6400);
    // A frame's read at the size the line anchor saw: what it was told is no longer this box's.
    c.box.dispatchEvent(new window.Event('scroll'));
    page.frame();
    // A new size, and a jump to exactly that top in the same commit.
    layOut(c, 900, 30);
    c.box.scrollTop = 6400;
    const writes = c.state.writes;
    page.resized(c.box);
    frames();
    expect(c.state.writes, 'the jump\'s place stands').toBe(writes);
    expect(c.box.scrollTop).toBe(6400);
    expect(lineAnchorDrift(c.box, read)).not.toBe(0);
  });

  it('the reader anchor tells no clamp when the box kept its size', async () => {
    const { c, clamps, commit } = await open();
    // The rows shorter at the same width: the browser's plain clamp, the box's own observer sees it.
    await commit(() => { for (let i = 0; i < ROWS; i++) c.above[i] = 0; c.state.scrollTop = c.box.scrollTop; });
    expect(clamps).toEqual([]);
  });

  it('the chat wires the reader anchor\'s clamp to the line anchor', () => {
    const src = readFileSync(new URL('../../web/src/components/sessions/SessionChatHistory.tsx', import.meta.url), 'utf8');
    expect(src).toContain('onClamped: (top) => lineAnchor.clampedTo(top),');
  });
});
