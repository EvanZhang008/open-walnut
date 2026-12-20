/**
 * What a chat draws late never moves the line a reader reads (web/src/components/sessions/late-draw-hold.ts).
 *
 * 2026-12-12: after "Load earlier turns" the hidden lines of two rows above the one the user read
 * were drawn 0.5 to 3.1 s after the rows, the box kept its scroll offset, and the line read went
 * down 68 px (704 px in other samples). The browser spec (tests/e2e/browser/chat-hidden-parts.spec.ts)
 * holds the flow; these hold the parts no browser run meets every time:
 *   - the line held is the one at the middle of the box, a line of text and never a row;
 *   - a line drawn again as another element is found by its row, tag, words and place among those;
 *   - a child that draws no box of its own (a live row's wrapper) is walked into;
 *   - rows WebKit's layer release has out of the layout come back before the place is measured
 *     (one WebKit run in seven moved the line by 64 or 128 px without it).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, Fragment, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { latePlaceIn, lateShift, useLateDrawHold } from '../../web/src/components/sessions/late-draw-hold';
import { releaseRows, type FrameClock } from '../../web/src/components/sessions/release-offscreen-layers';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

const RELEASE = 'data-layer-release';
const VIEW = 800;

interface Chat { box: HTMLElement; rows: HTMLElement[]; lines: HTMLElement[][]; state: { scrollTop: number; scrolls: number }; above: number[] }

/**
 * A chat box 800 px tall at the top of the page: rows of paragraphs, each paragraph `lineHeight`
 * tall, and above each row's paragraphs `above[i]` px of what was drawn into it late. A row out of
 * the layout for a frame (the layer release) keeps the height it went out with.
 */
function chat(paragraphs: string[][], scrollTop: number, lineHeight = 100, clamped = false): Chat {
  const box = document.createElement('div');
  const state = { scrollTop, scrolls: 0 };
  const above = paragraphs.map(() => 0);
  const rows: HTMLElement[] = [];
  const lines: HTMLElement[][] = [];
  const heightOf = (i: number) => {
    const pinned = rows[i]!.hasAttribute(RELEASE) ? /--layer-release-h:\s*([\d.]+)px/.exec(rows[i]!.getAttribute('style') ?? '') : null;
    return pinned ? Number(pinned[1]) : above[i]! + lines[i]!.length * lineHeight;
  };
  const topOf = (i: number) => rows.slice(0, i).reduce((sum, _r, k) => sum + heightOf(k), 0) - state.scrollTop;
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 500, width: 500, x: 0, y: top, toJSON() {} }) as DOMRect;
  paragraphs.forEach((words, i) => {
    const row = document.createElement('div');
    row.setAttribute('data-message-id', `m${i}`);
    row.getBoundingClientRect = () => rect(topOf(i), heightOf(i));
    rows.push(row);
    lines.push([]);
    words.forEach((w) => addLine(i, w));
    box.appendChild(row);
  });
  function addLine(i: number, words: string): HTMLElement {
    const p = document.createElement('p');
    p.textContent = words;
    p.getBoundingClientRect = () => rect(topOf(i) + above[i]! + lines[i]!.indexOf(p) * lineHeight, rows[i]!.hasAttribute(RELEASE) ? 0 : lineHeight);
    lines[i]!.push(p);
    rows[i]!.appendChild(p);
    return p;
  }
  box.getBoundingClientRect = () => rect(0, VIEW);
  Object.defineProperty(box, 'scrollHeight', { get: () => rows.reduce((sum, _r, k) => sum + heightOf(k), 0) });
  Object.defineProperty(box, 'clientHeight', { get: () => VIEW });
  // `clamped`: a write lands between the box's top and its end, as in a browser.
  const fit = (v: number) => clamped ? Math.max(0, Math.min(v, rows.reduce((sum, _r, k) => sum + heightOf(k), 0) - VIEW)) : v;
  Object.defineProperty(box, 'scrollTop', { get: () => state.scrollTop, set: (v: number) => { state.scrollTop = fit(v); state.scrolls++; } });
  document.body.appendChild(box);
  return { box, rows, lines, state, above };
}

