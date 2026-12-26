/**
 * A hidden box holds the endless animations inside it, and lets each go only when no hidden box
 * holds it any more (web/src/utils/hidden-motion.ts). The browser spec for the user's page is
 * tests/e2e/browser/hidden-animations.spec.ts; this pins the rules it cannot reach one by one: a
 * box inside another, an animation that starts while hidden, one that is gone, one that ends. And out
 * of view (watchMotionInView): what the observer tells, a scroll that outruns it, an element that left.
 *
 * The hold is a mark on the element (HELD_ATTR) that styles/held-motion.css turns into a pause, and
 * never a call of an animation's own pause or play: one that script paused or played was no longer
 * ended by the engine when its rule stopped applying (2026-12-18, Chromium: a chat that stopped
 * kept its glyph's animation running, and carried two when it worked again). The doubles here are
 * animations as the style would have them: paused while their element carries the mark, and they
 * throw when script pauses or plays one. The last cases read the source: no file of web/src writes
 * to an animation the style started (a pause, a play, a seek, a rate: each write there is, is to an
 * animation the script made itself or to a transition, and is listed with why), the rule names the
 * module's mark, every endless animation of the stylesheets sits where that rule reaches it, and no
 * observer that watches every attribute works for the mark (each observer judged for itself). The
 * source is read as code: its comments are taken out by TypeScript's own parser, never by a pass
 * over the text.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HELD_ATTR, OUT_OF_VIEW, exceptMotionMarks, heldMotionCount, heldOutOfView, holdMotion, isMotionMark, resetHiddenMotionForTests, watchMotionInView } from '../../web/src/utils/hidden-motion';
import { scanCss, walk } from './css-scan';
import { stripComments } from './strip-comments';

class FakeAnimation {
  /** Its rule stopped applying: the engine ended it, and the page no longer lists it. */
  gone = false;
  /** Every start time script wrote, with what the animation did then. */
  writes: Array<{ to: number; while: string }> = [];
  private start: number;
  constructor(public effect: { target: FakeElement; getComputedTiming: () => { iterations: number }; getKeyframes: () => object[] }, began = 1_000) { this.start = began; }
  /** As the engine has it: a paused one has none, and one let go has none until its clock starts. */
  get startTime(): number | null { return this.playState === 'running' && !this.waits ? this.start : null; }
  set startTime(to: number | null) { this.writes.push({ to: to!, while: this.playState }); this.start = to!; this.waits = false; }
  /** Paused at some time since it last had a start time. */
  waits = false;
  /** As the style has it: paused while its element carries the mark. */
  get playState(): 'running' | 'paused' | 'idle' {
    return this.gone ? 'idle' : this.effect.target.hasAttribute(HELD_ATTR) ? 'paused' : 'running';
  }
  pause(): void { throw new Error('the hold paused an animation by script'); }
  play(): void { throw new Error('the hold played an animation by script'); }
}

