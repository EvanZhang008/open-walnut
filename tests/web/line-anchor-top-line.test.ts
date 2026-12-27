/**
 * Which line a box's line anchor holds (web/src/components/sessions/line-anchor.ts readLineAnchor):
 * the first line the reader sees under the box's visible top edge, more than half of it below.
 *
 * 2026-12-13, CI WebKit (tests/e2e/browser/session-reader-line-anchor.spec.ts, side by side): the
 * chat's anchor was a line the edge hid all but its last 3 px of, and the line the reader read on
 * top was the one under it. Side by side rewrapped the pair, the hidden line was put back where it
 * stood, and the line read went 45 px down. A line the edge cuts by less than half stays the anchor.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { readLineAnchor } from '../../web/src/components/sessions/line-anchor';

/** Each paragraph's text in lines of LINE_CHARS characters, LINE px apart, each glyph GLYPH px tall. */
const LINE = 22;
const GLYPH = 18;
const LINE_CHARS = 10;
const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 400, width: 400, x: 0, y: top, toJSON() {} }) as DOMRect;

/** Where each text node's first line starts on screen, for the fake layout below. */
const lineTops = new Map<Node, number>();
const charRect = (node: Node, i: number) => rect(lineTops.get(node)! + Math.floor(i / LINE_CHARS) * LINE, GLYPH);

/** A Range over one text node, laid out by `charRect`. */
class FakeRange {
  node: Node | null = null;
  start = 0;
  end = 0;
  selectNodeContents(n: Node) { this.node = n; this.start = 0; this.end = (n as Text).data.length; }
  setStart(n: Node, o: number) { this.node = n; this.start = o; }
  setEnd(_n: Node, o: number) { this.end = o; }
  getClientRects() {
    const lines = new Map<number, DOMRect>();
    for (let i = this.start; i < this.end; i++) lines.set(Math.floor(i / LINE_CHARS), charRect(this.node!, i));
    return [...lines.values()];
  }
  getBoundingClientRect() { const r = this.getClientRects(); return r.length ? rect(r[0]!.top, r[r.length - 1]!.bottom - r[0]!.top) : rect(0, 0); }
}

const NodeFilter = { SHOW_ELEMENT: 0x1, SHOW_TEXT: 0x4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
type Filter = { acceptNode(n: Node): number };

/** A TreeWalker in document order that honours its filter as the DOM does (linkedom's ignores it):
 *  a rejected element is passed over with all it holds, a skipped one is walked into. */
function treeWalker(root: Node, show: number, filter: Filter) {
  const out: Node[] = [];
  const visit = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      const shown = (c.nodeType === 1 && show & NodeFilter.SHOW_ELEMENT) || (c.nodeType === 3 && show & NodeFilter.SHOW_TEXT);
      const verdict = shown ? filter.acceptNode(c) : NodeFilter.FILTER_SKIP;
      if (verdict === NodeFilter.FILTER_ACCEPT) out.push(c);
      if (verdict !== NodeFilter.FILTER_REJECT) visit(c);
    }
  };
  visit(root);
  let i = 0;
  return { nextNode: () => out[i++] ?? null };
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, Node: dom.window.Node, NodeFilter, HTMLElement: dom.window.HTMLElement,
    getComputedStyle: (el: Element) => ({ position: el.getAttribute('data-position') ?? 'static', overflowX: el.getAttribute('data-overflow-x') ?? 'visible' }),
  });
  Object.assign(document, { createRange: () => new FakeRange(), createTreeWalker: treeWalker });
});

/** A box 600 px tall at the top of the page, two paragraphs of 30 characters (3 lines) each, the second's lines starting at `secondTop`. */
function box(secondTop: number) {
  const el = document.createElement('div');
  el.getBoundingClientRect = () => rect(0, 600);
  Object.defineProperty(el, 'clientHeight', { get: () => 600 });
  const texts: Text[] = [];
  for (const [i, top] of [[0, secondTop - 3 * LINE], [1, secondTop]] as const) {
    const p = document.createElement('p');
    const t = document.createTextNode(String.fromCharCode(97 + i).repeat(3 * LINE_CHARS));
    p.appendChild(t);
    p.getBoundingClientRect = () => rect(top, 3 * LINE);
    lineTops.set(t, top);
    texts.push(t);
    el.appendChild(p);
  }
  document.body.appendChild(el);
  return { el, second: texts[1]! };
}

