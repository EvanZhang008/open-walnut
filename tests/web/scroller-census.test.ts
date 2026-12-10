/**
 * The boxes the reader scrolls by wheel (web/src/utils/wheel-scrolled.ts) and the scroller census
 * (web/src/utils/scroller-census.ts), the diagnostic that says which of them stop being scroll boxes.
 *
 * Why: in the macOS app, WebKit gives a box's scrolling-tree node a scroll-end timer on the first
 * wheel scroll, and the timer's callback holds the node; when the box goes (removed, hidden, or its
 * content fits) WebKit only stops the timer, so the node stays with the box's layers until the app
 * quits (2026-12-10: 10 -> 95 nodes and 10 -> 47 timers in 12 hours of his use). A box the page
 * scrolled itself has no timer and leaves nothing. So these count only wheel scrolls.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';

const logged: Array<{ tag: string; msg: string; data: Record<string, unknown> }> = [];
vi.mock('@/utils/log', () => ({
  log: {
    debug: () => {}, warn: () => {}, error: () => {},
    info: (tag: string, msg: string, data: Record<string, unknown>) => { logged.push({ tag, msg, data }); },
  },
}));

type WheelScrolled = typeof import('../../web/src/utils/wheel-scrolled');
type Census = typeof import('../../web/src/utils/scroller-census');
let ws: WheelScrolled;
let census: Census;

const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

interface Box { el: HTMLElement; style: { visibility: string; overflowX: string; overflowY: string }; size: { sh: number; ch: number; rects: number } }

/** A fake window: its own listeners (so a test sets each event's target), timers by hand, styles per box. */
function fakeWindow() {
  const handlers = new Map<string, Array<(e: Event) => void>>();
  const styles = new Map<Element, Box['style']>();
  const intervals: Array<{ id: number; fn: () => void; ms: number }> = [];
  let ids = 0;
  const win = {
    location: { pathname: '/' },
    document: { visibilityState: 'visible' },
    addEventListener: (type: string, fn: (e: Event) => void) => { handlers.set(type, [...(handlers.get(type) ?? []), fn]); },
    removeEventListener: (type: string, fn: (e: Event) => void) => { handlers.set(type, (handlers.get(type) ?? []).filter((f) => f !== fn)); },
    getComputedStyle: (el: Element) => styles.get(el) ?? { visibility: 'visible', overflowX: 'visible', overflowY: 'visible' },
    setInterval: (fn: () => void, ms: number) => { intervals.push({ id: ++ids, fn, ms }); return ids; },
    clearInterval: (id: number) => { const i = intervals.findIndex((t) => t.id === id); if (i >= 0) intervals.splice(i, 1); },
  };
  const fire = (type: string, target: EventTarget, extra: Record<string, unknown> = {}) => { for (const fn of handlers.get(type) ?? []) fn({ type, target, ...extra } as unknown as Event); };
  const tick = (ms: number) => { for (const t of [...intervals]) if (t.ms === ms) t.fn(); };
  return { win: win as unknown as Window, fire, tick, styles, handlers, intervals };
}

/** A scroll box in the page: 600 px of content in a 200 px box, overflow-y auto. */
function box(f: ReturnType<typeof fakeWindow>, className: string, parent: HTMLElement = document.body): Box {
  const el = document.createElement('div');
  el.className = className;
  const inner = document.createElement('p');
  el.appendChild(inner);
  parent.appendChild(el);
  const style = { visibility: 'visible', overflowX: 'hidden', overflowY: 'auto' };
  const size = { sh: 600, ch: 200, rects: 1 };
  f.styles.set(el, style);
  Object.defineProperty(el, 'scrollHeight', { get: () => size.sh });
  Object.defineProperty(el, 'clientHeight', { get: () => size.ch });
  Object.defineProperty(el, 'scrollWidth', { get: () => 300 });
  Object.defineProperty(el, 'clientWidth', { get: () => 300 });
  el.getClientRects = () => Array.from({ length: size.rects }) as unknown as DOMRectList;
  return { el, style, size };
}

/** The reader turns the wheel over the box and it scrolls (a trackpad's delta unless `wheelDeltaY` says a mouse's notch). */
function wheelScroll(f: ReturnType<typeof fakeWindow>, b: Box, wheelDeltaY = -37) {
  f.fire('wheel', b.el.firstChild as Element, { wheelDeltaY });
  f.fire('scroll', b.el);
}

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
  Object.assign(globalThis, { window: dom.window, document: dom.document, Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement });
  ws = await import('../../web/src/utils/wheel-scrolled');
  census = await import('../../web/src/utils/scroller-census');
});
let stop: (() => void) | null = null;
beforeEach(() => { document.body.innerHTML = ''; logged.length = 0; ws.resetWheelScrollsForTest(); });
afterEach(() => { stop?.(); stop = null; vi.useRealTimers(); });

