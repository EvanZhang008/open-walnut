/**
 * Every scroll by the reader's wheel, measured (web/src/utils/scroll-latency.ts, the `scroll` budget
 * of src/core/usage-watch/client-budgets.ts): one sample a scroll with its longest frame, its long
 * frames and all of them; nothing asked of the page while it is still; and only numbers and a fixed
 * box name in what leaves the page.
 *
 * The first half drives the record frame by frame on a clock of its own. The second runs the page's
 * own wiring (the wheel and scroll listeners, the frame callbacks) on fake timers, which count every
 * frame callback and timer left waiting.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { BOX_CLASSES, QUIET_MS, START_FRAMES, createScrollLatency, scrollBoxOf } from '../../web/src/utils/scroll-latency';
import { CAP_MS } from '../../web/src/utils/click-latency';
import { WHEEL_MS } from '../../web/src/utils/wheel-scrolled';
import { SCROLL_BOX_TABLE, type Row } from './scroll-boxes';
import { BudgetWindow, SCROLL_BOXES, readBudgetReport, scrollLogFields, type ScrollSample } from '../../src/core/usage-watch/client-budgets';

const el = (html: string, pick: string): Element => parseHTML(`<html><body>${html}</body></html>`).document.querySelector(pick)!;
const CHAT = el('<div class="session-history"></div>', '.session-history');

function harness() {
  let t = 1_000;
  let hidden = false;
  const frames = new Map<number, () => void>();
  let ids = 0;
  let asked = 0;
  const hides = new Set<() => void>();
  const samples: ScrollSample[] = [];
  const s = createScrollLatency({
    now: () => t,
    raf: (cb) => { asked++; const id = ++ids; frames.set(id, cb); return () => { frames.delete(id); }; },
    hidden: () => hidden,
    onHidden: (then) => { hides.add(then); return () => { hides.delete(then); }; },
    record: (sample) => { samples.push(sample); },
  });
  const h = {
    samples,
    asked: () => asked,
    waiting: () => frames.size + hides.size,
    /** The wheel turned over `box` and is handled now; `ago`: how long the page took to get to it. */
    wheel: (box: Element, ago = 0) => { s.onWheel(box, t - ago); },
    /** One frame, `gap` ms after the last: its scroll event first (as a browser orders them), then its callbacks. */
    draw: (gap: number, scrolled: Element | null = null) => {
      t += gap;
      if (scrolled) s.onScroll(scrolled);
      const run = [...frames.values()];
      frames.clear();
      for (const cb of run) cb();
    },
    /** A frame of a scroll by the wheel: the wheel, then the frame that scrolls. No box: a frame with neither. */
    frame: (gap: number, scrolled: Element | null = null) => { if (scrolled) h.wheel(scrolled); h.draw(gap, scrolled); },
    frames: (n: number, gap: number, scrolled: Element | null = null) => { for (let i = 0; i < n; i++) h.frame(gap, scrolled); },
    rest: (ms: number) => { t += ms; },
    hide: () => { hidden = true; for (const then of [...hides]) then(); },
    show: () => { hidden = false; },
  };
  return h;
}

