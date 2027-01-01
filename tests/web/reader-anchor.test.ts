/**
 * The reader's place in a session chat is held across everything that changes the rows
 * (web/src/components/sessions/reader-anchor.ts useReaderAnchor).
 *
 * One hold covers every cause of late growth (a taller row, a picture, thread cards): with a hold
 * per cause, any cause that has none moves the line being read by the full growth. The
 * browser spec (tests/e2e/browser/chat-late-growth.spec.ts) holds the flows; these hold the rules no
 * browser run meets every time (what the place is: reader-anchor-place.test.ts):
 *   - the place is put back after a commit and when a row changes size by itself;
 *   - never over another writer's move, a window step, a change of the box's own size, a scroll
 *     in flight, or while not reading; a hold that kept a row of its own leaves the line to put back;
 *   - once a kept place has landed, what the box shows then is the place, with no commit to read it;
 *   - a pressed control is the place for a moment only, and plain text never;
 *   - a jump's target is the place through the jump's own scroll and a window step, until the
 *     reader scrolls on or the box has been still for a while, only while its top is in view,
 *     and is found again by its id when it is drawn again;
 *   - a write the browser takes back in the observer's phase stands again a frame later;
 *   - rows the layer release has out come back before a commit is measured, and its pass is not
 *     ended for a row that only changed size;
 *   - nothing is left watching after a row leaves, the chat changes or the box goes.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, Fragment, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { JUMP_MS, PRESS_MS, SCROLL_QUIET_MS, useReaderAnchor, type ReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { releaseRows, type FrameClock } from '../../web/src/components/sessions/release-offscreen-layers';
import { chat, drawAgain, installPage, noBox, page, RELEASE, six, sixRows, type Chat } from './reader-anchor-model';

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }));

/** The timers a press starts, run by hand (every other timer is the page's own). */
let pressTimers: Array<() => void> = [];
/** The timers a jump's target starts (one at the jump, one more with each scroll). */
let jumpTimers: Array<() => void> = [];
/** The timers a scroll starts, for when the box has come to rest. */
let restTimers: Array<() => void> = [];
const realSetTimeout = globalThis.setTimeout;

beforeAll(installPage);
beforeEach(() => {
  page.reset();
  pressTimers = [];
  jumpTimers = [];
  restTimers = [];
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === PRESS_MS) { pressTimers.push(cb); return 0; }
    if (ms === JUMP_MS) { jumpTimers.push(cb); return 0; }
    if (ms === SCROLL_QUIET_MS) { restTimers.push(cb); return 0; }
    return realSetTimeout(cb, ms, ...rest);
  }) as typeof setTimeout);
});
afterEach(() => vi.restoreAllMocks());

/** The box has been still for longer than a scroll takes to end. */
const still = () => { page.clock += 500; };
const press = (el: Element) => el.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));