describe('wheel-scrolled boxes', () => {
  it('marks a box the wheel scrolled, and every element holding it, and nothing else', () => {
    const f = fakeWindow();
    ws.watchWheelScrolls(f.win);
    const row = document.createElement('div');
    document.body.appendChild(row);
    const tool = box(f, 'chat-tool-block-result', row);
    const other = box(f, 'chat-thinking-content');
    wheelScroll(f, tool);
    expect(ws.wasWheelScrolled(tool.el)).toBe(true);
    expect(ws.holdsWheelScrolled(row)).toBe(true);
    expect(ws.holdsWheelScrolled(document.body)).toBe(true);
    expect(ws.wasWheelScrolled(other.el)).toBe(false);
    expect(ws.holdsWheelScrolled(other.el)).toBe(false);
  });

  it('a scroll the page wrote itself (no wheel just before, or a wheel aimed elsewhere) marks nothing', () => {
    vi.useFakeTimers();
    const f = fakeWindow();
    ws.watchWheelScrolls(f.win);
    const a = box(f, 'a');
    const b = box(f, 'b');
    f.fire('scroll', a.el); // no wheel at all
    f.fire('wheel', b.el.firstChild as Element);
    f.fire('scroll', a.el); // the wheel was over another box
    expect(ws.wasWheelScrolled(a.el)).toBe(false);
    f.fire('wheel', a.el.firstChild as Element);
    vi.advanceTimersByTime(ws.WHEEL_MS + 50);
    f.fire('scroll', a.el); // too long after the wheel: a scroll the page wrote
    expect(ws.wasWheelScrolled(a.el)).toBe(false);
  });

  it('never counts the page\'s own scroll (the document\'s root scroller)', () => {
    const f = fakeWindow();
    ws.watchWheelScrolls(f.win);
    const heard: Element[] = [];
    ws.onWheelScrolled((b) => heard.push(b));
    f.fire('wheel', document.body);
    f.fire('scroll', document);
    expect(heard).toEqual([]);
  });

  it('reads where the boxes are now: a box moved into another row counts for that row', () => {
    const f = fakeWindow();
    ws.watchWheelScrolls(f.win);
    const rowA = document.createElement('div');
    const rowB = document.createElement('div');
    document.body.append(rowA, rowB);
    const b = box(f, 'chat-tool-block-result', rowA);
    wheelScroll(f, b);
    expect([ws.holdsWheelScrolled(rowA), ws.holdsWheelScrolled(rowB)]).toEqual([true, false]);
    rowB.appendChild(b.el);
    expect([ws.holdsWheelScrolled(rowA), ws.holdsWheelScrolled(rowB)]).toEqual([false, true]);
    b.el.remove();
    expect(ws.holdsWheelScrolled(document.body)).toBe(false);
  });

  it('tells a mouse wheel\'s notch (a whole number of 120s) from a trackpad\'s delta', () => {
    expect(ws.looksDiscrete({ wheelDeltaY: -120 })).toBe(true);
    expect(ws.looksDiscrete({ wheelDeltaY: 360 })).toBe(true);
    expect(ws.looksDiscrete({ wheelDeltaY: 0, wheelDeltaX: 240 })).toBe(true);
    expect(ws.looksDiscrete({ wheelDeltaY: -37 })).toBe(false);
    expect(ws.looksDiscrete({})).toBe(false);
  });

  it('installs one passive capture listener per event, once', () => {
    const f = fakeWindow();
    ws.watchWheelScrolls(f.win);
    ws.watchWheelScrolls(f.win);
    expect(f.handlers.get('wheel')?.length).toBe(1);
    expect(f.handlers.get('scroll')?.length).toBe(1);
  });
});