/** A row's paragraphs drawn again as new elements with the same words (a reply drawn as written). */
function drawAgain(c: Chat, i: number): void {
  const words = c.lines[i]!.map((p) => p.textContent ?? '');
  const old = c.lines[i]!.splice(0);
  for (const p of old) p.remove();
  const row = c.rows[i]!;
  words.forEach((w) => {
    const p = document.createElement('p');
    p.textContent = w;
    const lineHeight = 100;
    p.getBoundingClientRect = () => {
      const top = row.getBoundingClientRect().top + c.above[i]! + c.lines[i]!.indexOf(p) * lineHeight;
      return ({ top, bottom: top + lineHeight, height: lineHeight, left: 0, right: 500, width: 500, x: 0, y: top, toJSON() {} }) as DOMRect;
    };
    c.lines[i]!.push(p);
    row.appendChild(p);
  });
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
    // Every element is a block in the rows' own flow, but one marked as drawing no box of its own.
    getComputedStyle: (el: Element) => ({ display: el.hasAttribute('data-no-box') ? 'contents' : 'block', position: 'static' }),
    CSS: { escape: (s: string) => s },
  });
  Object.assign(document, { getSelection: () => null });
});
beforeEach(() => { document.body.innerHTML = ''; });

const six = (i: number) => Array.from({ length: 6 }, (_l, n) => `row ${i} line ${n}`);

describe('the place', () => {
  it('is the line of text at the middle of the box, never the row that holds it', () => {
    // Rows of 600 px; scrolled to 1500 the middle (400) is in row 3, on its second line (1900 to 2000).
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 1500);
    const place = latePlaceIn(c.box)!;
    expect(place.marks[0]!.el).toBe(c.lines[3]![1]);
    expect(place.marks.map((m) => m.el.tagName)).toEqual(['P', 'P', 'P', 'P']);
    expect(place.marks[0]!.top).toBe(400);
  });

  it('what lands inside the row read, above its line, moves the line: the row\'s own top says nothing', () => {
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 1500);
    const place = latePlaceIn(c.box)!;
    const rowTop = c.rows[3]!.getBoundingClientRect().top;
    c.above[3] = 35;
    expect(c.rows[3]!.getBoundingClientRect().top).toBe(rowTop);
    expect(lateShift(c.box, place)).toBe(35);
  });

  it('what lands under the line read, in view or not, moves nothing', () => {
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 1500);
    const place = latePlaceIn(c.box)!;
    c.above[4] = 60;
    c.above[5] = 60;
    expect(lateShift(c.box, place)).toBe(0);
  });

  it('a one line row is walked into: its line is held, with the lines drawn into the row above it', () => {
    // Row 2 is one line tall and stands across the middle.
    const c = chat([six(0), six(1), ['ok'], six(3), six(4)], 850);
    const place = latePlaceIn(c.box)!;
    expect(place.marks[0]!.el).toBe(c.lines[2]![0]);
    c.above[2] = 33;
    c.above[1] = 35;
    expect(lateShift(c.box, place)).toBe(68);
  });

  it('a line drawn again as another element is found by its words, the same one of several that say the same', () => {
    const c = chat([six(0), ['a', 'yes', 'b', 'c', 'yes', 'd'], six(2), six(3)], 600);
    // The middle (400) is on row 1's fifth line: the second "yes".
    const place = latePlaceIn(c.box)!;
    expect(place.marks[0]!.el).toBe(c.lines[1]![4]);
    drawAgain(c, 1);
    drawAgain(c, 2);
    c.above[1] = 40;
    // The first "yes" stands 300 px higher: taken for the line read, the box would go up by that.
    expect(lateShift(c.box, place)).toBe(40);
  });

  it('with none of its lines drawn any more nothing is scrolled: an element around them would say the place stands', () => {
    const c = chat([six(0), six(1), six(2), six(3)], 600);
    const place = latePlaceIn(c.box)!;
    for (const p of c.lines.flat()) p.textContent = `${p.textContent} changed`;
    drawAgain(c, 1);
    drawAgain(c, 2);
    c.above[0] = 50;
    expect(lateShift(c.box, place)).toBe(0);
  });

  it('a child that draws no box of its own is walked into, and never ends the search for the middle early', () => {
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 1500);
    // Row 3 stands in a wrapper with no box (a live row), and an empty one stands before it.
    const empty = document.createElement('div');
    empty.setAttribute('data-no-box', '');
    empty.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-no-box', '');
    wrapper.getBoundingClientRect = empty.getBoundingClientRect;
    c.box.insertBefore(empty, c.rows[3]!);
    c.box.insertBefore(wrapper, c.rows[3]!);
    wrapper.appendChild(c.rows[3]!);
    const place = latePlaceIn(c.box)!;
    expect(place.marks[0]!.el).toBe(c.lines[3]![1]);
    c.above[1] = 70;
    expect(lateShift(c.box, place)).toBe(70);
  });
});

