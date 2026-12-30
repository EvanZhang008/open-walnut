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
import { BOX_CLASSES, QUIET_MS, createScrollLatency, scrollBoxOf } from '../../web/src/utils/scroll-latency';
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
    /** One frame, `gap` ms after the last: its scroll event first (as a browser orders them), then its callbacks. */
    frame: (gap: number, scrolled: Element | null = null) => {
      t += gap;
      if (scrolled) s.onScroll(scrolled);
      const run = [...frames.values()];
      frames.clear();
      for (const cb of run) cb();
    },
    frames: (n: number, gap: number, scrolled: Element | null = null) => { for (let i = 0; i < n; i++) h.frame(gap, scrolled); },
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
    expect(h.samples).toEqual([{ box: 'chat', longest: 120, longFrames: 2, frames: 17, ms: 9 * 16 + 120 + 4 * 16 + 70 }]);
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
    expect(later.samples).toEqual([{ box: 'chat', longest: 16, longFrames: 0, frames: 6, ms: 64 }]);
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

  it('names a box by the nearest known one around it', () => {
    expect(scrollBoxOf(el('<div class="session-history"><pre></pre></div>', 'pre'))).toBe('chat');
    expect(scrollBoxOf(el('<div class="notes-editor-content"><div class="session-history"></div></div>', '.session-history'))).toBe('chat');
    expect(scrollBoxOf(el('<div class="threads-only-view is-narrow"></div>', 'div'))).toBe('threads');
    expect(scrollBoxOf(el('<div class="notes-tree-body"></div>', 'div'))).toBe('notes');
    expect(scrollBoxOf(el('<div class="todo-panel-list"></div>', 'div'))).toBe('tasks');
    expect(scrollBoxOf(el('<div class="settings-page"></div>', 'div'))).toBe('other');
  });

  it('every class it tells a box by is one the app still draws', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const files = execFileSync('git', ['ls-files', 'web/src'], { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.tsx'));
    const drawn = files.map((f) => readFileSync(path.join(root, f), 'utf8')).join('\n');
    for (const cls of Object.values(BOX_CLASSES).flat()) expect(drawn, `${cls}: renamed? follow it in scroll-latency.ts`).toMatch(new RegExp(`className=[^\\n]*[\`"' ]${cls}[\`"' $]`));
  });
});

describe('on the page', () => {
  let fire: (type: string, target: EventTarget) => void;
  let recorded: ScrollSample[];
  let box: Element;
  let elsewhere: Element;

  beforeAll(async () => {
    const dom = parseHTML('<!DOCTYPE html><html><body><div class="session-history"><p></p></div><div class="todo-panel-list"></div></body></html>');
    const handlers = new Map<string, Array<{ fn: (e: Event) => void; options: unknown }>>();
    // A window of its own that keeps each listener with its options (linkedom's hands `addEventListener` to the document).
    const win = {
      location: { pathname: '/', href: 'http://localhost/' },
      addEventListener: (type: string, fn: (e: Event) => void, options: unknown) => { handlers.set(type, [...(handlers.get(type) ?? []), { fn, options }]); },
      removeEventListener: () => {},
    };
    Object.defineProperty(dom.document, 'visibilityState', { configurable: true, value: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('Element', dom.window.Element);
    // Bun has no frames of its own: one is a (fake) timer here, so the timer count holds it too.
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16));
    vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
    fire = (type, target) => { for (const { fn } of handlers.get(type) ?? []) fn({ type, target } as unknown as Event); };
    box = dom.document.querySelector('.session-history')!;
    elsewhere = dom.document.querySelector('.todo-panel-list')!;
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
  afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('a wheel that scrolls a box is one sample, with nothing left waiting after it', () => {
    vi.advanceTimersByTime(1_000);
    expect(vi.getTimerCount(), 'nothing runs before a scroll').toBe(0);
    for (let i = 0; i < 6; i++) { fire('wheel', box.firstElementChild!); fire('scroll', box); vi.advanceTimersByTime(16); }
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ box: 'chat', longFrames: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the page's own scroll asks for no frame: no wheel before it, or one over another box", () => {
    vi.advanceTimersByTime(5_000);
    fire('scroll', box);
    expect(vi.getTimerCount()).toBe(0);
    fire('wheel', elsewhere);
    fire('scroll', box);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1_000);
    expect(recorded).toEqual([]);
  });
});