describe('one scroll', () => {
  it('is one sample: its longest frame, its long frames, all of them, and how long it went on', () => {
    const h = harness();
    h.frame(16, CHAT);
    h.frames(9, 16, CHAT);
    h.frame(120, CHAT);
    h.frames(4, 16, CHAT);
    h.frame(70, CHAT);
    expect(h.samples).toEqual([]);
    h.frames(20, 16);
    // 16 frames with a scroll event, and the one after the last, which drew it.
    expect(h.samples).toEqual([{ box: 'chat', longest: 120, longFrames: 2, frames: 17, ms: 10 * 16 + 120 + 4 * 16 + 70 }]);
  });

  it('leaves no frame callback and no listener once it is over', () => {
    const h = harness();
    h.frames(5, 16, CHAT);
    expect(h.waiting()).toBeGreaterThan(0);
    h.frames(20, 16);
    expect(h.samples).toHaveLength(1);
    expect(h.waiting()).toBe(0);
    const asked = h.asked();
    h.frames(50, 16);
    expect(h.asked()).toBe(asked);
  });

  it('a pause shorter than the quiet is still the same scroll; a longer one starts another', () => {
    const h = harness();
    h.frames(5, 16, CHAT);
    h.frames(Math.floor(QUIET_MS / 16) - 1, 16);
    h.frames(5, 16, CHAT);
    h.frames(20, 16);
    expect(h.samples.map((s) => s.frames)).toEqual([5 + 8 + 5 + 1]);
    h.frames(5, 16, CHAT);
    h.frames(20, 16);
    expect(h.samples).toHaveLength(2);
  });

  it('a frame longer than the quiet does not end it there: the scroll events it held back come with the next', () => {
    const h = harness();
    h.frames(5, 16, CHAT);
    h.frame(16);
    h.frame(400, CHAT);
    h.frames(5, 16, CHAT);
    h.frames(20, 16);
    expect(h.samples).toHaveLength(1);
    expect(h.samples[0]).toMatchObject({ longest: 400, longFrames: 1 });
  });

  it('nor when they come one frame later still', () => {
    const h = harness();
    h.frames(5, 16, CHAT);
    h.frame(16);
    h.frame(400);
    h.frames(5, 16, CHAT);
    h.frames(20, 16);
    expect(h.samples).toHaveLength(1);
    expect(h.samples[0]).toMatchObject({ longest: 400, longFrames: 1 });
  });

  it('the frame that draws the last scroll event counts; what the page does after it does not', () => {
    const slowDraw = harness();
    slowDraw.frames(5, 16, CHAT);
    slowDraw.frame(300);
    slowDraw.frames(20, 16);
    expect(slowDraw.samples[0]).toMatchObject({ longest: 300, longFrames: 1 });
    const later = harness();
    later.frames(5, 16, CHAT);
    later.frame(16);
    later.frame(300);
    later.frames(20, 16);
    expect(later.samples).toEqual([{ box: 'chat', longest: 16, longFrames: 0, frames: 6, ms: 80 }]);
  });

  it('the rest before a scroll is no part of it, the first of the page or a later one', () => {
    const h = harness();
    for (let i = 0; i < 2; i++) {
      h.rest(9_000);
      h.frames(5, 16, CHAT);
      h.frames(20, 16);
    }
    expect(h.samples).toEqual(Array(2).fill({ box: 'chat', longest: 16, longFrames: 0, frames: 6, ms: 80 }));
  });

  it('a page held before the first scroll event is part of it: before the wheel is handled, and after', () => {
    const before = harness();
    before.wheel(CHAT, 300);
    before.draw(16, CHAT);
    before.frames(20, 16);
    expect(before.samples[0]).toMatchObject({ longest: 316, longFrames: 1 });
    // Longer than WHEEL_MS with no frame drawn: the scroll event is still the wheel's.
    const after = harness();
    after.wheel(CHAT);
    after.draw(WHEEL_MS + 200, CHAT);
    after.frames(20, 16);
    expect(after.samples[0]).toMatchObject({ longest: WHEEL_MS + 200, longFrames: 1 });
  });

  it('a gap no page work makes (a sleeping machine) drops it, as it does a click', () => {
    const h = harness();
    h.frames(5, 16, CHAT);
    h.frame(CAP_MS + 1, CHAT);
    expect(h.waiting()).toBe(0);
    h.rest(1_000);
    h.frames(3, 16, CHAT);
    h.frame(CAP_MS, CHAT);
    h.frames(20, 16);
    expect(h.samples.map((s) => s.longest)).toEqual([CAP_MS]);
  });

  it('a wheel that scrolls nothing is no scroll and soon asks for no more frames', () => {
    const h = harness();
    h.wheel(CHAT);
    h.frames(START_FRAMES, 16);
    expect(h.waiting()).toBe(0);
    h.frames(20, 16);
    expect([h.samples, h.asked()]).toEqual([[], START_FRAMES]);
  });

  it("the page's own scroll is not the reader's: no wheel, one over another box, or one long before", () => {
    const h = harness();
    const list = el('<div class="home-navigation-scroll"></div>', 'div');
    for (let i = 0; i < 20; i++) h.draw(16, CHAT);
    h.wheel(list);
    for (let i = 0; i < 20; i++) h.draw(16, CHAT);
    expect(h.samples).toEqual([]);
    // A chat that follows a streamed answer goes on scrolling itself: the reader's scroll ends all the same.
    h.wheel(CHAT);
    for (let i = 0; i < 100; i++) h.draw(16, CHAT);
    expect(h.samples).toHaveLength(1);
    expect(h.samples[0]!.ms).toBeLessThanOrEqual(WHEEL_MS + 16); // wall-clock-ok: the harness's own clock, which the test moves 16 ms a frame; no real clock is read
  });

  it('a wheel over another box starts a scroll of its own at once', () => {
    const h = harness();
    const list = el('<div class="home-navigation-scroll"></div>', 'div');
    h.frames(5, 16, CHAT);
    h.frames(5, 90, list);
    h.frames(20, 16);
    expect(h.samples.map((s) => [s.box, s.longest, s.longFrames])).toEqual([['chat', 16, 0], ['tasks', 90, 5]]);
  });

  it('a page that stays slow after it does not keep it open', () => {
    const h = harness();
    h.frames(3, 16, CHAT);
    h.frames(6, 80);
    expect(h.samples).toHaveLength(1);
    expect(h.waiting()).toBe(0);
  });
});