/** The page's document: the hold listens there, in the capture phase, while any box is hidden. */
const listeners = new Map<string, Set<(e: Event) => void>>();
let onPage: FakeAnimation[] = [];
const fakeDocument = {
  body: null as FakeElement | null,
  getAnimations: () => onPage.filter((a) => !a.gone),
  getComputedStyle: (el: FakeElement) => ({ position: 'static', overflowX: 'visible', overflowY: el.scrolls ? 'auto' : 'visible', contain: 'none', willChange: 'auto' }),
  addEventListener: (type: string, fn: (e: Event) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
  removeEventListener: (type: string, fn: (e: Event) => void) => { listeners.get(type)?.delete(fn); },
};
const send = (type: string, target: FakeElement) => { for (const fn of listeners.get(type) ?? []) fn({ type, target } as unknown as Event); };

class FakeElement {
  nodeType = 1;
  ownerDocument = { documentElement: null, defaultView: null };
  children: FakeElement[] = [];
  own: FakeAnimation[] = [];
  parent: FakeElement | null = null;
  isConnected = true;
  private attrs = new Map<string, string>();
  /** Where it stands in the window, top to bottom, for what reads its box. */
  at: [number, number] = [0, 10];
  scrollTop = 0;
  scrollLeft = 0;
  clientWidth = 100;
  /** Whether its style has it scroll. */
  scrolls = false;
  add(child: FakeElement): FakeElement { child.parent = this; this.children.push(child); return child; }
  contains(el: FakeElement): boolean { for (let e: FakeElement | null = el; e; e = e.parent) if (e === this) return true; return false; }
  setAttribute(name: string, value = ''): void { this.attrs.set(name, value); if (name === HELD_ATTR) for (const a of this.own) a.waits = true; }
  get parentElement(): FakeElement | null { return this.parent; }
  /** 4 when `el` comes after it on the page. */
  compareDocumentPosition(el: FakeElement): number {
    let top: FakeElement = this;
    while (top.parent) top = top.parent;
    const all = (e: FakeElement): FakeElement[] => [e, ...e.children.flatMap(all)];
    const order = all(top);
    return order.indexOf(el) > order.indexOf(this) ? 4 : 2;
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  getBoundingClientRect() { return { top: this.at[0], bottom: this.at[1], left: 0, right: 100 }; }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  getAnimations(_opts?: { subtree?: boolean }): FakeAnimation[] { return [...this.own.filter((a) => !a.gone), ...this.children.flatMap((c) => c.getAnimations({ subtree: true }))]; }
  /** An animation starts on this element, and the page hears its start event. It moves what only the main thread can play, unless `moves` says other. */
  start(iterations = Infinity, began = 1_000, moves = 'strokeDashoffset'): FakeAnimation {
    const a = new FakeAnimation({ target: this, getComputedTiming: () => ({ iterations }), getKeyframes: () => [0, 1].map((offset) => ({ offset, computedOffset: offset, easing: 'linear', composite: 'auto', [moves]: `${offset}` })) }, began);
    this.own.push(a);
    onPage.push(a);
    send('animationstart', this);
    return a;
  }
  /** The rule that started `a` stops applying: the engine ends it, and the page hears its cancel event. */
  end(a: FakeAnimation): void {
    a.gone = true;
    send('animationcancel', this);
  }
}

beforeEach(() => { (globalThis as { document?: unknown }).document = fakeDocument; });
afterEach(() => {
  resetHiddenMotionForTests();
  listeners.clear();
  onPage = [];
  delete (globalThis as { document?: unknown }).document;
});

const page = () => {
  const home = new FakeElement();
  const panel = home.add(new FakeElement());
  const glyph = panel.add(new FakeElement());
  const chat = home.add(new FakeElement());
  chat.scrolls = true;
  const dot = chat.add(new FakeElement());
  return { home, panel, glyph, chat, dot };
};
const as = (e: FakeElement) => e as unknown as Element;
const marked = (e: FakeElement) => e.hasAttribute(HELD_ATTR);

describe('a hidden box holds its endless motion', () => {
  it('marks what runs inside it, which the style pauses, and takes the mark off when it shows', () => {
    const { panel, glyph, dot } = page();
    const pulse = glyph.start();
    const outside = dot.start();
    const show = holdMotion(as(panel));
    expect(marked(glyph)).toBe(true);
    expect(pulse.playState).toBe('paused');
    expect(marked(dot)).toBe(false);
    expect(outside.playState).toBe('running');
    show();
    expect(marked(glyph)).toBe(false);
    expect(pulse.playState).toBe('running');
  });

  it('holds one that starts while the box is hidden', () => {
    const { panel, glyph } = page();
    const show = holdMotion(as(panel));
    const pulse = glyph.start();
    expect(pulse.playState).toBe('paused');
    show();
    expect(pulse.playState).toBe('running');
  });

  it('leaves an element whose only animation has an end alone', () => {
    const { panel, glyph } = page();
    const fade = glyph.start(1);
    const show = holdMotion(as(panel));
    expect(marked(glyph)).toBe(false);
    expect(fade.playState).toBe('running');
    show();
  });

  it('keeps holding while another hidden box above still holds it, in either order', () => {
    for (const order of ['home first', 'panel first'] as const) {
      const { home, panel, glyph, dot } = page();
      const pulse = glyph.start();
      const chatDot = dot.start();
      const showPanel = holdMotion(as(panel));
      const showHome = holdMotion(as(home));
      expect(chatDot.playState).toBe('paused');
      if (order === 'home first') {
        showHome();
        expect(pulse.playState, order).toBe('paused');
        expect(chatDot.playState, order).toBe('running');
        showPanel();
      } else {
        showPanel();
        expect(pulse.playState, order).toBe('paused');
        showHome();
      }
      expect(pulse.playState, order).toBe('running');
      expect(chatDot.playState, order).toBe('running');
    }
  });

  it('takes the mark off one that left the page while held, and keeps nothing of it', () => {
    const { panel, glyph } = page();
    glyph.start();
    const show = holdMotion(as(panel));
    glyph.isConnected = false;
    expect(heldMotionCount()).toBe(0);
    expect(marked(glyph)).toBe(false);
    show();
  });

  it('takes the mark off an element whose endless animation ended while the box is still hidden, and stops listening once all show', () => {
    const { panel, glyph } = page();
    const show = holdMotion(as(panel));
    const pulse = glyph.start();
    expect(heldMotionCount()).toBe(1);
    glyph.end(pulse);
    expect(heldMotionCount()).toBe(0);
    expect(marked(glyph)).toBe(false);
    // One with an end that starts on it later, still hidden, runs: nothing holds the element any more.
    const fade = glyph.start(1);
    expect(fade.playState).toBe('running');
    show();
    expect([...listeners.values()].every((set) => set.size === 0)).toBe(true);
  });

  it('keeps the mark while one of two endless animations of an element is left, and holds the next one that starts', () => {
    const { panel, glyph } = page();
    const pulse = glyph.start();
    const spin = glyph.start();
    const show = holdMotion(as(panel));
    glyph.end(pulse);
    expect(marked(glyph)).toBe(true);
    expect(spin.playState).toBe('paused');
    // The task works again while Home is away: its new animation starts on a marked element, paused, and is counted once.
    const again = glyph.start();
    expect(again.playState).toBe('paused');
    expect(heldMotionCount()).toBe(1);
    show();
    expect(spin.playState).toBe('running');
    expect(again.playState).toBe('running');
  });

  it('keeps holding a box until its last hold lets go', () => {
    const { panel, glyph } = page();
    const pulse = glyph.start();
    const first = holdMotion(as(panel));
    const second = holdMotion(as(panel));
    first();
    first();
    expect(pulse.playState).toBe('paused');
    second();
    expect(pulse.playState).toBe('running');
  });
});

/** The observer of sizes: what it watches, and a way to have it tell a change. */
class FakeSizes {
  static made: FakeSizes[] = [];
  watching = new Set<FakeElement>();
  constructor(private tell: (entries: unknown[]) => void) { FakeSizes.made.push(this); }
  /** The ones it watches by their inside, which a scroller's keeper changes in the same delivery (its padding). */
  inside = new Set<FakeElement>();
  observe(el: FakeElement, how?: { box?: string }): void { this.watching.add(el); if (how?.box !== 'border-box') this.inside.add(el); }
  unobserve(el: FakeElement): void { this.watching.delete(el); }
  disconnect(): void { this.watching.clear(); }
  say(...told: Array<[FakeElement, number]>): void { this.tell(told.filter(([el]) => this.watching.has(el)).map(([target, height]) => ({ target, borderBoxSize: [{ inlineSize: 500, blockSize: height }] }))); }
}

/** The view's observer: what it watches, and a way to have it tell where elements are. */
class FakeViewObserver {
  static made: FakeViewObserver[] = [];
  scrollMargin = '';
  watching = new Set<FakeElement>();
  /** Every element it was asked about, in order: one asked again is there twice. */
  asked: FakeElement[] = [];
  constructor(private tell: (entries: unknown[]) => void, readonly options: { rootMargin?: string; scrollMargin?: string }) { FakeViewObserver.made.push(this); }
  observe(el: FakeElement): void { this.watching.add(el); this.asked.push(el); }
  unobserve(el: FakeElement): void { this.watching.delete(el); }
  disconnect(): void { this.watching.clear(); }
  say(isIntersecting: boolean, ...els: FakeElement[]): void { this.tell(els.filter((el) => this.watching.has(el)).map((el) => this.look(el, isIntersecting))); }
  /** What one look at `el` finds, told whenever the test tells it. */
  look(el: FakeElement, isIntersecting: boolean) { return { target: el, isIntersecting, boundingClientRect: { top: el.at[0], left: 0 }, time: performance.now() }; }
  sayLate(...looks: Array<ReturnType<FakeViewObserver['look']>>): void { this.tell(looks); }
  /** Two looks at one element told together, the older first. */
  sayBoth(el: FakeElement, older: boolean, newer: boolean): void { this.tell([older, newer].map((isIntersecting) => this.look(el, isIntersecting))); }
}
Object.defineProperty(FakeViewObserver.prototype, 'scrollMargin', { value: '', writable: true });

describe('endless motion out of view is held', () => {
  let frames: Array<() => void> = [];
  const frame = () => { for (const run of frames.splice(0)) run(); };
  let stop: () => void = () => {};
  /** The observer of what only the main thread can play, and the one of what the compositor can. */
  const view = () => FakeViewObserver.made.at(-1)!;
  const compositedView = () => FakeViewObserver.made.at(-2)!;
  const watching = () => { stop = watchMotionInView(); return view(); };
  /** The observer of sizes, and the one that tells at the end of a frame's callbacks. */
  const sizesOf = () => FakeSizes.made.at(-2)!;
  /** Runs the frames that are asked for until none is, and says how many looked at their end. */
  const looks = () => { let n = 0; while (frames.length > 0 && n < 100) { frame(); if (frameEnd().includes(fakeDocument.body!)) n++; } return n; };
  const frameEnd = () => { const o = FakeSizes.made.at(-1)!; const told = [...o.watching]; o.say(...told.map((el) => [el, 0] as [FakeElement, number])); return told; };

  beforeEach(() => {
    frames = [];
    FakeViewObserver.made = [];
    vi.stubGlobal('IntersectionObserver', FakeViewObserver);
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
    vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
    vi.stubGlobal('window', fakeDocument);
    FakeSizes.made = [];
    vi.stubGlobal('ResizeObserver', FakeSizes);
    vi.stubGlobal('Node', { DOCUMENT_POSITION_FOLLOWING: 4 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('holds what is out of view, never what is in it, and lets it go as soon as it comes in', () => {
    const { glyph, dot } = page();
    const io = watching();
    const pulse = glyph.start();
    const seen = dot.start();
    frame();
    io.say(true, dot);
    io.say(false, glyph);
    expect(pulse.playState).toBe('paused');
    expect(glyph.getAttribute(HELD_ATTR)).toBe(OUT_OF_VIEW);
    expect(heldOutOfView(as(glyph))).toBe(true);
    expect(seen.playState).toBe('running');
    io.say(true, glyph);
    expect(pulse.playState).toBe('running');
    expect(marked(glyph)).toBe(false);
  });

  it('at rest the observer watches only what is held: each one it watches costs at every frame', () => {
    const { glyph, dot } = page();
    const io = watching();
    glyph.start();
    dot.start();
    frame();
    io.say(true, dot);
    io.say(false, glyph);
    expect([...io.watching]).toEqual([glyph]);
    io.say(true, glyph);
    expect(io.watching.size).toBe(0);
  });

  it('one in view is asked about again soon after a scroll, a resize or a new start, once for many of them', () => {
    const { chat, dot, glyph } = page();
    const io = watching();
    const pulse = dot.start();
    frame();
    io.say(true, dot);
    vi.runAllTimers();
    io.say(true, dot);
    for (const sign of [() => send('scroll', chat), () => send('resize', chat), () => { glyph.start(); frame(); io.say(true, glyph); }]) {
      const before = io.asked.length;
      for (let i = 0; i < 5; i++) sign();
      expect(io.watching.has(dot)).toBe(false);
      vi.runAllTimers();
      expect(io.asked.slice(before).filter((el) => el === dot)).toEqual([dot]);
      io.say(true, dot, glyph);
    }
    // It left by a scroll: the answer holds it, and from then on it is watched.
    send('scroll', chat);
    vi.runAllTimers();
    io.say(false, dot);
    expect(pulse.playState).toBe('paused');
    expect(io.watching.has(dot)).toBe(true);
  });

  it('one in view that left the page is let go of at the next look, not kept until some animation starts or ends', () => {
    const { chat, dot } = page();
    const io = watching();
    dot.start();
    frame();
    io.say(true, dot);
    vi.runAllTimers();
    io.say(true, dot);
    dot.isConnected = false;
    const before = io.asked.length;
    send('scroll', chat);
    vi.runAllTimers();
    expect(io.asked.slice(before)).toEqual([]);
    expect(io.watching.size).toBe(0);
  });

  it('what is held is always watched, also when two answers come together', () => {
    const { dot } = page();
    const io = watching();
    const pulse = dot.start();
    frame();
    io.sayBoth(dot, true, false);
    expect(pulse.playState).toBe('paused');
    expect(io.watching.has(dot)).toBe(true);
  });

  it('the observer looks past the edge of the window and of each scroller', () => {
    watching();
    for (const { options } of [view(), compositedView()]) {
      expect(Number.parseInt(options.rootMargin!, 10)).toBeGreaterThan(0);
      expect(options.scrollMargin).toBe(options.rootMargin);
    }
  });

  /** A chat 800 px high with an animation of each kind at the same place, `at` px below its edge. */
  const pair = (at: number) => {
    const { chat, dot } = page();
    const line = chat.add(new FakeElement());
    watching();
    chat.at = [0, 800];
    dot.at = line.at = [800 + at, 810 + at];
    const plays = { dot: dot.start(Infinity, 1_000, 'opacity'), line: line.start(Infinity, 1_000, 'strokeDashoffset') };
    frame();
    /** Each observer tells as it looks: in view is what is nearer than its own margin. */
    const tell = () => { for (const [io, el] of [[compositedView(), dot], [view(), line]] as const) io.say(el.at[0] - 800 < Number.parseInt(io.options.rootMargin!, 10), el); };
    const states = () => ({ dot: plays.dot.playState, line: plays.line.playState });
    return { chat, dot, line, tell, states };
  };

  it('what the compositor can play is held only far out, just inside of where the engine stops drawing ahead; what only the main thread can play is held close to the edge', () => {
    for (const [at, held] of [[500, { dot: 'running', line: 'running' }], [700, { dot: 'running', line: 'paused' }], [3_400, { dot: 'running', line: 'paused' }], [3_600, { dot: 'paused', line: 'paused' }]] as const) {
      const { tell, states } = pair(at);
      tell();
      expect(states(), `${at} px out`).toEqual(held);
      stop();
    }
  });

  it('a scroll lets each go at its own margin though the observers never tell', () => {
    const { chat, dot, line, tell, states } = pair(9_000);
    tell();
    expect(states()).toEqual({ dot: 'paused', line: 'paused' });
    const to = (at: number) => { chat.scrollTop += dot.at[0] - 800 - at; dot.at = line.at = [800 + at, 810 + at]; send('scroll', chat); return states(); };
    expect(to(3_600)).toEqual({ dot: 'paused', line: 'paused' });
    expect(to(3_200)).toEqual({ dot: 'running', line: 'paused' });
    expect(to(900)).toEqual({ dot: 'running', line: 'paused' });
    expect(to(500)).toEqual({ dot: 'running', line: 'running' });
  });

  it('every property the compositor plays counts, one beside it that it cannot does not, and a shape inside an SVG never', () => {
    const which = (moves: string[], inSvg = false) => {
      const { dot } = page();
      watching();
      if (inSvg) Object.assign(dot, { ownerSVGElement: {} });
      for (const name of moves) dot.start(Infinity, 1_000, name);
      frame();
      const by = [compositedView(), view()].map((io) => io.watching.has(dot));
      stop();
      return by[0] && !by[1] ? 'compositor' : by[1] && !by[0] ? 'main thread' : 'both or none';
    };
    for (const name of ['opacity', 'transform', 'translate', 'rotate', 'scale']) expect(which([name]), name).toBe('compositor');
    for (const name of ['backgroundColor', 'backgroundPosition', 'strokeDashoffset', 'color', 'filter']) expect(which([name]), name).toBe('main thread');
    expect(which(['opacity', 'transform'])).toBe('compositor');
    expect(which(['opacity', 'backgroundColor'])).toBe('main thread');
    expect(which(['opacity'], true)).toBe('main thread');
  });

  it('one that takes up a second animation the compositor cannot play goes over to the other margin', () => {
    const { dot } = page();
    watching();
    const pulse = dot.start(Infinity, 1_000, 'opacity');
    frame();
    compositedView().say(false, dot);
    dot.start(Infinity, 1_000, 'backgroundColor');
    frame();
    expect([compositedView().watching.has(dot), view().watching.has(dot)]).toEqual([false, true]);
    expect(pulse.playState, 'held till the other tells').toBe('paused');
    view().say(true, dot);
    expect(pulse.playState).toBe('running');
  });

  it('watches no element whose animations all have an end', () => {
    const { glyph } = page();
    const io = watching();
    glyph.start(1);
    frame();
    expect(io.watching.size).toBe(0);
  });

  it('lets go of an element whose rule ended while it was held, and of one that left the page', () => {
    const { glyph, dot, chat } = page();
    const io = watching();
    const pulse = glyph.start();
    dot.start();
    frame();
    io.say(false, glyph, dot);
    glyph.end(pulse);
    expect(marked(glyph)).toBe(false);
    expect(io.watching.has(glyph)).toBe(false);
    dot.isConnected = false;
    // The next one that starts is when the ones that left are dropped: they never pile up.
    chat.start();
    frame();
    expect([...io.watching]).toEqual([chat]);
    expect(marked(dot)).toBe(false);
  });

  it('a box that hides and shows: what was in view plays in the same moment, what was out of it stays held', () => {
    const { home, glyph, dot } = page();
    const io = watching();
    const out = glyph.start();
    const seen = dot.start();
    frame();
    io.say(true, dot);
    io.say(false, glyph);
    const show = holdMotion(as(home));
    // Held by the box now, both: the count of what is out of view is of what no box hides.
    expect([glyph.getAttribute(HELD_ATTR), dot.getAttribute(HELD_ATTR)]).toEqual(['', '']);
    // Home hides by moving out of the window, so the observer tells of the ones in view too.
    io.say(false, dot);
    const before = io.asked.length;
    show();
    expect(seen.playState).toBe('running');
    expect(out.playState).toBe('paused');
    expect(glyph.getAttribute(HELD_ATTR)).toBe(OUT_OF_VIEW);
    // Where the one told of while hidden stands is asked again.
    expect(io.asked.slice(before)).toEqual([dot]);
  });

  it('a scroll that jumps lets go of what comes near before the observer tells, and of nothing far', () => {
    const { chat, dot } = page();
    const far = chat.add(new FakeElement());
    const io = watching();
    const near = dot.start();
    const away = far.start();
    frame();
    io.say(false, dot, far);
    chat.at = [0, 800];
    chat.scrollTop = 1_000;
    send('scroll', chat);
    expect([near.playState, away.playState]).toEqual(['running', 'running']);
    io.say(false, dot, far);
    dot.at = [300, 310];
    far.at = [9_000, 9_010];
    // A turn of the wheel: the observer has the time, and no box is read.
    chat.scrollTop = 1_100;
    send('scroll', chat);
    expect([near.playState, away.playState]).toEqual(['paused', 'paused']);
    chat.scrollTop = 6_000;
    send('scroll', chat);
    expect([near.playState, away.playState]).toEqual(['running', 'paused']);
  });

  it('a scroll by small steps lets go of what it brings near though the observer never tells, up and down, and looks once for many steps', () => {
    const { chat, dot } = page();
    const io = watching();
    const pulse = dot.start();
    frame();
    // Where the dot stands on the page: what he sees of the chat is 800 px high.
    chat.at = [0, 800];
    let reads = 0;
    const read = dot.getBoundingClientRect.bind(dot);
    dot.getBoundingClientRect = () => { reads++; return read(); };
    const to = (top: number) => { chat.scrollTop = top; dot.at = [3_000 - top, 3_010 - top]; send('scroll', chat); };
    const inSight = () => dot.at[1] > 0 && dot.at[0] < 800;
    for (const [from, by] of [[0, 40], [6_000, -40]] as const) {
      to(from);
      io.say(false, dot);
      expect(pulse.playState).toBe('paused');
      reads = 0;
      let steps = 0;
      for (; pulse.playState === 'paused' && steps < 100; steps++) {
        to(chat.scrollTop + by);
        if (inSight()) expect(pulse.playState, `in sight, scrolled to ${chat.scrollTop}`).toBe('running');
      }
      expect(pulse.playState).toBe('running');
      expect(reads, `looks in ${steps} steps`).toBeLessThan(steps / 4);
    }
  });

  it('an answer the observer gives late holds nothing that has come near since, and is asked for again', () => {
    const { chat, dot } = page();
    const far = chat.add(new FakeElement());
    const io = watching();
    const pulse = dot.start();
    far.start();
    frame();
    chat.at = [0, 800];
    const to = (top: number) => { chat.scrollTop = top; dot.at = [2_000 - top, 2_010 - top]; far.at = [90_000 - top, 90_010 - top]; send('scroll', chat); };
    to(0);
    io.say(false, far);
    vi.runAllTimers();
    // It was well out as the observer looked, and is in sight as it tells.
    const old = { ...io.look(dot, false), time: performance.now() - 1 };
    to(1_500);
    const before = io.asked.length;
    io.sayLate(old);
    expect(pulse.playState, 'in sight').toBe('running');
    // One more of that time was still on its way.
    io.sayLate(old);
    expect(pulse.playState, 'in sight, told twice').toBe('running');
    vi.runAllTimers();
    expect(io.asked.slice(before)).toEqual([dot]);
    // Out as it is told, but the scroller may still go back past where it was looked at, and as far again.
    to(1_500 + 280);
    dot.at = [-560, -550];
    io.sayLate(old);
    expect(pulse.playState, 'not far enough out for that').toBe('running');
    vi.runAllTimers();
    to(1_500);
    dot.at = [-560, -550];
    io.sayLate(old);
    expect(pulse.playState, 'back where it was looked at').toBe('paused');
  });

  it('an answer from after the last sign that places changed is taken as told: no place is read, whatever the engine gives for it', () => {
    const { chat, dot } = page();
    const io = watching();
    const pulse = dot.start();
    frame();
    send('scroll', chat);
    vi.runAllTimers();
    dot.getBoundingClientRect = () => { throw new Error('its place was read'); };
    io.sayLate({ target: dot, isIntersecting: false, boundingClientRect: { top: 0, left: -400 }, time: performance.now() + 1 });
    expect(pulse.playState).toBe('paused');
  });

  it('a jump reads every place before it takes any mark off', () => {
    const { chat, dot } = page();
    const other = chat.add(new FakeElement());
    const io = watching();
    dot.start();
    other.start();
    frame();
    io.say(false, dot, other);
    const steps: string[] = [];
    for (const el of [dot, other]) {
      const read = el.getBoundingClientRect.bind(el);
      const write = el.removeAttribute.bind(el);
      el.getBoundingClientRect = () => { steps.push('read'); return read(); };
      el.removeAttribute = (name: string) => { steps.push('write'); write(name); };
    }
    chat.scrollTop = 6_000;
    send('scroll', chat);
    expect(steps).toEqual(['read', 'read', 'write', 'write']);
  });

  it('content that moved with no scroll by more than the margin has room for lets go of what comes near, in the same callback', () => {
    const { home, chat, dot } = page();
    const above = chat.add(new FakeElement());
    const far = chat.add(new FakeElement());
    const io = watching();
    const near = dot.start();
    const away = far.start();
    frame();
    io.say(false, dot, far);
    const sizes = sizesOf();
    expect([...sizes.watching], 'the scroller of what is held, and its rows').toEqual([chat, dot, above, far]);
    expect([...sizes.inside], 'each by the room it takes up').toEqual([]);
    chat.at = [0, 800];
    dot.at = [300, 310];
    far.at = [9_000, 9_010];
    // The first word on each is where it stands; text that streams in is the observer's.
    sizes.say([chat, 800], [above, 2_600]);
    sizes.say([above, 2_640]);
    expect([near.playState, away.playState]).toEqual(['paused', 'paused']);
    sizes.say([above, 100]);
    expect([near.playState, away.playState]).toEqual(['running', 'paused']);
    // Nothing held in it any more, nothing of it is watched.
    io.say(true, far, dot);
    expect(sizes.watching.size).toBe(0);
    void home;
  });

  it('a row that grows below all that is held moves none of it: no place is read, only where the scroller stands', () => {
    const { chat } = page();
    const dot = chat.add(new FakeElement()).add(new FakeElement());
    const last = chat.add(new FakeElement());
    const io = watching();
    const pulse = dot.start();
    frame();
    io.say(false, dot);
    chat.at = [0, 800];
    dot.at = [300, 310];
    let reads = 0;
    dot.getBoundingClientRect = () => { reads++; return { top: 300, bottom: 310, left: 0, right: 100 }; };
    const sizes = sizesOf();
    sizes.say([last, 100]);
    sizes.say([last, 2_600]);
    frameEnd();
    expect([reads, pulse.playState]).toEqual([0, 'paused']);
    // It shrinks, and the scroller with less in it now stands further up.
    chat.scrollTop = -4_000;
    sizes.say([last, 100]);
    frameEnd();
    expect(pulse.playState).toBe('running');
  });

  it('an answer that streams into the last row, however long, has no place read, and what is held is not asked about', () => {
    const { chat } = page();
    const dot = chat.add(new FakeElement()).add(new FakeElement());
    const last = chat.add(new FakeElement());
    const io = watching();
    const pulse = dot.start();
    frame();
    io.say(false, dot);
    let reads = 0;
    let asked = 0;
    dot.getBoundingClientRect = () => { reads++; return { top: 0, bottom: 10, left: 0, right: 100 }; };
    const order = last.compareDocumentPosition.bind(last);
    last.compareDocumentPosition = (el: FakeElement) => { asked++; return order(el); };
    const sizes = sizesOf();
    for (let i = 0; i < 200; i++) sizes.say([last, 100 + i * 40]);
    expect([reads, pulse.playState]).toEqual([0, 'paused']);
    expect(asked, 'times what is held was asked about, in 200 steps').toBe(0);
  });

  it('a keeper that scrolls behind the look at what moved has the frame looked at once more, before it is drawn', () => {
    const { chat, dot } = page();
    const row = chat.add(new FakeElement());
    const inner = row.add(new FakeElement());
    const io = watching();
    const [near, away] = [inner.start(), dot.start()];
    frame();
    io.say(false, inner, dot);
    chat.at = [0, 800];
    inner.at = dot.at = [9_000, 9_010];
    const sizes = sizesOf();
    sizes.say([row, 2_600]);
    expect(frameEnd(), 'nothing moved: nothing asked').toEqual([]);
    sizes.say([row, 100]);
    expect(near.playState).toBe('paused');
    // In the same delivery, after it.
    chat.scrollTop = 4_000;
    inner.at = [300, 310];
    expect(frameEnd(), 'deeper than the row it was told of').toEqual([inner]);
    expect([near.playState, away.playState]).toEqual(['running', 'paused']);
    expect(frameEnd(), 'told once').toEqual([]);
  });

  it('after his press the next few frames look at their end whether a scroller jumped in them, and then no more, only while something is held', () => {
    const { chat, dot } = page();
    const body = fakeDocument.body = new FakeElement();
    const io = watching();
    const pulse = dot.start();
    frame();
    io.say(true, dot);
    send('click', dot);
    expect(frames, 'nothing is held').toEqual([]);
    send('scroll', chat);
    vi.runAllTimers();
    io.say(false, dot);
    expect(frames, 'no input').toEqual([]);
    dot.at = [300, 310];
    chat.at = [0, 800];
    send('pointerdown', dot);
    send('click', dot);
    expect(frames).toHaveLength(1);
    frame();
    chat.scrollTop = 200;
    expect(frameEnd()).toEqual([body]);
    expect(pulse.playState, 'less than the margin has room for').toBe('paused');
    frame();
    chat.scrollTop = 4_000;
    frameEnd();
    expect(pulse.playState).toBe('running');
    frame();
    expect(frames, 'nothing held any more').toEqual([]);
    io.say(false, dot);
    send('keydown', dot);
    expect(looks()).toBe(6);
    expect(looks(), 'at rest').toBe(0);
    // A jump made in the last of them can be corrected by another.
    send('keydown', dot);
    dot.at = [9_000, 9_010];
    for (let i = 0; i < 6; i++) { frame(); if (i === 5) chat.scrollTop = 9_000; frameEnd(); }
    expect(looks()).toBe(6);
  });

  it('content that moved by more than the margin has room for has the next few frames looked at, and text that streams in has not', () => {
    const { chat, dot } = page();
    const above = chat.add(new FakeElement());
    fakeDocument.body = new FakeElement();
    const io = watching();
    dot.start();
    frame();
    io.say(false, dot);
    dot.at = [9_000, 9_010];
    const sizes = sizesOf();
    sizes.say([above, 100]);
    for (const height of [140, 180, 220]) sizes.say([above, height]);
    expect(looks(), 'streams in').toBe(0);
    sizes.say([above, 2_600]);
    frameEnd();
    expect(looks()).toBe(6);
  });

  it('a key that types into a field or an editor has no frame looked at, and every other key and press has', () => {
    const { chat, dot } = page();
    fakeDocument.body = new FakeElement();
    const io = watching();
    dot.start();
    frame();
    io.say(false, dot);
    const field = (props: object) => Object.assign(chat.add(new FakeElement()), props);
    const fields = [field({ tagName: 'TEXTAREA' }), field({ tagName: 'INPUT' }), field({ tagName: 'DIV', isContentEditable: true })];
    for (const f of fields) {
      send('keydown', f);
      expect(frames, `a key in ${(f as unknown as Element).tagName}`).toEqual([]);
    }
    for (const [type, el] of [['keydown', field({ tagName: 'DIV', isContentEditable: false })], ['keydown', field({ tagName: 'BUTTON' })], ['pointerdown', fields[0]!], ['click', fields[0]!]] as const) {
      send(type, el);
      expect(frames, `${type} on ${(el as unknown as Element).tagName}`).toHaveLength(1);
      looks();
    }
  });

  it('one in view that content pushed out with no scroll is asked about again soon', () => {
    const { chat, dot } = page();
    const above = chat.add(new FakeElement());
    const far = chat.add(new FakeElement());
    const io = watching();
    dot.start();
    far.start();
    frame();
    io.say(true, dot);
    io.say(false, far);
    vi.runAllTimers();
    io.say(true, dot);
    far.at = [9_000, 9_010];
    const sizes = sizesOf();
    sizes.say([above, 100]);
    const before = io.asked.length;
    sizes.say([above, 140]);
    vi.runAllTimers();
    expect(io.asked.slice(before)).toEqual([]);
    sizes.say([above, 2_600]);
    vi.runAllTimers();
    expect(io.asked.slice(before)).toEqual([dot]);
  });

  it('let go, an endless animation has its own start time back, once every mark is off', () => {
    const { chat, dot } = page();
    const other = chat.add(new FakeElement());
    const io = watching();
    const [a, b, fade] = [dot.start(Infinity, 1_000), other.start(Infinity, 2_500), dot.start(1, 3_000)];
    frame();
    io.say(false, dot, other);
    expect([a.startTime, b.startTime]).toEqual([null, null]);
    const steps: string[] = [];
    for (const [el, anim] of [[dot, a], [other, b]] as const) {
      const write = el.removeAttribute.bind(el);
      el.removeAttribute = (name: string) => { write(name); steps.push(`mark off, ${anim.writes.length} written`); };
    }
    io.say(true, dot, other);
    expect(steps).toEqual(['mark off, 0 written', 'mark off, 0 written']);
    expect([a.writes, b.writes, fade.writes]).toEqual([[{ to: 1_000, while: 'running' }], [{ to: 2_500, while: 'running' }], []]);
    // Held and let go again: the same one.
    send('scroll', chat);
    vi.runAllTimers();
    io.say(false, dot);
    io.say(true, dot);
    expect(a.writes.map((w) => w.to)).toEqual([1_000, 1_000]);
  });

  it('a second endless animation that starts on one in view has its start time back too, and no hold asks the engine for them again', () => {
    const { dot } = page();
    const io = watching();
    const first = dot.start(Infinity, 1_000);
    frame();
    io.say(true, dot);
    const second = dot.start(Infinity, 2_500);
    frame();
    let asked = 0;
    const real = dot.getAnimations.bind(dot);
    dot.getAnimations = (opts?: { subtree?: boolean }) => { asked++; return real(opts); };
    vi.runAllTimers();
    io.say(false, dot);
    io.say(true, dot);
    expect([first.writes, second.writes].map((w) => w.map(({ to }) => to))).toEqual([[1_000], [2_500]]);
    expect(asked).toBe(0);
  });

  it('one out of view that the engine has yet to give its start time is held at the next look, when there is one to put back', () => {
    const { dot } = page();
    const io = watching();
    const pulse = dot.start(Infinity, 1_000);
    pulse.waits = true;
    frame();
    io.say(false, dot);
    expect([pulse.playState, marked(dot)]).toEqual(['running', false]);
    pulse.waits = false;
    const before = io.asked.length;
    vi.runAllTimers();
    expect(io.asked.slice(before)).toEqual([dot]);
    io.say(false, dot);
    expect(pulse.playState).toBe('paused');
    io.say(true, dot);
    expect(pulse.writes.map((w) => w.to)).toEqual([1_000]);
  });

  it('an animation whose rule ended while it was held is written nothing', () => {
    const { dot } = page();
    const io = watching();
    const pulse = dot.start();
    const spin = dot.start();
    frame();
    io.say(false, dot);
    dot.end(pulse);
    io.say(true, dot);
    expect([pulse.writes, spin.writes.length]).toEqual([[], 1]);
  });

  it('a jump counts from where the scroller stood when something in it was held, whatever it scrolled before', () => {
    const { chat, dot } = page();
    const io = watching();
    const pulse = dot.start();
    frame();
    io.say(false, dot);
    chat.scrollTop = 5_000;
    send('scroll', chat);
    // Nothing is held now: this scroll reads no place, and leaves none behind to measure the next from.
    chat.scrollTop = 9_000;
    send('scroll', chat);
    io.say(false, dot);
    chat.scrollTop = 5_100;
    send('scroll', chat);
    expect(pulse.playState).toBe('running');
  });

  it('holds nothing in an engine whose observer cannot look past a scroller\'s edge', () => {
    class Older { observe(): void {} }
    vi.stubGlobal('IntersectionObserver', Older);
    stop = watchMotionInView();
    const { glyph } = page();
    glyph.start();
    expect(frames).toEqual([]);
    expect([...listeners.values()].every((set) => set.size === 0)).toBe(true);
  });

  it('stopped, it holds nothing and listens to nothing', () => {
    const { glyph } = page();
    const io = watching();
    const pulse = glyph.start();
    frame();
    io.say(false, glyph);
    stop();
    expect(pulse.playState).toBe('running');
    expect(io.watching.size).toBe(0);
    expect([...listeners.values()].every((set) => set.size === 0)).toBe(true);
  });
});

describe('the hold is the style\'s, read in the source', () => {
  const WEB = path.resolve(__dirname, '../../web/src');
  const rel = (file: string) => path.relative(WEB, file);

  /**
   * A file's code: its comments blanked by TypeScript's own parser (./strip-comments), every place
   * kept. A `//` inside a string, a template, a pattern or JSX text cuts nothing off its line, and a
   * line of code that starts with `*` stays. A pass over the text lost both (2026-12-18, the second
   * review: a write after 'https://...' on its line, or on a line that goes on a product, was not seen).
   */
  const codeOf = (file: string, raw: string) => stripComments(raw, file);
  const raws = walk(WEB, ['.ts', '.tsx']).map((file) => ({ file: rel(file), raw: readFileSync(file, 'utf8') }));
  /** The files whose text matches `hint` (comments and all, so none is missed), each with its code. */
  const sourcesWith = (hint: RegExp) => raws.filter(({ raw }) => hint.test(raw)).map(({ file, raw }) => ({ file, code: codeOf(file, raw) }));

  /** What a file names when it handles animations at all: it reads the page's, makes its own, or is handed some. */
  const DEALS = /\bgetAnimations\s*(?:\?\.)?\s*\(|\.animate\s*\(|\b(?:CSS)?Animation\b|\bCSSTransition\b|\bKeyframeEffect\b|\bupdatePlaybackRate\b|\bupdateTiming\b|\bcommitStyles\b/;
  /** A write to an animation: a call that changes how it plays (by name, by bracket, off the prototype), or its clock or its rate set. */
  const WRITES = /(?:\.|\[\s*['"])(?:pause|play|reverse|finish|cancel|persist|commitStyles|updatePlaybackRate|updateTiming)(?:['"]\s*\])?\s*(?:\?\.)?\s*\(|\.(?:currentTime|startTime|playbackRate)\s*(?:[-+*/]|\?\?|\|\||&&)?=(?!=)|\bprototype\s*\.\s*(?:pause|play|reverse|finish|cancel|updatePlaybackRate)\b/;
  const EVERY_WRITE = new RegExp(WRITES.source, 'g');
  /** Each write to an animation in a file's code, with its place and its line: two on one line are two. */
  const writesIn = (file: string, code: string) => code.split('\n').flatMap((line, i) => (line.match(EVERY_WRITE) ?? []).map(() => `${file}:${i + 1} ${line.trim()}`));
  /**
   * Every file of web/src that handles animations and has such a write, how many it has, and why none
   * is a write to an animation the style started. `reads`: the file reads the page's animations too
   * (getAnimations), and this is the shape of every such read in it: what keeps a CSS animation out
   * of what it writes to.
   */
  const WRITERS: Record<string, { writes: number; why: string; reads?: RegExp }> = {
    'hooks/room-glide.ts': { writes: 3, why: 'ends and seeks the glides it is handed, which glideRows made with el.animate()' },
    'hooks/useThreadLanding.ts': { writes: 1, why: 'persist() of a thread stack, not of an animation' },
    'utils/layout-slide.ts': { writes: 2, why: 'cancels the slides it made with el.animate()' },
    'utils/selection-slide.ts': {
      writes: 2,
      why: 'seeks the running transitions of a tab strip to their end to read where an item rests, and puts them back: transitions only',
      reads: /\.getAnimations\(\{ subtree: true \}\)\.filter\(\(a\) => isCssTransition\(a\) && /,
    },
    'utils/truncation-peek-row.ts': { writes: 2, why: 'one reverses an array of saved styles; one cancels the reveal it made with el.animate()' },
    'pages/session-columns-motion.ts': { writes: 1, why: 'cancels the slide of a column it made with el.animate()' },
    'components/org/leave-carry.ts': { writes: 2, why: 'pauses and plays the slides of a card\'s close, made with el.animate()' },
    'components/org/leave-motion-parts.ts': { writes: 4, why: 'one cancels a row\'s slide, made with el.animate(); three reverse arrays of elements' },
    'components/org/leave-motion-run.ts': {
      writes: 7,
      why: 'starts, keeps and cancels a close\'s own fades, timer and slides, made with el.animate(); of the page\'s animations it takes one clock\'s time',
      reads: /\.getAnimations\(\)\.find\([^\n]*\)\?\.currentTime;/,
    },
    'components/org/leave-motion-settle.ts': { writes: 8, why: 'pauses, plays and seeks a close\'s own clocks, made with el.animate()' },
    'components/org/leave-motion.ts': { writes: 4, why: 'starts and cancels a close\'s own timer, slides and fades, made with el.animate()' },
    'utils/hidden-motion.ts': {
      writes: 1,
      why: 'the hold itself: gives a running animation back the start time it had before it was held, which leaves it the style\'s (the browser spec shows both engines holding and ending one so written)',
      reads: /\bgetAnimations\(\{ subtree: true \}\)|\bdocument\.getAnimations\(\)/,
    },
  };

  it('the hold writes a start time in one place, to a running animation, and the value it took down', () => {
    const [{ code }] = sourcesWith(/function playOn/) as [{ code: string }];
    expect(code).toMatch(/const going = els\.flatMap\(\(el\) => \[\.\.\.starts\.get\(el\) \?\? \[\]\]\)\.filter\(\(\[a\]\) => a\.playState === 'running'\);\n  for \(const el of els\) starts\.delete\(el\);\n  for \(const \[a, start\] of going\) a\.startTime = start;\n\}/);
    expect(code).toMatch(/a\.playState !== 'running' \|\| a\.startTime === null \|\| !endless\(a\)\) continue;/);
  });

  it('no file of web/src writes to an animation the style started: each write that pauses, plays, ends, seeks or sets the rate of one is in a listed file, with why', () => {
    const dealing = sourcesWith(DEALS).filter(({ code }) => DEALS.test(code));
    // The class has members: the hold itself, the code that waits for transitions, the closes that run their own.
    expect(dealing.map(({ file }) => file)).toEqual(expect.arrayContaining(['utils/hidden-motion.ts', 'utils/after-transitions.ts', 'utils/selection-slide.ts']));
    expect(dealing.length).toBeGreaterThan(15);
    const found = dealing.map(({ file, code }) => ({ file, code, writes: writesIn(file, code) })).filter(({ writes }) => writes.length > 0);
    const why = 'an animation the style started is the engine\'s to play and to end: one that script paused or played was not ended when its rule stopped applying. Hold it by the mark (utils/hidden-motion.ts); a write to an animation the script made with el.animate(), or to a transition, is listed in WRITERS with why';
    expect(found.filter(({ file }) => !WRITERS[file]).flatMap(({ writes }) => writes), why).toEqual([]);
    expect(Object.fromEntries(found.map(({ file, writes }) => [file, writes.length])), `a write added or gone in a listed file (read it, then set its count): ${why}`)
      .toEqual(Object.fromEntries(Object.entries(WRITERS).map(([file, { writes }]) => [file, writes])));
    // A listed file that reads the page's animations: every read in it has the shape that keeps a CSS animation out.
    const unproven = found.flatMap(({ file, code }) => {
      const reads = code.match(/\bgetAnimations\s*(?:\?\.)?\s*\(/g)?.length ?? 0;
      const shape = WRITERS[file]?.reads;
      if (reads === 0 && !shape) return [];
      const shaped = shape ? code.match(new RegExp(shape.source, 'g'))?.length ?? 0 : 0;
      return shaped === reads ? [] : [`${file}: ${reads} read(s) of the page's animations, ${shaped} of the listed shape ${shape ?? '(none listed)'}`];
    });
    expect(unproven, `a file that reads the page's animations and writes to animations: ${why}`).toEqual([]);
  });

  it('the guard sees each way of writing to an animation, and leaves a read alone', () => {
    for (const line of [
      'a.pause();', 'a.play()', 'a.pause?.()', 'a?.cancel()', 'for (const a of all) a.finish();', 'a.reverse();', 'a[\'pause\']()', 'Animation.prototype.pause.call(a)',
      'a.currentTime = 0;', 'a.currentTime += 16', 'a.startTime = at;', 'a.playbackRate = 0;', 'a.updatePlaybackRate(0)', 'a.effect?.updateTiming({ iterations: 1 })', 'a.commitStyles()',
    ]) expect(WRITES.test(line), line).toBe(true);
    for (const line of [
      'if (a.playState === \'paused\') return;', 'const at = a.currentTime;', 'if (a.currentTime === 0) return;', 'return a.playbackRate == 0;', 'const startTime = useRef(0);', 'a.finished.then(run);', 'display?.focus();',
    ]) expect(WRITES.test(line), line).toBe(false);
  });

  // What the pass over the text lost, each put into a file of its own and read as the guard reads a file.
  const writes = (raw: string) => writesIn('x.tsx', codeOf('x.tsx', raw)).map((w) => w.replace(/^x\.tsx:/, ''));

  it('a write after a `//` that sits inside a string, a template or JSX text is seen', () => {
    expect(writes('const docs = \'https://example.test/a\'; a.pause();')).toEqual(['1 const docs = \'https://example.test/a\'; a.pause();']);
    expect(writes('const to = `${base}//${path}`; a.play();')).toEqual(['1 const to = `${base}//${path}`; a.play();']);
    expect(writes('const link = <a onClick={() => a.finish()}>see http://example.test</a>; a.cancel();')).toHaveLength(2);
  });

  it('a write on a line of code that starts with `*` is seen, two writes on one line are two, and a write in a comment is none', () => {
    expect(writes('const ms = base\n  * rate; a.pause();')).toEqual(['2 * rate; a.pause();']);
    expect(writes('a.pause(); a.currentTime = 0;')).toHaveLength(2);
    expect(writes('// a.pause();\n/* a.play(); */ run();\n/**\n * a.finish();\n */\nconst n = 1; // a.cancel()\n')).toEqual([]);
  });

  it('the stylesheet pauses a marked element, its ::before and its ::after, with the mark the module sets', () => {
    const file = path.join(WEB, 'styles/held-motion.css');
    const decls = scanCss(file, readFileSync(file, 'utf8'));
    expect(decls.map((d) => `${d.prop}: ${d.value}`)).toEqual(['animation-play-state: paused !important']);
    expect(decls[0]!.selectors).toEqual([`[${HELD_ATTR}]`, `[${HELD_ATTR}]::before`, `[${HELD_ATTR}]::after`]);
    expect(decls[0]!.atRules).toEqual([]);
  });

  it('every endless animation of the stylesheets sits on an element, its ::before or its ::after, where the mark\'s rule reaches it', () => {
    // An animation is read as endless when its shorthand or its iteration count says `infinite`.
    const endless = walk(WEB, ['.css']).flatMap((file) => scanCss(file, readFileSync(file, 'utf8')))
      .filter((d) => /^(-webkit-)?animation(-iteration-count)?$/.test(d.prop) && /\binfinite\b/.test(d.value));
    expect(endless.length, 'endless animations found in the stylesheets (the rule is judged with members)').toBeGreaterThan(40);
    const beyond = endless.flatMap((d) => d.selectors
      .filter((sel) => (sel.match(/::[a-z-]+/gi) ?? []).some((pseudo) => !/^::(before|after)$/i.test(pseudo)))
      .map((sel) => `${rel(d.file)}:${d.line} ${sel}`));
    expect(beyond, 'an endless animation on another pseudo-element is not paused by the mark: add it to styles/held-motion.css').toEqual([]);
  });

  it('no endless animation of the stylesheets changes a box\'s size or place in the layout: let go inside an observer of sizes, it changes none that is watched', () => {
    const PAINTS = /^(opacity|transform|translate|rotate|scale|background|background-color|background-position|color|box-shadow|filter|stroke-dashoffset|animation-timing-function|--[\w-]+)$/;
    const sheets = walk(WEB, ['.css']).map((file) => ({ file, css: readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') }));
    const changes = new Map<string, Set<string>>();
    for (const { css } of sheets) for (const [, name, body] of css.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)) {
      const props = changes.get(name!) ?? changes.set(name!, new Set()).get(name!)!;
      for (const [, prop] of body!.matchAll(/[{;]\s*([\w-]+)\s*:/g)) props.add(prop!);
    }
    const endless = sheets.flatMap(({ file, css }) => scanCss(file, css)).filter((d) => /^(-webkit-)?animation$/.test(d.prop) && /\binfinite\b/.test(d.value));
    const named = new Set(endless.flatMap((d) => d.value.match(/[\w-]+/g) ?? []).filter((word) => changes.has(word)));
    expect(named.size, 'keyframes that run without end (the rule is judged with members)').toBeGreaterThan(30);
    expect([...named].flatMap((name) => [...changes.get(name)!].filter((prop) => !PAINTS.test(prop)).map((prop) => `${name}: ${prop}`))).toEqual([]);
  });

  // The mark is an attribute written at every hide and every show. It moves no box and changes no
  // word, so an observer that watches every attribute, to measure or to read again, leaves it out.

  /** The first place from `from` where `stop` holds, strings skipped; `depth`: the brackets open there. -1 with none. */
  function firstAt(code: string, from: number, stop: (c: string, depth: number) => boolean): number {
    let depth = 0;
    let quote = '';
    for (let i = from; i < code.length; i++) {
      const c = code[i]!;
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === '\'' || c === '"' || c === '`') { quote = c; continue; }
      if (')}]'.includes(c)) depth--;
      if (stop(c, depth)) return i;
      if ('({['.includes(c)) depth++;
    }
    return -1;
  }
  /** Where the bracket that opens at `open` closes (the place after it); -1 when it does not. */
  const closeOf = (code: string, open: number) => { const at = firstAt(code, open, (c, depth) => depth === 0 && ')}]'.includes(c)); return at < 0 ? -1 : at + 1; };

  /** The name an observer made at `at` is kept under: the nearest `name =` before it in its statement ('' with none). */
  function keptAs(code: string, at: number): string {
    const before = code.slice(Math.max(0, at - 240), at).replace(/[!=]==?/g, (op) => '#'.repeat(op.length));
    return before.match(/([A-Za-z_$][\w$]*)(?:\.current)?\s*(?:\?\?=|=)(?![=>])[^;{}=]*$/)?.[1] ?? '';
  }

  interface Watcher { at: string; name: string; wrapped: boolean; problem?: string }
  /**
   * Each MutationObserver of a file that watches all attributes (`attributes` or `attributeOldValue`
   * true and no `attributeFilter`), one by one: where it starts to watch, the name it is kept under,
   * and whether it was made with its callback wrapped in exceptMotionMarks. An observe call belongs
   * to the nearest observer made before it under its name, and a call chained on
   * `new MutationObserver(...)` to that one, so a second observer in a file is judged for itself.
   * What the scan cannot read is a `problem`: options not written inline (held in a variable, built
   * with a spread), or all attributes asked of an observer it cannot find.
   * Not seen: an observer made in one file and started in another with options in a variable.
   */
  function allAttributeObservers(file: string, code: string): Watcher[] {
    const made = [...code.matchAll(/\bnew\s+(?:[\w$]+\.)?(Mutation|Resize|Intersection|Performance)Observer\s*\(/g)].map((m) => {
      const open = m.index + m[0].length - 1;
      return { kind: m[1]!, at: m.index, close: closeOf(code, open), wrapped: /^\s*exceptMotionMarks\s*\(/.test(code.slice(open + 1)), name: keptAs(code, m.index) };
    });
    return [...code.matchAll(/(?:\b([A-Za-z_$][\w$]*)(?:\.current)?|\))\s*\??\.observe\s*\(/g)].flatMap((call): Watcher[] => {
      const open = call.index + call[0].length - 1;
      const end = closeOf(code, open);
      const args = end < 0 ? '' : code.slice(open + 1, end - 1);
      const name = call[1] ?? '(chained)';
      const at = `${file}:${code.slice(0, call.index).split('\n').length}`;
      const observer = call[1] ? made.filter((m) => m.at < call.index && m.name === call[1]).pop() : made.find((m) => m.close === call.index + 1);
      if (observer && observer.kind !== 'Mutation') return [];
      // Its options: what follows the first comma at the top of the call.
      const comma = firstAt(args, 0, (c, depth) => c === ',' && depth === 0);
      const options = comma < 0 ? '' : args.slice(comma + 1).trim().replace(/,$/, '').trim();
      const inline = /^\{[^{}]*\}$/.test(options) && !options.includes('...');
      const all = /\battribute(?:s|OldValue)\s*:\s*true\b/.test(options) && !/\battributeFilter\b/.test(options);
      if (!observer) return inline && all ? [{ at, name, wrapped: false, problem: 'the scan cannot find where this observer is made: make it in this file, under the name it is started by' }] : [];
      if (!inline) return [{ at, name, wrapped: observer.wrapped, problem: `its options are not written inline, so the scan cannot read them: ${options.slice(0, 60)}` }];
      return all ? [{ at, name, wrapped: observer.wrapped }] : [];
    });
  }

  /**
   * The observers of every attribute that are not wrapped, by file and name, each with why it needs
   * no wrapper and what in its file's code shows it (`shows`).
   */
  const UNWRAPPED: Record<string, { why: string; shows: RegExp }> = {
    'hooks/scroll-anchor-changes.ts changes': {
      why: 'it judges its records one by one, the ones it takes itself too (takeRecords, which a wrapped callback never sees), and the judge leaves the mark out first',
      shows: /const movesHeld = \(r: MutationRecord\): boolean => \{\s*if \(isMotionMark\(r\)\) return false;/,
    },
  };
  /** What is wrong with a file's observers of every attribute, one line each; none when each leaves the mark out. */
  const unsafeObservers = (file: string, code: string): string[] => allAttributeObservers(file, code).flatMap((o) => {
    if (o.problem) return [`${o.at} ${o.name}: ${o.problem}`];
    if (o.wrapped) return [];
    const own = UNWRAPPED[`${file} ${o.name}`];
    if (!own) return [`${o.at} ${o.name}: not wrapped in exceptMotionMarks`];
    return own.shows.test(code) ? [] : [`${o.at} ${o.name}: not wrapped in exceptMotionMarks, and its file no longer shows why it needs none (${own.shows})`];
  });

  it('every observer of web/src that watches all attributes leaves the mark out, each one judged for itself', () => {
    const files = sourcesWith(/\.observe\s*\(/);
    const found = files.flatMap(({ file, code }) => allAttributeObservers(file, code).map((o) => ({ ...o, key: `${file} ${o.name}` })));
    // The class has members: the chat list's scroll keeper, the header's folded items, the drawing's overlay, the rail's pill.
    expect(found.map(({ key }) => key)).toEqual(expect.arrayContaining([
      'hooks/scroll-anchor-changes.ts changes', 'components/sessions/SessionHeaderMore.tsx mo', 'components/drawing/canvas-overlay.ts changes', 'components/layout/RailItemPill.tsx watch',
    ]));
    expect(files.flatMap(({ file, code }) => unsafeObservers(file, code)), 'an observer of every attribute works at each hide and show of Home for the mark of held motion: wrap its callback in exceptMotionMarks (utils/hidden-motion.ts) or give it an attributeFilter; one that judges each record itself with isMotionMark is listed in UNWRAPPED with why').toEqual([]);
    // No entry outlives its observer.
    expect(Object.keys(UNWRAPPED).filter((key) => !found.some((o) => o.key === key && !o.wrapped))).toEqual([]);
  });

  it('a second observer in a file is judged for itself: one wrapped and one not, in the same file, is red', () => {
    const file = [
      'const a = new MutationObserver(exceptMotionMarks(read));',
      'a.observe(el, { subtree: true, attributes: true });',
      'const b = new MutationObserver(read);',
      'b.observe(el, { attributes: true, childList: true });',
    ].join('\n');
    expect(unsafeObservers('x.tsx', file)).toEqual(['x.tsx:4 b: not wrapped in exceptMotionMarks']);
    // The other way round too, and with the same name in two functions: each call is its nearest observer's.
    const twice = [
      'function one() { const mo = new MutationObserver(read); mo.observe(el, { attributes: true }); }',
      'function two() { const mo = new MutationObserver(exceptMotionMarks(read)); mo.observe(el, { attributes: true }); }',
    ].join('\n');
    expect(unsafeObservers('x.tsx', twice)).toEqual(['x.tsx:1 mo: not wrapped in exceptMotionMarks']);
  });

  it('the scan reads each way an observer of all attributes is written, and says what it cannot read', () => {
    const judged = (code: string) => unsafeObservers('x.tsx', code).map((line) => line.replace(/^x\.tsx:\d+ /, '').replace(/(cannot read them|cannot find).*$/, '$1'));
    // All attributes: `attributes` true, or `attributeOldValue` true alone; made under a ref, behind a test, or chained.
    expect(judged('const mo = new MutationObserver(read);\nmo.observe(el, { attributeOldValue: true });')).toEqual(['mo: not wrapped in exceptMotionMarks']);
    expect(judged('watch.current = new MutationObserver(read);\nwatch.current.observe(el, {\n  subtree: true,\n  attributes: true,\n});')).toEqual(['watch: not wrapped in exceptMotionMarks']);
    expect(judged('const mo = typeof MutationObserver === \'undefined\' ? null : new MutationObserver(read);\nmo?.observe(el, { attributes: true });')).toEqual(['mo: not wrapped in exceptMotionMarks']);
    expect(judged('new win.MutationObserver(() => read()).observe(root, { attributes: true });')).toEqual(['(chained): not wrapped in exceptMotionMarks']);
    // Options the scan cannot read, and an observer it cannot find, are red, never passed over.
    expect(judged('const mo = new MutationObserver(read);\nmo.observe(el, OPTIONS);')).toEqual(['mo: its options are not written inline, so the scan cannot read them']);
    expect(judged('const mo = new MutationObserver(read);\nmo.observe(el, { ...base, childList: true });')).toEqual(['mo: its options are not written inline, so the scan cannot read them']);
    expect(judged('start(mo => mo.observe(el, { attributes: true }));')).toEqual(['mo: the scan cannot find']);
    // Left alone: a filter, no attributes at all, a wrapped one, another kind of observer under the same name.
    expect(judged([
      'const a = new MutationObserver(read);', 'a.observe(el, { attributes: true, attributeFilter: [\'class\'] });',
      'const b = new MutationObserver(read);', 'b.observe(el, { childList: true, subtree: true });',
      'const c = new MutationObserver(exceptMotionMarks(read));', 'c.observe(el, { attributes: true });',
      'const mo = new MutationObserver(read);', 'mo.observe(el, { attributes: true, attributeFilter: FILTER });',
      'function sizes() { const mo = new ResizeObserver(read); mo.observe(el, { box: \'border-box\' }); }',
    ].join('\n'))).toEqual([]);
  });

  /**
   * Where a box's motion is held while it is hidden. A mark can be written anywhere on the page since
   * what is out of view is held too, so no observer is let off by its place any more.
   */
  it('a hidden box holds its motion in two places only: Home, and Home\'s task panel', () => {
    const HELD = { 'App.tsx': ['homeRef'], 'pages/MainPage.tsx': ['todoPanel.panelRef'] };
    const holds = Object.fromEntries(sourcesWith(/\buseMotionHeld\s*\(/)
      .map(({ file, code }) => [file, [...code.matchAll(/(?<!function )\buseMotionHeld\s*\(\s*([^,()]+),/g)].map((m) => m[1]!.trim())] as const)
      .filter(([, boxes]) => boxes.length > 0));
    expect(holds, 'a box holds its motion somewhere new: list the hold here').toEqual(HELD);
    // Nothing takes a hold past that hook. The pill is the Sidebar's alone, and the Sidebar the shell's: beside the page, never in it.
    const rendering = (tag: RegExp) => sourcesWith(tag).filter(({ code }) => tag.test(code)).map(({ file }) => file);
    expect(sourcesWith(/\bholdMotion\s*\(/).filter(({ code }) => /(?<!function )\bholdMotion\s*\(/.test(code)).map(({ file }) => file)).toEqual(['hooks/useMotionHeld.ts']);
    expect(rendering(/<RailItemPill\b/)).toEqual(['components/layout/Sidebar.tsx']);
    expect(rendering(/<Sidebar\b/)).toEqual(['components/layout/AppShell.tsx']);
  });
});

describe('the mark in a mutation record', () => {
  const record = (r: Partial<MutationRecord>) => r as MutationRecord;
  const mark = record({ type: 'attributes', attributeName: HELD_ATTR });
  const other = record({ type: 'attributes', attributeName: 'class' });

  it('is told from any other change', () => {
    expect(isMotionMark(mark)).toBe(true);
    expect(isMotionMark(other)).toBe(false);
    expect(isMotionMark(record({ type: 'childList', attributeName: null }))).toBe(false);
    expect(isMotionMark(record({ type: 'characterData', attributeName: null }))).toBe(false);
  });

  it('an observer\'s callback wrapped for it is not called for marks alone, and is called with every record otherwise', () => {
    const seen: MutationRecord[][] = [];
    const callback = exceptMotionMarks((records) => { seen.push(records); });
    const observer = {} as MutationObserver;
    callback([mark], observer);
    callback([mark, mark], observer);
    expect(seen).toEqual([]);
    callback([mark, other], observer);
    callback([other], observer);
    expect(seen).toEqual([[mark, other], [other]]);
  });
});