describe('useReaderAnchor', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });
  interface Shown { readonly shown: boolean; watch: (cb: (now: boolean) => void) => () => void }
  /** A chat with the hold on: `draw` commits (the change is in the page before the chat's layout effects run). */
  async function mount(c: Chat, opts: { reading?: () => boolean; on?: boolean; shown?: Shown } = {}) {
    const put: Array<[number, string]> = [];
    const boxRef = { current: c.box };
    const chatId = { now: 'c' };
    let anchor: ReaderAnchor | undefined;
    let before: (() => void) | undefined;
    function Probe(_p: { n: number }) {
      anchor = useReaderAnchor({ boxRef, chat: chatId.now, reading: opts.reading ?? (() => true), shown: opts.shown, onPut: (by, why) => put.push([by, why]) }, opts.on ?? true);
      const a = anchor;
      // The chat's own effects of this commit, then its last one: the place goes back.
      useLayoutEffect(() => { before?.(); before = undefined; a.settle(); });
      return null;
    }
    function Draws({ n, change }: { n: number; change: () => void }) { useLayoutEffect(() => { change(); }, [n]); return null; } // eslint-disable-line react-hooks/exhaustive-deps
    root = createRoot(document.createElement('div'));
    let n = 0;
    const draw = (change: () => void = () => {}, chatEffect?: (a: ReaderAnchor) => void) => act(async () => {
      before = chatEffect ? () => chatEffect(anchor!) : undefined;
      n++;
      root!.render(createElement(Fragment, null, createElement(Draws, { n, change }), createElement(Probe, { n })));
    });
    await draw();
    return { put, draw, chatId, anchor: () => anchor! };
  }

  it('after a commit that draws above the line read, the line is back where it was', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    await draw(() => { c.above[1] = 33; c.above[2] = 35; });
    expect(c.state.scrollTop).toBe(1568);
    expect(put).toEqual([[68, 'commit']]);
    // A commit that draws nothing above: no write.
    await draw(() => { c.above[5] = 40; });
    expect(c.state.writes).toBe(1);
  });

  it('a row that grows by itself, with no commit of the chat, is held the same way', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    c.above[1] = 120;
    page.resized(c.rows[1]!);
    expect(c.state.scrollTop).toBe(1620);
    expect(put).toEqual([[120, 'resize']]);
  });

  it('a write the browser takes back at the frame\'s end stands again on the next frame', async () => {
    const c = sixRows();
    await mount(c);
    c.above[1] = 120;
    page.resized(c.rows[1]!);
    c.state.scrollTop = 1500;
    page.frame();
    expect(c.state.scrollTop).toBe(1620);
    // Another writer moved the box meanwhile: its place stands, the watch ends.
    c.state.scrollTop = 900;
    page.frame();
    page.frame();
    expect(c.state.scrollTop).toBe(900);
  });

  it('at rest after a scroll, however short, the line at the middle is the place: what grows under it leaves it still', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    // 150 px up, under a quarter of the box: the middle is on row 2's last line now, not on the one read before, 150 px lower.
    c.scrollBy(-150);
    still();
    for (const atRest of restTimers) atRest();
    // Between the two: over the line read before, under the one he reads.
    c.above[3] = 42;
    page.resized(c.rows[3]!);
    expect(c.state.scrollTop).toBe(1350);
    expect(put).toEqual([]);
  });

  it('the place moves with the reader\'s own scroll', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    c.scrollBy(100);
    still();
    c.above[1] = 40;
    page.resized(c.rows[1]!);
    expect(c.state.scrollTop).toBe(1640);
    expect(put).toEqual([[40, 'resize']]);
    // Past a quarter of a screen the place is read again: the line at the middle now.
    c.scrollBy(300);
    still();
    c.above[4] = 25;
    page.resized(c.rows[4]!);
    // The middle is on row 3's last line now: what lands at row 4's top is under it.
    expect(c.state.scrollTop).toBe(1940);
    c.above[3] = 15;
    page.resized(c.rows[3]!);
    expect(c.state.scrollTop).toBe(1955);
  });

  it('while the box scrolls nothing is written: a write would stop a scroll in flight half way', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    c.scrollBy(100);
    c.above[1] = 40;
    page.resized(c.rows[1]!);
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(1600);
    // Still again: what the box showed then is the place, and what lands now is put back.
    still();
    c.above[1] = 70;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[30, 'resize']]);
    // A wheel that has not moved the box yet says the same.
    c.box.dispatchEvent(new window.Event('wheel'));
    c.above[1] = 90;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[30, 'resize']]);
  });

  it('another writer moved the box in this commit: its place stands, and is the place from then on', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    // 50 px land above while a jump takes the box to 1530: put back, the line would be at 1550.
    await draw(() => { c.above[1] = 50; }, () => { c.box.scrollTop = 1530; });
    expect(c.state.scrollTop).toBe(1530);
    expect(put).toEqual([]);
    await draw(() => { c.above[0] = 10; });
    expect(c.state.scrollTop).toBe(1540);
  });

  it('a hold of the same commit that kept a row of its own leaves the line to put back', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    // 50 px land above the view and 30 px in the row read, above its line. The older hold puts
    // its top row back (50 px) and says so: the line read is still 30 px down.
    await draw(() => { c.above[1] = 50; c.above[3] = 30; }, (anchor) => { c.box.scrollTop = 1550; anchor.held(); });
    expect(put).toEqual([[30, 'commit']]);
    expect(c.state.scrollTop).toBe(1580);
    // Its own scroll event, told a frame later, is no scroll of the reader.
    c.box.dispatchEvent(new window.Event('scroll'));
    c.above[1] = 60;
    page.resized(c.rows[1]!);
    expect(c.state.scrollTop).toBe(1590);
  });

  it('a window step leaves the box where it is on purpose: nothing is put back in that commit', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    await draw(() => { c.above[1] = 50; }, (anchor) => anchor.moved());
    expect(c.state.scrollTop).toBe(1500);
    expect(put).toEqual([]);
    await draw(() => { c.above[0] = 10; });
    expect(c.state.scrollTop).toBe(1510);
  });

  it('a hold that keeps a row of its own asks first: the one place goes back, and that hold writes nothing', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    let asked: boolean | undefined;
    // 50 px land above the view and 30 px in the row read, above its line. The older hold would
    // put its top row back (50 px); asked first, the line read goes back (80 px) in one write.
    await draw(() => { c.above[1] = 50; c.above[3] = 30; }, (anchor) => {
      asked = anchor.put();
      if (!asked) { c.box.scrollTop = 1550; anchor.held(); }
    });
    expect(asked).toBe(true);
    expect(put).toEqual([[80, 'commit']]);
    expect(c.state.scrollTop).toBe(1580);
    expect(c.state.writes).toBe(1);
    // The place is what the box shows now: the next growth above goes back from there.
    await draw(() => { c.above[1] = 60; });
    expect(c.state.scrollTop).toBe(1590);
  });

  it('asked with nothing to put back, it says no and changes nothing: the older hold keeps its row as before', async () => {
    // The reader is not reading (the chat's end, a jump on its way).
    let c = sixRows();
    let reading = true;
    let m = await mount(c, { reading: () => reading });
    reading = false;
    let asked: boolean | undefined;
    await m.draw(() => { c.above[1] = 50; }, (anchor) => { asked = anchor.put(); });
    expect(asked).toBe(false);
    expect(c.state.writes).toBe(0);
    await act(async () => { root?.unmount(); });

    // Another writer moved the box in this commit (a jump): its place stands.
    page.reset();
    c = sixRows();
    m = await mount(c);
    await m.draw(() => { c.above[1] = 50; }, (anchor) => { c.box.scrollTop = 1530; asked = anchor.put(); });
    expect(asked).toBe(false);
    expect(c.state.scrollTop).toBe(1530);
    expect(m.put).toEqual([]);
    await act(async () => { root?.unmount(); });

    // The box is scrolling: a write would stop the scroll half way.
    page.reset();
    c = sixRows();
    m = await mount(c);
    c.scrollBy(100);
    await m.draw(() => { c.above[1] = 50; }, (anchor) => { asked = anchor.put(); });
    expect(asked).toBe(false);
    expect(c.state.writes).toBe(0);
    await act(async () => { root?.unmount(); });

    // Nothing of the place is drawn any more (a fold took the rows read): the older hold keeps
    // the row it knows, and where it leaves the box is the place from then on.
    page.reset();
    c = sixRows();
    m = await mount(c);
    await m.draw(() => { c.rows[2]!.remove(); c.rows[3]!.remove(); }, (anchor) => {
      asked = anchor.put();
      if (!asked) { c.box.scrollTop = 1450; anchor.held(); }
    });
    expect(asked).toBe(false);
    expect(c.state.scrollTop).toBe(1450);
    expect(m.put).toEqual([]);
  });

  it('a window step asks too: the line read goes back when rows open above it, but never by a control just pressed', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    let asked: boolean | undefined;
    // Rows opened above (here 300 px into row 0): the line read is back where it was.
    await draw(() => { c.above[0] = 300; }, (a) => { asked = a.put(true); });
    expect(asked).toBe(true);
    expect(put).toEqual([[300, 'commit']]);
    // "Load earlier turns", pressed: the rows open between it and what the reader reads, so the
    // control standing still says nothing. The step keeps its own rows and says the box moved.
    const control = c.lines[2]![4]!;
    control.setAttribute('role', 'button');
    press(control);
    await draw(() => { c.above[3] = 50; }, (a) => {
      asked = a.put(true);
      if (!asked) { a.moved(); c.box.scrollTop = 1850; }
    });
    expect(asked).toBe(false);
    expect(put).toEqual([[300, 'commit']]);
    expect(c.state.scrollTop).toBe(1850);
    // A jump's target is a place for a step: the window steps to draw it.
    anchor().at(c.rows[3]!);
    await draw(() => { c.above[0] = 340; }, (a) => { asked = a.put(true); });
    expect(asked).toBe(true);
    expect(put.at(-1)).toEqual([40, 'commit']);
  });

  it('holds nothing while the reader is not reading (the chat\'s end, a jump), and nothing of then later', async () => {
    const c = sixRows();
    let reading = true;
    const { put, draw } = await mount(c, { reading: () => reading });
    // The place was read; then the reader goes to the chat's end (the box follows it).
    reading = false;
    await draw(() => { c.above[1] = 33; });
    c.above[1] = 40;
    page.resized(c.rows[1]!);
    reading = true;
    await draw();
    expect(put).toEqual([]);
    expect(c.state.writes).toBe(0);
    await draw(() => { c.above[2] = 20; });
    expect(put).toEqual([[20, 'commit']]);
  });

  it('a kept place that landed: what the box shows when its hold ends is the place, with no commit to read it', async () => {
    const c = sixRows();
    let landing = true;
    const { put, anchor } = await mount(c, { reading: () => !landing });
    // The landing's own hold keeps the box meanwhile: nothing of then is this hold's.
    c.above[1] = 40;
    page.resized(c.rows[1]!);
    landing = false;
    anchor().landed();
    // The first thing to grow after it, a row by itself: put back.
    c.above[1] = 70;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[30, 'resize']]);
    expect(c.state.scrollTop).toBe(1530);
  });

  it('the landing\'s own last scroll, heard just before it ended, is none of the reader\'s: what grows right after is put back', async () => {
    const c = sixRows();
    let landing = true;
    const { put, anchor } = await mount(c, { reading: () => !landing });
    // The landing takes the box along with older rows, and the box tells of it a frame later: the landing ends in that frame.
    c.scrollBy(100);
    landing = false;
    anchor().landed();
    // A picture comes in above the line.
    c.above[1] = 70;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[70, 'resize']]);
    // A scroll of the reader's after it is left alone as ever.
    still();
    c.scrollBy(50);
    c.above[1] = 90;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[70, 'resize']]);
  });

  it('the press that ends a landing: the control pressed is the place, as after any press', async () => {
    const c = sixRows();
    let landing = true;
    const { put, draw, anchor } = await mount(c, { reading: () => !landing });
    const control = c.lines[2]![4]!;
    control.setAttribute('role', 'button');
    // One press: this hold hears it first (capture), then the landing's hold, which it ends.
    press(control);
    landing = false;
    anchor().landed();
    // Opened under the control, above the middle line: holding the middle would scroll by 50.
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(1500);
  });

  it('what lies over the box\'s top gets taller (a thread\'s card loads): every row moves down, no row changes size, and the line read goes back', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    const line = c.lines[3]![1]!;
    expect(line.getBoundingClientRect().top).toBe(400);
    // The box's top padding clears it: 332 px more before the first row, told by the box alone.
    c.cover(332);
    expect(line.getBoundingClientRect().top).toBe(732);
    page.resized(c.box);
    expect(line.getBoundingClientRect().top).toBe(400);
    expect(put).toEqual([[332, 'resize']]);
  });

  it('a change of the box\'s own size is not this hold\'s: nothing is written', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    c.state.width = 400;
    c.above[1] = 80;
    page.resized(...c.rows);
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(1500);
  });

  it('rows that got shorter and the browser\'s clamp: the line goes back where it was', async () => {
    // Four rows of 600 (2400), the reader at 1500 of 1600 at most; row 0 then loses two lines.
    const c = chat([0, 1, 2, 3].map(six), 1500);
    const { put } = await mount(c);
    c.lines[0]!.splice(4).forEach((p) => p.remove());
    // The end is now 1400 and the browser brought the box there itself: the line read is 200 px
    // higher in the page and stands 100 px higher in the box. It goes back down by those 100.
    expect(c.box.scrollTop).toBe(1400);
    page.resized(c.rows[0]!);
    expect(put).toEqual([[-100, 'resize']]);
    expect(c.box.scrollTop).toBe(1300);
  });

  it('the clamp told as a scroll before the observer runs (WebKit) is no scroll of the reader', async () => {
    const c = chat([0, 1, 2, 3].map(six), 1500);
    const { put } = await mount(c);
    c.lines[0]!.splice(4).forEach((p) => p.remove());
    c.box.dispatchEvent(new window.Event('scroll'));
    expect(put).toEqual([[-100, 'resize']]);
    page.resized(c.rows[0]!);
    expect(c.box.scrollTop).toBe(1300);
  });

  /** The reader 10 px off the chat's end, a strip over the box. It leaves: the box gets 84 px taller and the browser brings it up to its end. */
  const underStrip = () => { const c = chat([...[0, 1, 2, 3].map(six), ['the last line']], 0); Object.assign(c.state, { edge: 200, view: 600, scrollTop: 1890 }); return c; };
  const stripLeaves = (c: Chat) => { Object.assign(c.state, { edge: 116, view: 684 }); c.state.scrollTop = c.box.scrollTop; };

  it('a strip over the box leaves near the chat\'s end and the browser clamps the taller box: the line stays where it was on the screen', async () => {
    const c = underStrip();
    const { put } = await mount(c);
    const line = c.lines[3]![3]!, was = line.getBoundingClientRect().top;
    stripLeaves(c);
    expect(c.box.scrollTop, 'the browser\'s own clamp').toBe(1816);
    page.resized(c.box);
    expect(put).toEqual([[-10, 'resize']]);
    expect(line.getBoundingClientRect().top).toBe(was);
  });

  it('the same when his own words are drawn at the end in that frame, so the box stands at its end no more', async () => {
    const c = underStrip();
    const { put, draw } = await mount(c);
    const line = c.lines[3]![3]!, was = line.getBoundingClientRect().top;
    await draw(() => { stripLeaves(c); c.above[4] = 140; });
    expect(put).toEqual([[-10, 'commit']]);
    expect(line.getBoundingClientRect().top).toBe(was);
  });

  it('a box that got taller and stands further up than its end then was is another writer\'s: its place stands', async () => {
    const c = underStrip();
    const { put } = await mount(c);
    Object.assign(c.state, { edge: 116, view: 684, scrollTop: 1500 });
    page.resized(c.box);
    expect(put).toEqual([]);
    expect(c.box.scrollTop).toBe(1500);
  });

  it('a reader\'s small scroll up from the box\'s end is no clamp: it is theirs', async () => {
    // The reading pane never follows its end: a reader at the end of it is reading.
    const c = chat([0, 1, 2, 3].map(six), 1600);
    const { put } = await mount(c);
    c.scrollBy(-0.6);
    expect(put).toEqual([]);
    expect(c.box.scrollTop).toBe(1599.4);
  });

  it('after a press on a control, what the press opens under it leaves the control where it is', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    const control = c.lines[2]![4]!;
    control.setAttribute('role', 'button');
    press(control);
    // Opened under the control, above the middle line: holding the middle would scroll by 50.
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(1500);
    // Once the reader scrolls on, the middle is the place again.
    c.box.dispatchEvent(new window.Event('wheel'));
    c.scrollBy(250);
    still();
    await draw(() => { c.above[3] = 80; });
    expect(put).toEqual([[30, 'commit']]);
  });

  it('a pressed control is the place for a moment only: then the middle is, as the box stands', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    const control = c.lines[2]![4]!;
    control.setAttribute('role', 'button');
    press(control);
    expect(pressTimers.length).toBe(1);
    await draw(() => { c.above[3] = 50; });
    pressTimers[0]!();
    // What landed while the control was the place stays: nothing is put back late.
    expect(put).toEqual([]);
    await draw(() => { c.above[3] = 65; });
    expect(put).toEqual([[15, 'commit']]);
  });

  it('a press on plain text, or on a control stuck to an edge, is no place: the middle stays', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    press(c.lines[2]![4]!);
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([[50, 'commit']]);
    const header = c.lines[2]![5]!;
    header.setAttribute('role', 'button');
    header.setAttribute('data-position', 'sticky');
    press(header);
    await draw(() => { c.above[3] = 70; });
    expect(put).toEqual([[50, 'commit'], [20, 'commit']]);
    expect(pressTimers.length).toBe(0);
  });

  it('after a jump to a message, what lands late inside it above the middle leaves it where the jump put it', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    // The jump's own scroll: the target's top is 100 px under the box's top.
    c.scrollBy(200);
    still();
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(1700);
    // What lands above the target is put back, as for any place.
    await draw(() => { c.above[1] = 30; });
    expect(put).toEqual([[30, 'commit']]);
  });

  it('the jump\'s own scroll keeps its target however far it goes and however late its frames come; a key that scrolls lets it go', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    // More than a quarter of a screen in all, the second frame late (a busy page): the target is at the box's top.
    c.scrollBy(150);
    page.clock += 400;
    c.scrollBy(150);
    still();
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    // Typing in a field is no scroll.
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    const key = (on: Element) => { const e = new window.Event('keydown', { bubbles: true }); Object.defineProperty(e, 'key', { value: 'PageUp' }); on.dispatchEvent(e); };
    key(field);
    still();
    await draw(() => { c.above[3] = 60; });
    expect(put).toEqual([]);
    // The reader scrolls on with a key, the focus on the page (no wheel): the middle is the place.
    key(document.body);
    c.scrollBy(-250);
    still();
    await draw(() => { c.above[3] = 80; });
    expect(put).toEqual([[20, 'commit']]);
  });

  it('a jump made while the chat is not reading has its target read on the first frame the chat reads again, with no scroll or commit to tell of it', async () => {
    // In WebKit the window of drawn rows can still be stepping to the target when the jump's one
    // scroll comes. Nothing then tells of the chat reading again, so without a look on each frame
    // a row that grows above the target later moves it by the full growth.
    const c = sixRows();
    let reading = false;
    const { put, anchor } = await mount(c, { reading: () => reading });
    anchor().at(c.rows[3]!);
    page.frame();
    expect(page.frames.size, 'it looks again on the next frame').toBe(1);
    reading = true;
    page.frame();
    expect(page.frames.size, 'read: nothing left looking').toBe(0);
    still();
    // The target is what was read, not the middle line (in row 3, under its top): what lands
    // inside the target's row moves nothing, what lands above it is put back.
    c.above[3] = 50;
    page.resized(c.rows[3]!);
    expect(put).toEqual([]);
    c.above[1] = 120;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[120, 'resize']]);
  });

  it('a jump whose target is never read stops looking a jump\'s time after it was made, whatever scrolls since (a reply streaming at the end scrolls on every word)', async () => {
    const c = sixRows();
    const { anchor } = await mount(c, { reading: () => false });
    anchor().at(c.rows[3]!);
    page.frame();
    expect(page.frames.size, 'it looks again on the next frame').toBe(1);
    // A scroll renews the jump's own time, never the look's.
    page.clock += JUMP_MS - 1000;
    c.box.dispatchEvent(new window.Event('scroll'));
    page.frame();
    expect(page.frames.size, 'still inside the time').toBe(1);
    page.clock += 2000;
    page.frame();
    expect(page.frames.size, 'past the time: nothing left looking').toBe(0);
    c.box.dispatchEvent(new window.Event('scroll'));
    expect(page.frames.size, 'a later scroll starts no new look').toBe(0);
  });

  it('a jump that ends with its target never read stops looking for it', async () => {
    const c = sixRows();
    let reading = false;
    const { anchor } = await mount(c, { reading: () => reading });
    anchor().at(c.rows[3]!);
    page.frame();
    expect(page.frames.size).toBe(1);
    jumpTimers.at(-1)!();
    reading = true;
    page.frame();
    expect(page.frames.size).toBe(0);
  });

  it('a window step keeps a jump\'s target (it steps to draw it); a wheel lets it go at once', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    await draw(() => { c.above[0] = 40; }, (a) => a.moved());
    expect(put).toEqual([]);
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    c.box.dispatchEvent(new window.Event('wheel'));
    still();
    await draw(() => { c.above[3] = 70; });
    expect(put).toEqual([[20, 'commit']]);
  });

  it('a press on the box\'s scrollbar lets go of a jump\'s target; one on its padding does not', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    const pressAt = (x: number) => { const e = new window.Event('pointerdown', { bubbles: true }); Object.defineProperty(e, 'clientX', { value: x }); c.box.dispatchEvent(e); };
    // The box is 500 px wide: 20 px in from its left edge is its padding.
    pressAt(20);
    still();
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    pressAt(505);
    still();
    await draw(() => { c.above[3] = 80; });
    expect(put).toEqual([[30, 'commit']]);
  });

  it('a press on the box\'s horizontal scrollbar, at its foot, lets go of a jump\'s target too (utils/scrollbar-press.ts: the side and the foot)', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    const pressAt = (x: number, y: number) => {
      const e = new window.Event('pointerdown', { bubbles: true });
      Object.defineProperty(e, 'clientX', { value: x });
      Object.defineProperty(e, 'clientY', { value: y });
      c.box.dispatchEvent(e);
    };
    // 20 px in from the left, inside the box's height: its padding.
    pressAt(20, c.state.view - 10);
    still();
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    // The same 20 px in, past its client height: the scrollbar along its foot.
    pressAt(20, c.state.view + 5);
    still();
    await draw(() => { c.above[3] = 80; });
    expect(put).toEqual([[30, 'commit']]);
  });

  it('a jump\'s target taller than the box, its top above the view: the middle line is held, as with no jump', async () => {
    // Row 1 is 1200 px tall in a box of 800, centred: its top is 200 px above the view.
    const c = chat([six(0), [...six(1), ...six(7)], six(2), six(3)], 800);
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[1]!);
    // Late lines land under its top, above the view: the lines in view stay where they are.
    await draw(() => { c.above[1] = 50; });
    expect(put).toEqual([[50, 'commit']]);
    expect(c.state.scrollTop).toBe(850);
  });

  it('a jump\'s target is the place for a while after the box last scrolled, then the middle is', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    expect(jumpTimers.length).toBe(1);
    // The jump's scroll: its time runs from the last scroll event.
    c.scrollBy(200);
    expect(jumpTimers.length).toBe(2);
    still();
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    jumpTimers[1]!();
    await draw(() => { c.above[3] = 65; });
    expect(put).toEqual([[15, 'commit']]);
  });

  it('Back from a jump lets go of its target', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    anchor().at(null);
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([[50, 'commit']]);
  });

  it('a jump\'s target drawn again as another element is the row that wears its id', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    anchor().at(c.rows[3]!);
    c.redrawRow(3);
    // The place is read again (a window step): the target is the new element.
    await draw(() => {}, (a) => a.moved());
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
  });

  it('a jump\'s target that is the message in its row (hidden lines land above its words, inside the row) is found again as the chat says', async () => {
    const c = sixRows();
    const { put, draw, anchor } = await mount(c);
    // The target: row 2's last line, at 200; the middle line is in row 3.
    anchor().at(c.lines[2]![5]!, () => c.lines[2]![5]!);
    drawAgain(c, 2);
    await draw(() => {}, (a) => a.moved());
    // What lands between the target and the middle moves nothing: the target is still the place.
    await draw(() => { c.above[3] = 50; });
    expect(put).toEqual([]);
    // What lands above the target, inside its row, moves it: it goes back.
    await draw(() => { c.above[2] = 35; });
    expect(put).toEqual([[35, 'commit']]);
  });

  it('a line drawn again on every word of a reply keeps the place, with no search of the chat and no new read of it', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c);
    const searched = vi.spyOn(c.box, 'querySelectorAll');
    const styled = vi.spyOn(globalThis, 'getComputedStyle');
    await draw(() => drawAgain(c, 3));
    await draw(() => drawAgain(c, 3));
    expect(put).toEqual([]);
    expect(searched).not.toHaveBeenCalled();
    // Reading a place asks every element it walks how it is laid out: keeping one asks nothing.
    expect(styled).not.toHaveBeenCalled();
    await draw(() => { drawAgain(c, 3); c.above[1] = 25; });
    expect(put).toEqual([[25, 'commit']]);
    expect(c.state.scrollTop).toBe(1525);
  });

  it('a row added later is watched too, a wrapper with no box by its children, and none of them once it left', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    const wrapper = noBox();
    c.box.insertBefore(wrapper, c.rows[1]!);
    wrapper.appendChild(c.rows[1]!);
    // Told apart by its class: a style asked right after the commit has the browser work out all
    // the commit changed (2026-12-14, WebKit, Org > Home: one forced layout per row added).
    const styled = vi.spyOn(globalThis, 'getComputedStyle');
    page.changed(c.box, [wrapper], [c.rows[1]!]);
    expect(styled).not.toHaveBeenCalled();
    expect(page.watched(wrapper)).toBe(false);
    expect(page.watched(c.rows[1]!)).toBe(true);
    c.above[1] = 45;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[45, 'resize']]);
    // The live row ends: its wrapper leaves with what was in it, and nothing of it stays watched.
    wrapper.remove();
    page.changed(c.box, [], [wrapper]);
    expect(page.watched(c.rows[1]!)).toBe(false);
  });

  it('a live row\'s wrapper added empty is a wrapper too: the row drawn into it later is watched', async () => {
    const c = sixRows();
    const { put } = await mount(c);
    const wrapper = noBox();
    c.box.insertBefore(wrapper, c.rows[1]!);
    page.changed(c.box, [wrapper]);
    expect(page.watched(wrapper)).toBe(false);
    c.rows[1]!.remove();
    page.changed(c.box, [], [c.rows[1]!]);
    wrapper.appendChild(c.rows[1]!);
    page.changed(wrapper, [c.rows[1]!]);
    expect(page.watched(c.rows[1]!)).toBe(true);
    c.above[1] = 45;
    page.resized(c.rows[1]!);
    expect(put).toEqual([[45, 'resize']]);
  });

  it('rows the layer release has out come back before a commit is measured; a row that only changed size does not end its pass', async () => {
    // 20 rows of 600 px, the reader at 6000: rows 0 and 1 are far above the view and out for a frame.
    const c = chat(Array.from({ length: 20 }, (_r, i) => six(i)), 6000);
    const { put, draw } = await mount(c);
    const releaseFrames: Array<() => void> = [];
    const clock: FrameClock = { request: (cb) => releaseFrames.push(cb), cancel: () => {} };
    releaseRows(c.box, [c.rows[0]!, c.rows[1]!], () => false, undefined, clock, 2);
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(true);
    // The release's own change of those rows tells the observer (here one is kept a hair off its
    // height, as a rounded one would be): that is the pass's doing, nothing is written for it.
    const pinned = c.rows[0]!.getAttribute('style')!;
    c.rows[0]!.setAttribute('style', pinned.replace(/--layer-release-h:\s*[\d.]+px/, '--layer-release-h: 599px'));
    page.resized(c.rows[0]!, c.rows[1]!);
    expect(put).toEqual([]);
    c.rows[0]!.setAttribute('style', pinned);
    // A row under the reader that grew by itself: nothing to put back, and the pass goes on.
    c.above[15] = 30;
    page.resized(c.rows[15]!);
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(true);
    expect(put).toEqual([]);
    // Hidden lines are drawn into the rows that are out: they keep the height they went out with.
    await draw(() => { c.above[0] = 64; c.above[1] = 64; });
    expect(c.rows[0]!.hasAttribute(RELEASE)).toBe(false);
    expect(put).toEqual([[128, 'commit']]);
    expect(c.state.scrollTop).toBe(6128);
    for (const cb of releaseFrames.splice(0)) cb();
    expect(c.state.scrollTop).toBe(6128);
  });

  it('a page that shows again has its place read again: what grew while it was away is not put back', async () => {
    const c = sixRows();
    let here = true;
    let tell: (now: boolean) => void = () => {};
    const shown = { get shown() { return here; }, watch: (cb: (now: boolean) => void) => { tell = cb; return () => {}; } };
    const { put } = await mount(c, { reading: () => here, shown });
    here = false;
    c.above[1] = 90;
    here = true;
    tell(true);
    c.above[2] = 15;
    page.resized(c.rows[2]!);
    expect(put).toEqual([[15, 'resize']]);
  });

  it('another chat in the same box starts from its own place: the old one is gone before its first commit settles', async () => {
    const c = sixRows();
    const { put, draw, chatId } = await mount(c);
    chatId.now = 'd';
    // The rows are another chat's now; some wear the ids the old chat had (a session carried on).
    await draw(() => { c.above[1] = 50; });
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(1500);
    await draw(() => { c.above[1] = 60; });
    expect(put).toEqual([[10, 'commit']]);
  });

  it('nothing is left watching or waiting once the box goes', async () => {
    const c = sixRows();
    let reads = 0;
    await mount(c, { reading: () => { reads++; return true; } });
    const control = c.lines[2]![4]!;
    control.setAttribute('role', 'button');
    press(control);
    c.above[1] = 120;
    page.resized(c.rows[1]!);
    expect(page.frames.size).toBe(1);
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    await act(async () => { root!.unmount(); });
    root = undefined;
    expect(page.frames.size).toBe(0);
    expect(page.sizeObservers.every((o) => o.targets.size === 0)).toBe(true);
    expect(page.rowObservers.every((o) => o.targets.size === 0)).toBe(true);
    expect(cleared).toHaveBeenCalled();
    const before = reads;
    c.scrollBy(50);
    press(control);
    c.box.dispatchEvent(new window.Event('wheel'));
    expect(reads).toBe(before);
  });

  it('off: nothing is read, watched or written', async () => {
    const c = sixRows();
    const { put, draw } = await mount(c, { on: false });
    let asked: boolean | undefined;
    await draw(() => { c.above[1] = 33; }, (anchor) => { asked = anchor.put(); });
    expect(page.sizeObservers.length).toBe(0);
    expect(put).toEqual([]);
    expect(c.state.writes).toBe(0);
    // The holds that keep a row of their own are told no: they keep it, as with no experiment.
    expect(asked).toBe(false);
  });
});