describe('readLineAnchor', () => {
  it('passes over a line the edge hides all but its last few px of: the line under it is the top line', () => {
    // The second paragraph's first line runs -15..3 (3 px showing); its second line starts at 7.
    const { el, second } = box(-15);
    const a = readLineAnchor(el)!;
    expect(a.node).toBe(second);
    expect(a.offset).toBe(LINE_CHARS);
    expect(a.dy).toBe(7);
  });

  it('keeps a line the edge cuts by less than half', () => {
    // -4..14: 14 px of 18 show.
    const { el, second } = box(-4);
    const a = readLineAnchor(el)!;
    expect(a.node).toBe(second);
    expect(a.offset).toBe(0);
    expect(a.dy).toBe(-4);
  });

  it('passes over a paragraph whose last line the edge hides all but its last few px of', () => {
    // The first paragraph's last line runs -15..3 (3 px showing); the second's first line starts at 7.
    const { el, second } = box(7);
    const a = readLineAnchor(el)!;
    expect(a.node).toBe(second);
    expect(a.offset).toBe(0);
    expect(a.dy).toBe(7);
  });

  it('passes over a picture the edge hides more than half of, as it does a line', () => {
    // A picture -15..3 on top, the second paragraph's first line at 7.
    const { el, second } = box(7);
    el.removeChild(el.firstChild!);
    const img = document.createElement('img');
    img.getBoundingClientRect = () => rect(-15, GLYPH);
    el.insertBefore(img, el.firstChild);
    const a = readLineAnchor(el)!;
    expect(a.node).toBe(second);
    expect(a.dy).toBe(7);
    // More than half of it showing (-4..14): the picture is the top line.
    img.getBoundingClientRect = () => rect(-4, GLYPH);
    const b = readLineAnchor(el)!;
    expect(b.node).toBe(img);
    expect(b.dy).toBe(-4);
  });

  // 2026-12-27, WebKit, a narrow chat: the row at the top had its first cell's words above the edge and
  // its last cell, ten lines tall, wholly past the table's right side. A line of that cell was kept.
  it('passes over a cell a box that scrolls sideways has out of view: the line is the one in sight below', () => {
    const { el, second } = box(180);
    el.removeChild(el.firstChild!);
    const table = document.createElement('table'), cell = document.createElement('td');
    const words = document.createTextNode('w'.repeat(10 * LINE_CHARS));
    const at = (left: number, right: number) => () => ({ ...rect(-100, 10 * LINE), left, right, width: right - left }) as DOMRect;
    table.setAttribute('data-overflow-x', 'auto');
    table.getBoundingClientRect = at(0, 220);
    cell.getBoundingClientRect = at(232, 315);
    lineTops.set(words, -100);
    cell.appendChild(words); table.appendChild(cell); el.insertBefore(table, el.firstChild);
    expect(readLineAnchor(el)!.node).toBe(second);
    // Scrolled into view, even in part, the cell's line at the top is the one read.
    cell.getBoundingClientRect = at(150, 233);
    expect(readLineAnchor(el)!.node).toBe(words);
    // Scrolled past, as a long line of a diff is: its box is out of view on the left, its words go on into view.
    cell.getBoundingClientRect = at(-300, -80);
    Object.defineProperty(cell, 'scrollWidth', { configurable: true, value: 220 });
    expect(readLineAnchor(el)!.node).toBe(second);
    Object.defineProperty(cell, 'scrollWidth', { configurable: true, value: 500 });
    expect(readLineAnchor(el)!.node).toBe(words);
    // What stands after the table is not in it, wherever it is across the page.
    cell.getBoundingClientRect = at(232, 315);
    (second.parentElement as HTMLElement).getBoundingClientRect = () => ({ ...rect(180, 3 * LINE), left: 232, right: 400, width: 168 }) as DOMRect;
    expect(readLineAnchor(el)!.node).toBe(second);
    // A box that lets its content past its sides hides none of it.
    cell.getBoundingClientRect = at(232, 315);
    table.setAttribute('data-overflow-x', 'visible');
    expect(readLineAnchor(el)!.node).toBe(words);
  });

  // 2026-12-20, Chromium, the heavy Home (fullscreen-reading-place-walk.ts, exit from mid-history):
  // in full screen the anchor was a line of a review column card, whose layer is drawn before the rows;
  // the exit took the column away with that line, and the chat kept no line at all.
  it('passes over a box laid over the text out of its flow: the line is the chat\'s, not a card\'s beside it', () => {
    const { el, second } = box(5);
    const layer = document.createElement('div');
    layer.getBoundingClientRect = () => rect(0, 0);
    const card = document.createElement('div');
    card.setAttribute('data-position', 'absolute');
    card.getBoundingClientRect = () => rect(2, 3 * LINE);
    const t = document.createTextNode('c'.repeat(3 * LINE_CHARS));
    card.appendChild(t);
    lineTops.set(t, 2);
    layer.appendChild(card);
    el.insertBefore(layer, el.firstChild);
    const a = readLineAnchor(el)!;
    expect(a.node).toBe(second);
    expect(a.dy).toBe(5);
  });

  it('takes a paragraph\'s first line when the one above ends wholly behind the edge', () => {
    const { el, second } = box(5);
    const a = readLineAnchor(el)!;
    expect(a.node).toBe(second);
    expect(a.offset).toBe(0);
    expect(a.dy).toBe(5);
  });
});