describe('useLateDrawHold', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });
  /** A chat that holds its place across each new `drawn`, and what it was scrolled by. */
  async function mount(c: Chat, reading: () => boolean = () => true) {
    const put: number[] = [];
    const boxRef = { current: c.box };
    function Probe({ drawn }: { drawn: unknown }) { useLateDrawHold(boxRef, drawn, reading, (by) => put.push(by)); return null; }
    root = createRoot(document.createElement('div'));
    // What a commit draws is in the page after the chat's render read the place and before its
    // layout effects run: here it is drawn by a layout effect of a child that comes first.
    function Draws({ drawn, change }: { drawn: unknown; change: () => void }) { useLayoutEffect(() => { change(); }, [drawn]); return null; } // eslint-disable-line react-hooks/exhaustive-deps
    const draw = (drawn: unknown, change: () => void = () => {}) => act(async () => {
      root!.render(createElement(Fragment, null, createElement(Draws, { drawn, change }), createElement(Probe, { drawn })));
    });
    await draw({ n: 0 });
    return { put, draw };
  }

  it('puts the line at the middle back where it was when the late read draws above it', async () => {
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 1500);
    const { put, draw } = await mount(c);
    await draw({ n: 1 }, () => { c.above[1] = 33; c.above[2] = 35; });
    expect(c.state.scrollTop).toBe(1568);
    expect(put).toEqual([68]);
    // The same value again, and a change that draws nothing above: no scroll.
    await draw({ n: 2 }, () => { c.above[5] = 40; });
    expect(c.state.scrolls).toBe(1);
  });

  // Review of 9bceb9f2 round 2 (F1): the line anchor was told the shift asked for, not the one the
  // box made, so a clamped write moved its books past the box.
  it('says what the box really moved when the write is clamped at its top', async () => {
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 10, 100, true);
    c.above[0] = 40;
    const { put, draw } = await mount(c);
    // What was drawn late above the line read goes: the line comes up 40 px, the box can go up 10.
    await draw({ n: 1 }, () => { c.above[0] = 0; });
    expect(c.state.scrollTop).toBe(0);
    expect(put).toEqual([-10]);
  });

  it('holds nothing for a reader at the chat\'s end, and does not hold that change later', async () => {
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 1500);
    let reading = false;
    const { put, draw } = await mount(c, () => reading);
    await draw({ n: 1 }, () => { c.above[1] = 33; });
    expect(c.state.scrolls).toBe(0);
    reading = true;
    await draw({ n: 1 });
    expect(put).toEqual([]);
  });

  it('rows the layer release has out of the layout come back before the place is measured', async () => {
    // 20 rows of 600 px, the reader at 6000: rows 0 and 1 are far above the view and out for a frame.
    const c = chat(Array.from({ length: 20 }, (_r, i) => six(i)), 6000);
    const { put, draw } = await mount(c);
    const frames: Array<() => void> = [];
    const clock: FrameClock = { request: (cb) => frames.push(cb), cancel: () => {} };
    releaseRows(c.box, [c.rows[0]!, c.rows[1]!], () => false, undefined, clock, 2);
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(true);
    // Hidden lines are drawn into the rows that are out: they keep the height they went out with.
    await draw({ n: 1 }, () => { c.above[0] = 64; c.above[1] = 64; });
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(false);
    expect(c.rows[1]!.hasAttribute(RELEASE)).toBe(false);
    expect(put).toEqual([128]);
    expect(c.state.scrollTop).toBe(6128);
    // The frames the pass had asked for write nothing more.
    for (const cb of frames.splice(0)) cb();
    expect(c.state.scrollTop).toBe(6128);
  });
});
