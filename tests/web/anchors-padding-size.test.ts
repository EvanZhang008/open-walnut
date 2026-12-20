/**
 * A change of the chat box's size that its padding alone makes (clientHeight changes, the content
 * box does not) is seen by both anchors, which compare that size: the reader anchor
 * (web/src/components/sessions/reader-anchor.ts) leaves a change of the box's size to the line
 * anchor (useLineAnchor.ts), so both must see the same changes.
 *
 * 2026-12-20, WebKit, the heavy Home, back from full screen mid-history: the history's bottom
 * padding went from 145 to 141 px a few seconds after the exit, the box from 794 to 790 px high, its
 * content box the same. Both anchors watched the content box and heard nothing. A second later three
 * rows above the reader grew 6 px each: the reader anchor found the box 4 px shorter than it had
 * read it, took that for a change of the box's size and left it to the line anchor, which had seen
 * none. The reader's line went 18 px down.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor } from '../../web/src/components/sessions/useLineAnchor';
import { useReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { lineAnchorDrift, readLineAnchor, type LineAnchor } from '../../web/src/components/sessions/line-anchor';
import { chat, page, six, type Chat } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** useLineAnchor CHASE_FRAMES: the frames a put back line is watched after the resize's own write. */
const CHASE_FRAMES = 4;
/** Twelve rows of six 100 px lines: 7200 px, the box 800 tall, the reader mid-chat. */
const ROWS = 12;
const READER_AT = 4000;

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

describe('the box\'s padding alone changes its size', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** The chat with both anchors wired as SessionChatHistory wires them. */
  async function open(): Promise<{ c: Chat; read: LineAnchor }> {
    const c = chat(Array.from({ length: ROWS }, (_r, i) => six(i)), READER_AT);
    const containerRef = { current: c.box as HTMLDivElement };
    const atBottom = { current: false };
    const selectionActive = () => false;
    function Chat() {
      const line = useLineAnchor({ containerRef, isAtBottom: atBottom, shown: null, selectionActive });
      const reader = useReaderAnchor({ boxRef: containerRef, chat: 'c', reading: () => !atBottom.current, onPut: (by) => line.held(by), onClamped: (top) => line.clampedTo(top) }, true);
      useLayoutEffect(() => { reader.settle(); });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame(); // the anchors' first reads
    page.clock += 1000; // still since: no scroll in flight
    return { c, read: readLineAnchor(c.box)! };
  }
  function frames() { for (let f = 0; f <= CHASE_FRAMES; f++) page.frame(); }
  /** Rows above the reader grow by themselves (a code block laid out again), each told as it does. */
  function growAbove(c: Chat, px: number) {
    for (const i of [1, 2, 3]) { c.above[i]! += px; page.resized(c.rows[i]!); }
  }

  it('the bottom padding 4 px less, then rows above the reader grow: the reader\'s line stays', async () => {
    const { c, read } = await open();
    c.state.view = 796;
    page.paddingChanged(c.box);
    frames();
    page.clock += 1000;
    growAbove(c, 6);
    frames();
    expect(lineAnchorDrift(c.box, read), 'the line the reader read, where they read it').toBe(0);
  });

  it('control: rows above grow with the box\'s size unchanged: the reader\'s line stays', async () => {
    const { c, read } = await open();
    growAbove(c, 6);
    frames();
    expect(lineAnchorDrift(c.box, read)).toBe(0);
  });
});