describe('a hidden page', () => {
  it('one hidden during the scroll drops it and lets its frame callback go', () => {
    const h = harness();
    h.frames(5, 16, CHAT);
    h.hide();
    expect(h.waiting()).toBe(0);
    h.show();
    h.frames(30, 16);
    expect(h.samples).toEqual([]);
    h.frames(3, 16, CHAT);
    h.frames(20, 16);
    expect(h.samples, 'the next scroll is measured').toHaveLength(1);
  });

  it('a scroll in a hidden page is not measured', () => {
    const h = harness();
    h.hide();
    h.frames(5, 16, CHAT);
    expect([h.asked(), h.waiting()]).toEqual([0, 0]);
  });
});

describe('what leaves the page', () => {
  it('is numbers and a fixed box name, nothing of what was scrolled', () => {
    const h = harness();
    const named = el('<div class="session-threads-body" id="secret-id" data-session-id="secret-session" title="secret title">secret words</div>', 'div');
    h.frames(3, 16, named);
    h.frames(20, 16);
    const sample = h.samples[0]!;
    // A field that is not a number has to be one of the fixed names: no text, id or path may join.
    for (const [field, value] of Object.entries(sample)) {
      if (field === 'box') expect(SCROLL_BOXES).toContain(value);
      else expect(typeof value, `${field} is a number`).toBe('number');
    }
    const w = new BudgetWindow(0);
    w.addScroll(sample);
    const report = w.take(60_000)!;
    expect(JSON.stringify(report)).not.toContain('secret');
    for (const stats of Object.values(report.scrolls!)) for (const [field, value] of Object.entries(stats)) expect(typeof value, field).toBe('number');
    expect(Object.keys(scrollLogFields(readBudgetReport(report)!)!)).toEqual(['threads']);
  });

});

/** The box of a row as the app nests it; the element that scrolls. */
function drawn(row: Row): Element {
  const around = row.around ?? [];
  const own = `${row.cls}${row.also ? ` ${row.also}` : ''}`;
  return el(`${around.map((c) => `<div class="${c}">`).join('')}<div class="${own}" id="it"></div>${'</div>'.repeat(around.length)}`, '#it');
}