describe('scroller census', () => {
  it('is off by default, everywhere but the Mac app with the experiment on', () => {
    expect(census.censusWanted(false, SAFARI_MAC, 0)).toBe(false);
    expect(census.censusWanted(true, SAFARI_MAC, 0)).toBe(true);
    expect(census.censusWanted(true, CHROME_MAC, 0)).toBe(false);
    expect(census.censusWanted(true, SAFARI_MAC, 5)).toBe(false); // an iPad
  });

  it('a localStorage switch turns it on anywhere, or off everywhere', () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null } });
    try {
      store.set(census.CENSUS_KEY, '1');
      expect(census.censusWanted(false, CHROME_MAC, 0)).toBe(true);
      store.set(census.CENSUS_KEY, '0');
      expect(census.censusWanted(true, SAFARI_MAC, 0)).toBe(false);
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('names a box by its kept name, else its first class, and its page', () => {
    const el = document.createElement('div');
    el.className = 'session-history chat-glass';
    expect(census.scrollerKind(el)).toBe('session-history');
    el.setAttribute('data-kept', 'history');
    expect(census.scrollerKind(el)).toBe('kept:history');
    const home = document.createElement('div');
    home.className = 'main-page-wrapper';
    home.appendChild(el);
    document.body.appendChild(home);
    expect(census.scrollerPlace(el, '/org')).toBe('home');
    const menu = document.createElement('div');
    document.body.appendChild(menu);
    expect(census.scrollerPlace(menu, '/org/main')).toBe('org');
    expect(census.scrollerPlace(menu, '/')).toBe('home');
  });

  it('counts each wheel-scrolled box that is removed, hidden, made invisible, unscrollable or fits, by kind and why', () => {
    const f = fakeWindow();
    stop = census.startScrollerCensus(f.win);
    const removed = box(f, 'chat-tool-block-result');
    const hidden = box(f, 'model-picker-popout');
    const invisible = box(f, 'session-history');
    const flat = box(f, 'todo-panel-list');
    const fits = box(f, 'chat-input-textarea');
    const stays = box(f, 'org-list-scroll');
    const neverWheeled = box(f, 'never-wheeled');
    for (const b of [removed, hidden, invisible, flat, fits, stays]) wheelScroll(f, b);
    f.fire('scroll', neverWheeled.el);
    expect(census.censusReport()).toMatchObject({ wheeledTotal: 6, tracked: 6, lostTotal: 0 });

    removed.el.remove();
    hidden.size.rects = 0;
    invisible.style.visibility = 'hidden';
    flat.style.overflowY = 'visible';
    fits.size.sh = 150;
    neverWheeled.el.remove();
    f.tick(census.CHECK_MS);
    const report = census.censusReport()!;
    expect(report.lostTotal).toBe(5);
    expect(report.tracked).toBe(1);
    expect(String(report.lost).split(',').sort()).toEqual([
      'chat-input-textarea@home:fits=1',
      'chat-tool-block-result@home:removed=1',
      'model-picker-popout@home:hidden=1',
      'session-history@home:invisible=1',
      'todo-panel-list@home:unscrollable=1',
    ]);
  });

  it('reports the boxes a mouse-wheel-like wheel scrolled apart (only those make WebKit\'s timer)', () => {
    const f = fakeWindow();
    stop = census.startScrollerCensus(f.win);
    const pad = box(f, 'todo-panel-list');
    const mouse = box(f, 'session-history');
    wheelScroll(f, pad);
    wheelScroll(f, mouse);
    wheelScroll(f, mouse, -120); // the same box, now by a mouse wheel: counted once, as discrete
    pad.el.remove();
    mouse.el.remove();
    f.tick(census.CHECK_MS);
    expect(census.censusReport()).toMatchObject({ wheeledTotal: 2, wheeledDiscrete: 1, lostTotal: 2, lostDiscrete: 1 });
  });

  it('counts a box again when it comes back and is scrolled again (one more node each time)', () => {
    const f = fakeWindow();
    stop = census.startScrollerCensus(f.win);
    const b = box(f, 'session-history');
    wheelScroll(f, b);
    b.style.visibility = 'hidden';
    f.tick(census.CHECK_MS);
    b.style.visibility = 'visible';
    wheelScroll(f, b);
    wheelScroll(f, b); // the same node scrolled again counts once
    b.style.visibility = 'hidden';
    f.tick(census.CHECK_MS);
    expect(census.censusReport()).toMatchObject({ lost: 'session-history@home:invisible=2', wheeled: 'session-history@home=2', tracked: 0 });
  });

  it('logs one line every report period, only when something changed, and reads nothing while the page is hidden', () => {
    const f = fakeWindow();
    stop = census.startScrollerCensus(f.win);
    expect(logged.map((l) => `${l.tag} ${l.msg}`)).toEqual(['scroller-census on']);
    f.tick(census.REPORT_MS);
    expect(logged).toHaveLength(1); // nothing to say yet
    const b = box(f, 'session-history');
    wheelScroll(f, b);
    b.el.remove();
    (f.win.document as { visibilityState: string }).visibilityState = 'hidden';
    f.tick(census.CHECK_MS);
    expect(census.censusReport()).toMatchObject({ lostTotal: 0, tracked: 1 });
    (f.win.document as { visibilityState: string }).visibilityState = 'visible';
    f.tick(census.CHECK_MS);
    f.tick(census.REPORT_MS);
    expect(logged.at(-1)).toMatchObject({ tag: 'scroller-census', msg: 'scrollers lost', data: { lost: 'session-history@home:removed=1', lostTotal: 1, wheeledTotal: 1, lostDiscrete: 0, tracked: 0, checkMs: census.CHECK_MS } });
    f.tick(census.REPORT_MS);
    expect(logged).toHaveLength(2);
  });

  it('stops whole: its timers go and its line is said once more', () => {
    const f = fakeWindow();
    const s = census.startScrollerCensus(f.win);
    expect(census.startScrollerCensus(f.win)).not.toBe(s); // a second start is a no-op
    expect(f.intervals).toHaveLength(2);
    const b = box(f, 'session-history');
    wheelScroll(f, b);
    s();
    expect(f.intervals).toHaveLength(0);
    expect(logged.at(-1)?.msg).toBe('scrollers lost');
    expect(census.censusReport()).toBeNull();
  });
});
