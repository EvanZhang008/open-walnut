/**
 * A hold that scrolls a chat box and says so through the line anchor's door (useLineAnchor's
 * `held`: the reader anchor's put, a layer release pass's hold) while the anchor's chase of a
 * change of the box's size runs (web/src/components/sessions/useLineAnchor.ts).
 *
 * The hold kept the reader's line, so the chase goes on from where the hold left the box, and the
 * line kept for the width the box left (`origin`) stays kept. A scroll that does not come through
 * the door is another writer's, as before: the chase lets go, and that place stands.
 *
 * 2026-12-19, WebKit, trunk, the heavy Home: the exit from full screen changed the column's width
 * while a layer release pass still ran. The pass's hold came back inside the line anchor's chase of
 * that change, the door moved the read place but not the chase's own, and the chase's next frame
 * took the hold's scroll for another writer's: it let go of the line, and of the line kept for the
 * column's width. Back in the column, the chat stood 183368 px from its end (908 before the round).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor';
import { lineAnchorDrift, readLineAnchor, type LineAnchor } from '../../web/src/components/sessions/line-anchor';
import { releaseRows, type FrameClock } from '../../web/src/components/sessions/release-offscreen-layers';
import { chat, installPage, page, RELEASE, six, type Chat } from './reader-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** A Range over one text node: each paragraph of the model is one line, so its text's line is the paragraph's box. */
class LineRange {
  node: Node | null = null;
  setStart(n: Node) { this.node = n; }
  setEnd() {}
  selectNodeContents(n: Node) { this.node = n; }
  getClientRects() { return [this.getBoundingClientRect()]; }
  getBoundingClientRect() { return (this.node!.parentElement as HTMLElement).getBoundingClientRect(); }
}

const NodeFilter = { SHOW_ELEMENT: 0x1, SHOW_TEXT: 0x4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
type Filter = { acceptNode(n: Node): number };
/** A TreeWalker that honours its filter as the DOM does (linkedom's ignores it). */
function treeWalker(root: Node, show: number, filter?: Filter) {
  const out: Node[] = [];
  const visit = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      const shown = (c.nodeType === 1 && show & NodeFilter.SHOW_ELEMENT) || (c.nodeType === 3 && show & NodeFilter.SHOW_TEXT);
      const verdict = !shown ? NodeFilter.FILTER_SKIP : filter ? filter.acceptNode(c) : NodeFilter.FILTER_ACCEPT;
      if (verdict === NodeFilter.FILTER_ACCEPT) out.push(c);
      if (verdict !== NodeFilter.FILTER_REJECT) visit(c);
    }
  };
  visit(root);
  let i = 0;
  return { nextNode: () => out[i++] ?? null };
}

/** The release pass's frames, run only when the test says so (the chase's are the page's). */
function passFrames() {
  let queue: Array<() => void> = [];
  const clock: FrameClock = { request: (cb) => { queue.push(cb); return queue.length; }, cancel: () => {} };
  return { clock, frame: () => { const now = queue; queue = []; now.forEach((cb) => cb()); } };
}

/** The column's rows: 100 px drawn above each row's lines; full screen's wider rows: 50. */
const COLUMN = { width: 500, above: 100 };
const FULL = { width: 900, above: 50 };
/** The chase's frames (useLineAnchor CHASE_FRAMES), and some to spare. */
const CHASE_FRAMES = 6;

beforeAll(() => {
  installPage();
  const w = window as unknown as { Node: typeof Node };
  Object.assign(globalThis, { Node: w.Node, NodeFilter });
  Object.assign(document, { createRange: () => new LineRange(), createTreeWalker: treeWalker });
});
beforeEach(() => page.reset());