describe('which box is which', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const sources = execFileSync('git', ['ls-files', 'web/src'], { cwd: root, encoding: 'utf8' }).split('\n');
  const read = (f: string) => readFileSync(path.join(root, f), 'utf8');

  /** The classes the parts of the app the table is about name their boxes with. */
  const OURS = /^(?:home-navigation|home-board|todo-p|board-kanban|kanban-lane|tp-|ext-tasks|threads-|session-threads|session-history|chat-panel|top-thread|top-row|topic-|org-(?:rail|list|detail|task|thread)|notes-(?:tree|editor|popup)|global-notes|settings-|thread-card|thread-drawer)/;

  /** `text` at its commas, none inside brackets. */
  function parts(text: string): string[] {
    const out = [''];
    let depth = 0;
    for (const ch of text) {
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']') depth--;
      if (ch === ',' && depth === 0) out.push('');
      else out[out.length - 1] += ch;
    }
    return out;
  }

  /**
   * Every element of those parts the style sheets make a vertical scroller, by the classes of the
   * rule's last compound. A `:is(.a, .b)` is a box for each of its arguments; `.a.b` is one box.
   */
  function scrollers(css: string): string[][] {
    const out: string[][] = [];
    const ours = (text: string) => [...text.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!).filter((c) => OURS.test(c));
    for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/overflow(?:-y)?:\s*(?:\w+\s+)?(?:auto|scroll|overlay)\b/.test(body!)) continue;
      for (const selector of parts(selectors!)) {
        // What an element is not, or holds, names no box.
        const said = selector.trim().replace(/:(?:not|has)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');
        const subject = said.split(/\s*[>+~]\s*(?![^(]*\))|\s+(?![^(]*\))/).pop()!;
        const own = subject.replace(/:(?:is|where)\([^()]*\)/g, '');
        const each = [...subject.matchAll(/:(?:is|where)\(([^()]*)\)/g)].flatMap((m) => parts(m[1]!));
        for (const box of each.length ? each.map((one) => own + one) : [own]) if (ours(box).length) out.push(ours(box));
      }
    }
    return out;
  }
  const scrolls = sources.filter((f) => f.endsWith('.css')).flatMap((f) => scrollers(read(f)));
  const listed = new Set(SCROLL_BOX_TABLE.map((r) => r.cls));

  it.each(SCROLL_BOX_TABLE.map((r) => [r.place, r.kind, r] as const))('%s: %s', (_place, kind, row) => {
    expect(scrollBoxOf(drawn(row))).toBe(kind);
  });

  it('a box inside a named one is that one, and a box of no name is other', () => {
    expect(scrollBoxOf(el('<div class="session-history"><pre></pre></div>', 'pre'))).toBe('chat');
    expect(scrollBoxOf(el('<div class="notes-editor-pane"><div class="session-history"></div></div>', '.session-history'))).toBe('chat');
    expect(scrollBoxOf(el('<div class="somewhere"></div>', 'div'))).toBe('other');
  });

  it('every box these parts of the app scroll is in the table', () => {
    const missing = scrolls.filter((classes) => !classes.some((c) => listed.has(c))).map((c) => c.join('.'));
    expect([...new Set(missing)], 'a scrolling box with no kind: add it to tests/web/scroll-boxes.ts, and its class to BOX_CLASSES (web/src/utils/scroll-latency.ts) unless it is other').toEqual([]);
  });

  it('reads each box of a rule: every one of an :is(), whichever stand beside it', () => {
    const boxes = (selector: string, body = 'overflow-y: auto') => scrollers(`${selector} { ${body}; }`);
    expect(boxes('.top-thread-list > .org-thread > :is(.org-thread-summary, .org-thread-new)')).toEqual([['org-thread-summary'], ['org-thread-new']]);
    expect(boxes('.org-rail .tp-a:is([data-x], .is-on), .tp-b:not(.tp-c)')).toEqual([['tp-a'], ['tp-a'], ['tp-b']]);
    expect(boxes('.settings-pane.settings-content', 'overflow: hidden auto')).toEqual([['settings-pane', 'settings-content']]);
    expect(boxes('.tp-a', 'overflow: hidden')).toEqual([]);
  });

  it('every box in the table still scrolls and is still drawn', () => {
    const styled = new Set(scrolls.flat());
    expect([...listed].filter((c) => !styled.has(c)), 'no style sheet makes it scroll: renamed? follow it in tests/web/scroll-boxes.ts').toEqual([]);
    // Every word that starts after a quote or a space, read once: the whole of web/src is long.
    const words = new Set<string>();
    for (const f of sources) if (/\.tsx?$/.test(f) && !f.endsWith('/scroll-latency.ts')) for (const [word] of read(f).matchAll(/(?<=["'`\s])[\w-]+/g)) words.add(word);
    const names = [...SCROLL_BOX_TABLE.filter((r) => !r.builtName).flatMap((r) => [r.cls, r.also, ...(r.around ?? [])]), ...Object.values(BOX_CLASSES).flat()];
    const gone = [...new Set(names)].filter((c) => !!c && !words.has(c));
    expect(gone, 'no component draws it: renamed? follow it in scroll-latency.ts and scroll-boxes.ts').toEqual([]);
  });

  it('every class a box is told by is in the table', () => {
    const used = new Set(SCROLL_BOX_TABLE.flatMap((r) => [r.cls, r.also, ...(r.around ?? [])]));
    expect(Object.values(BOX_CLASSES).flat().filter((c) => !used.has(c))).toEqual([]);
  });
});

describe('on the page', () => {
  let fire: (type: string, target: EventTarget) => void;
  let recorded: ScrollSample[];
  let box: Element;
  let visibility = 'visible';

  beforeAll(async () => {
    const dom = parseHTML('<!DOCTYPE html><html><body><div class="session-history"><p></p></div></body></html>');
    const handlers = new Map<string, Array<{ fn: (e: Event) => void; options: unknown }>>();
    // A window of its own that keeps each listener with its options (linkedom's hands `addEventListener` to the document).
    const win = {
      location: { pathname: '/', href: 'http://localhost/' },
      addEventListener: (type: string, fn: (e: Event) => void, options: unknown) => { handlers.set(type, [...(handlers.get(type) ?? []), { fn, options }]); },
      removeEventListener: () => {},
    };
    Object.defineProperty(dom.document, 'visibilityState', { configurable: true, get: () => visibility });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('Element', dom.window.Element);
    // Bun has no frames of its own: one is a (fake) timer here, so the timer count holds it too.
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16));
    vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
    fire = (type, target) => { for (const { fn } of handlers.get(type) ?? []) fn({ type, target, timeStamp: performance.now() } as unknown as Event); };
    box = dom.document.querySelector('.session-history')!;
    const { clientBudgets } = await import('../../web/src/utils/client-budgets');
    vi.spyOn(clientBudgets(), 'recordScroll').mockImplementation((s) => { recorded.push(s); });
    const { initScrollLatency } = await import('../../web/src/utils/scroll-latency');
    // From before the boot's call on: a frame or a timer it asked for would be counted.
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    initScrollLatency();
    initScrollLatency();
    // At rest: one passive capture listener each for the scroll and the wheel that says whose it is.
    expect([...handlers].map(([type, on]) => [type, on.map((h) => h.options)])).toEqual([
      ['wheel', [{ capture: true, passive: true }]], ['scroll', [{ capture: true, passive: true }]],
    ]);
  });
  beforeEach(() => { recorded = []; });
  /** The wheel turned over the chat for `n` frames. */
  const turn = (n: number) => { for (let i = 0; i < n; i++) { fire('wheel', box.firstElementChild!); fire('scroll', box); vi.advanceTimersByTime(16); } };
  afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('a wheel that scrolls a box is one sample, with nothing left waiting after it', () => {
    vi.advanceTimersByTime(1_000);
    expect(vi.getTimerCount(), 'nothing runs before a scroll').toBe(0);
    turn(6);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ box: 'chat', longFrames: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the page's own scroll asks for no frame", () => {
    vi.advanceTimersByTime(5_000);
    fire('scroll', box);
    fire('scroll', document);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the page hidden in the middle drops the scroll and its frame callback; the next one is measured', () => {
    turn(3);
    expect(vi.getTimerCount()).toBe(1);
    visibility = 'hidden';
    document.dispatchEvent(new (document.defaultView as unknown as typeof globalThis).Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(0);
    turn(3);
    expect(vi.getTimerCount(), 'a wheel in a hidden page').toBe(0);
    visibility = 'visible';
    vi.advanceTimersByTime(1_000);
    expect(recorded).toEqual([]);
    turn(3);
    vi.advanceTimersByTime(1_000);
    expect(recorded).toHaveLength(1);
  });
});
