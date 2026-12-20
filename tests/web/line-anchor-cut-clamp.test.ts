/**
 * A cut of the render window that clamps the box keeps the reader's line (web/src/components/sessions/
 * reader-row.ts `cutClampOf`, told through the line anchor's `held` door by SessionChatHistory.tsx's
 * window restore).
 *
 * The class: the window takes rows off above the reader, the content left is shorter than the place
 * the box stood at, and the browser brings the box up to its new end with no write. The hold that
 * puts the reader's place back then scrolls from there, and says only its own scroll through the
 * door. The line anchor's next resize met a box moved by more than it was told, took the rest for
 * another writer's scroll and let the reader's line go.
 *
 * 2026-12-19, the heavy Home, the exit of full screen: the cut took 65034 px off above, the box was
 * clamped from 194861 to 132245, the reader anchor put its place back by -2418, and the line anchor's
 * next resize (the composer, 4 px) let go: the chat stood 2419 px from its end, 2400 before the round.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor';
import { lineAnchorDrift, readLineAnchor, type LineAnchor } from '../../web/src/components/sessions/line-anchor';
import { cutClampOf, placeIn } from '../../web/src/components/sessions/reader-row';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** useLineAnchor CHASE_FRAMES. */
const CHASE_FRAMES = 4;
/** Twelve rows of 700 px (100 px drawn above six 100 px lines): 8400 px, the box 800 tall. */
const ROWS = 12;
/** The reader, 1600 px above the end (row 8's fourth line at the box's top). */
const READER_AT = 6000;
/** The rows the cut takes off above: 2800 px, so the content (5600) ends above the reader's place. */
const CUT = 4;
/** The hold that puts the reader's place back keeps its own (the line in the middle), a few px from the top line's. */
const HOLD_OFF = 18;

beforeAll(installLineAnchorPage);
beforeEach(() => page.reset());

describe('a cut above the reader that clamps the box', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  async function open(): Promise<{ c: Chat; door: LineAnchorDoor; read: LineAnchor }> {
    const c = chat(Array.from({ length: ROWS }, (_r, i) => six(i)), READER_AT);
    for (let i = 0; i < ROWS; i++) c.above[i] = 100;
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: false };
    const selectionActive = () => false;
    let door: LineAnchorDoor | null = null;
    function History() {
      door = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(History)); });
    page.frame(); // the line anchor's first read
    return { c, door: door!, read: readLineAnchor(c.box)! };
  }

  /** The cut's commit: rows off above, laid out (the browser keeps the clamp it makes), then the
   *  window restore: the clamp told when `tell`, and the hold's own scroll, told as it is today. */
  function cut(c: Chat, door: LineAnchorDoor, tell: boolean) {
    const taken = placeIn(c.box);
    for (let i = 0; i < CUT; i++) {
      c.above[i] = 0;
      for (const p of c.lines[i]!.splice(0)) p.remove();
    }
    c.state.scrollTop = c.box.scrollTop;
    expect(c.box.scrollTop, 'clamped to the new end').toBe(c.box.scrollHeight - c.box.clientHeight);
    const by = cutClampOf(c.box, taken);
    expect(by).toBe(c.box.scrollTop - READER_AT);
    if (tell) door.held(by);
    const before = c.box.scrollTop;
    c.box.scrollTop = READER_AT - CUT * 700 - HOLD_OFF;
    door.held(c.box.scrollTop - before);
  }
  /** What lies under the box gets 20 px taller (the composer): the box 20 px shorter, its observer told. */
  function shorter(c: Chat) {
    c.state.view = 780;
    page.resized(c.box);
    for (let f = 0; f <= CHASE_FRAMES; f++) page.frame();
  }

  it('the clamp told as no move of the reader: the next resize puts the reader\'s line back', async () => {
    const { c, door, read } = await open();
    cut(c, door, true);
    shorter(c);
    expect(lineAnchorDrift(c.box, read), 'the line the reader read, where they read it').toBe(0);
  });

  it('untold (as before), the line anchor takes the clamp for another writer\'s scroll and lets the line go', async () => {
    const { c, door, read } = await open();
    cut(c, door, false);
    const writes = c.state.writes;
    shorter(c);
    expect(c.state.writes, 'the line anchor wrote nothing').toBe(writes);
    expect(Math.abs(lineAnchorDrift(c.box, read) ?? 0)).toBe(HOLD_OFF);
  });

  it('no cut, the reader going to the end himself: no clamp to tell, and his place stands', async () => {
    const { c } = await open();
    const taken = placeIn(c.box);
    c.box.dispatchEvent(new window.Event('wheel'));
    c.box.scrollTop = c.box.scrollHeight - c.box.clientHeight;
    const end = c.box.scrollTop;
    expect(cutClampOf(c.box, taken), 'down to the end, not clamped up to it').toBe(0);
    const writes = c.state.writes;
    shorter(c);
    expect(c.state.writes, 'the line anchor wrote nothing').toBe(writes);
    expect(c.box.scrollTop, 'where he scrolled to').toBe(end);
  });

  it('a cut that leaves the box short of its end: nothing to tell', async () => {
    const { c } = await open();
    const taken = placeIn(c.box);
    c.above[0] = 0; // 100 px off above: the content still reaches past the box's place
    expect(cutClampOf(c.box, taken)).toBe(0);
  });

  it('the window restore tells the cut\'s clamp through the held door', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../web/src/components/sessions/SessionChatHistory.tsx', import.meta.url), 'utf8');
    expect(src).toContain('if (put.fromPass && taken) { const by = cutClampOf(el, taken); if (by !== 0) lineAnchor.held(by); }');
  });
});