describe('a hold told through the line anchor\'s door while its chase runs', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** Twelve rows of six lines in the column, the reader mid-history: the line he reads, cut 30 px by the top. */
  async function open(): Promise<{ c: Chat; door: LineAnchorDoor; read: LineAnchor }> {
    const c = chat(Array.from({ length: 12 }, (_r, i) => six(i)), 0);
    for (let i = 0; i < c.rows.length; i++) c.above[i] = COLUMN.above;
    c.state.width = COLUMN.width;
    // Row 4's third line: 4 * 700 + 100 + 200 = 3100; the box 30 px below its top.
    c.state.scrollTop = 3130;
    let door: LineAnchorDoor | null = null;
    const containerRef = { current: c.box as HTMLDivElement };
    const isAtBottom = { current: false };
    function Chat() {
      door = useLineAnchor({ containerRef, isAtBottom, shown: null, selectionActive: () => false });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Chat)); });
    page.frame(); // the anchor's first read
    const read = readLineAnchor(c.box)!;
    expect(read.node.textContent).toBe('row 4 line 2');
    expect(read.dy).toBe(-30);
    return { c, door: door!, read };
  }

  /** The box's width changes and every row rewraps; the anchor's observer is told (after layout). */
  function widthTo(c: Chat, to: { width: number; above: number }, grown: number[] = []) {
    c.state.width = to.width;
    for (let i = 0; i < c.rows.length; i++) c.above[i] = to.above + (grown[i] ?? 0);
    page.resized(c.box);
  }

  /** Another hold: the rows above the line grew by `by` and it scrolled the box as much, then said so. */
  function holdThroughDoor(c: Chat, door: LineAnchorDoor, row: number, by: number) {
    c.above[row]! += by;
    const was = c.box.scrollTop;
    c.box.scrollTop = was + by;
    door.held(c.box.scrollTop - was);
    c.box.dispatchEvent(new window.Event('scroll'));
  }

  /** Back in the column, WebKit moves the box itself in the frame that brings the width back: a
   *  layout in between clamps it short of the final end (see the hook's header). */
  function backToColumn(c: Chat, grown: number[]) {
    c.state.width = COLUMN.width;
    for (let i = 0; i < c.rows.length; i++) c.above[i] = COLUMN.above + (grown[i] ?? 0);
    c.state.scrollTop = 1200;
    page.resized(c.box);
  }

  for (const by of [40, -40]) {
    it(`goes on putting the line back after a hold of ${by} px told through the door`, async () => {
      const { c, door, read } = await open();
      widthTo(c, FULL);
      expect(lineAnchorDrift(c.box, read), 'full screen: the line put back at once').toBe(0);
      holdThroughDoor(c, door, 1, by);
      expect(lineAnchorDrift(c.box, read), 'the hold kept the line').toBe(0);
      // Then a row above the line is drawn 20 px taller with no hold (a picture loading): the
      // chase's next frame puts the line back, as it does for WebKit's revert of its write.
      c.above[2]! += 20;
      page.frame();
      expect(lineAnchorDrift(c.box, read), 'the chase went on after the hold').toBe(0);
    });

    it(`keeps the line read at the column's width across a hold of ${by} px told through the door`, async () => {
      const { c, door, read } = await open();
      widthTo(c, FULL);
      holdThroughDoor(c, door, 1, by);
      for (let f = 0; f < CHASE_FRAMES; f++) page.frame();
      backToColumn(c, [0, by]);
      expect(lineAnchorDrift(c.box, read), 'back in the column: the line read there, where it was').toBe(0);
    });
  }

  it('keeps the line across a layer release pass whose rows come back another height inside the chase', async () => {
    const { c, door, read } = await open();
    widthTo(c, FULL);
    // The pass takes two rows far above the view out, in the new width; they come back 30 px taller.
    const f = passFrames();
    releaseRows(c.box, [c.rows[0]!, c.rows[1]!], () => false, undefined, f.clock, 2, undefined, (moved) => door.held(moved));
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(true);
    c.above[0]! += 30;
    const top = c.box.scrollTop;
    f.frame(); f.frame(); // the batch comes back, and the pass holds the reader's row
    expect(c.box.scrollTop - top, 'the pass held its row').toBe(30);
    c.above[2]! += 20;
    page.frame();
    expect(lineAnchorDrift(c.box, read), 'the chase went on after the pass\'s hold').toBe(0);
    for (let k = 0; k < CHASE_FRAMES; k++) { page.frame(); f.frame(); }
    backToColumn(c, [30, 0, 20]);
    expect(lineAnchorDrift(c.box, read), 'back in the column: the line read there, where it was').toBe(0);
  });

  it('still lets go when another writer scrolls the box and the door is not told: that place stands', async () => {
    const { c, read } = await open();
    widthTo(c, FULL);
    // A jump moves the box 900 px with no word through the door.
    c.box.scrollTop += 900;
    c.box.dispatchEvent(new window.Event('scroll'));
    const jumped = c.box.scrollTop;
    const writes = c.state.writes;
    c.above[2]! += 20;
    for (let f = 0; f < CHASE_FRAMES; f++) page.frame();
    expect(c.state.writes - writes, 'the chase let go: no line put back over the jump').toBe(0);
    expect(c.box.scrollTop).toBe(jumped);
    // Back in the column the line kept for it was let go with the chase: nothing puts it back.
    const before = c.state.writes;
    backToColumn(c, [0, 0, 20]);
    expect(c.state.writes - before, 'the other writer\'s place stands').toBe(0);
    expect(lineAnchorDrift(c.box, read)).not.toBe(0);
  });
});
