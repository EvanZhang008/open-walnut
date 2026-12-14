/**
 * A hidden box holds the endless animations inside it, and lets each go only when no hidden box
 * holds it any more (web/src/utils/hidden-motion.ts). The browser spec for the user's page is
 * tests/e2e/browser/hidden-animations.spec.ts; this pins the rules it cannot reach one by one: a
 * box inside another, an animation that starts while hidden, one that is gone, one that ends.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { heldMotionCount, holdMotion, resetHiddenMotionForTests } from '../../web/src/utils/hidden-motion';

class FakeAnimation {
  playState: 'running' | 'paused' | 'idle' = 'running';
  constructor(public effect: { target: FakeElement; getComputedTiming: () => { iterations: number } }) {}
  pause() { this.playState = 'paused'; }
  play() { this.playState = 'running'; }
}

/** The page's document: the hold listens there, in the capture phase, while any box is hidden. */
const listeners = new Map<string, Set<(e: Event) => void>>();
const fakeDocument = {
  addEventListener: (type: string, fn: (e: Event) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
  removeEventListener: (type: string, fn: (e: Event) => void) => { listeners.get(type)?.delete(fn); },
};
const send = (type: string, target: FakeElement) => { for (const fn of listeners.get(type) ?? []) fn({ target } as unknown as Event); };

class FakeElement {
  children: FakeElement[] = [];
  own: FakeAnimation[] = [];
  parent: FakeElement | null = null;
  isConnected = true;
  add(child: FakeElement): FakeElement { child.parent = this; this.children.push(child); return child; }
  contains(el: FakeElement): boolean { for (let e: FakeElement | null = el; e; e = e.parent) if (e === this) return true; return false; }
  getAnimations(_opts?: { subtree?: boolean }): FakeAnimation[] { return [...this.own, ...this.children.flatMap((c) => c.getAnimations({ subtree: true }))]; }
  /** An animation starts on this element, and the page hears its start event. */
  start(iterations = Infinity): FakeAnimation {
    const a = new FakeAnimation({ target: this, getComputedTiming: () => ({ iterations }) });
    this.own.push(a);
    send('animationstart', this);
    return a;
  }
}

beforeEach(() => { (globalThis as { document?: unknown }).document = fakeDocument; });
afterEach(() => {
  resetHiddenMotionForTests();
  listeners.clear();
  delete (globalThis as { document?: unknown }).document;
});

const page = () => {
  const home = new FakeElement();
  const panel = home.add(new FakeElement());
  const glyph = panel.add(new FakeElement());
  const chat = home.add(new FakeElement());
  const dot = chat.add(new FakeElement());
  return { home, panel, glyph, chat, dot };
};
const as = (e: FakeElement) => e as unknown as Element;

describe('a hidden box holds its endless motion', () => {
  it('pauses what runs inside it, and plays it on when it shows', () => {
    const { panel, glyph, dot } = page();
    const pulse = glyph.start();
    const outside = dot.start();
    const show = holdMotion(as(panel));
    expect(pulse.playState).toBe('paused');
    expect(outside.playState).toBe('running');
    show();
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

  it('leaves an animation with an end alone', () => {
    const { panel, glyph } = page();
    const fade = glyph.start(1);
    const show = holdMotion(as(panel));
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

  it('does not restart one that left the page or was cancelled while held', () => {
    const { panel, glyph } = page();
    const pulse = glyph.start();
    const show = holdMotion(as(panel));
    glyph.isConnected = false;
    show();
    expect(pulse.playState).toBe('paused');
    const { panel: p2, glyph: g2 } = page();
    const cancelled = g2.start();
    const show2 = holdMotion(as(p2));
    cancelled.playState = 'idle';
    show2();
    expect(cancelled.playState).toBe('idle');
  });

  it('forgets the ones that ended while the box is still hidden, and stops listening once all show', () => {
    const { panel, glyph } = page();
    const show = holdMotion(as(panel));
    const pulse = glyph.start();
    expect(heldMotionCount()).toBe(1);
    pulse.playState = 'idle';
    send('animationcancel', glyph);
    expect(heldMotionCount()).toBe(0);
    show();
    expect([...listeners.values()].every((set) => set.size === 0)).toBe(true);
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
