/**
 * A hidden box holds the endless animations inside it, and lets each go only when no hidden box
 * holds it any more (web/src/utils/hidden-motion.ts). The browser spec for the user's page is
 * tests/e2e/browser/hidden-animations.spec.ts; this pins the rules it cannot reach one by one: a
 * box inside another, an animation that starts while hidden, one that is gone, one that ends.
 *
 * The hold is a mark on the element (HELD_ATTR) that styles/held-motion.css turns into a pause, and
 * never a call of an animation's own pause or play: one that script paused or played was no longer
 * ended by the engine when its rule stopped applying (2026-12-18, Chromium: a chat that stopped
 * kept its glyph's animation running, and carried two when it worked again). The doubles here are
 * animations as the style would have them: paused while their element carries the mark, and they
 * throw when script pauses or plays one. The last cases read the source: no reader of animations in
 * web/src pauses or plays one, the rule names the module's mark, and every endless animation of the
 * stylesheets sits where that rule reaches it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HELD_ATTR, heldMotionCount, holdMotion, resetHiddenMotionForTests } from '../../web/src/utils/hidden-motion';
import { scanCss, walk } from './css-scan';

class FakeAnimation {
  /** Its rule stopped applying: the engine ended it, and the page no longer lists it. */
  gone = false;
  constructor(public effect: { target: FakeElement; getComputedTiming: () => { iterations: number } }) {}
  /** As the style has it: paused while its element carries the mark. */
  get playState(): 'running' | 'paused' | 'idle' {
    return this.gone ? 'idle' : this.effect.target.hasAttribute(HELD_ATTR) ? 'paused' : 'running';
  }
  pause(): void { throw new Error('the hold paused an animation by script'); }
  play(): void { throw new Error('the hold played an animation by script'); }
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
  private attrs = new Set<string>();
  add(child: FakeElement): FakeElement { child.parent = this; this.children.push(child); return child; }
  contains(el: FakeElement): boolean { for (let e: FakeElement | null = el; e; e = e.parent) if (e === this) return true; return false; }
  setAttribute(name: string): void { this.attrs.add(name); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  getAnimations(_opts?: { subtree?: boolean }): FakeAnimation[] { return [...this.own.filter((a) => !a.gone), ...this.children.flatMap((c) => c.getAnimations({ subtree: true }))]; }
  /** An animation starts on this element, and the page hears its start event. */
  start(iterations = Infinity): FakeAnimation {
    const a = new FakeAnimation({ target: this, getComputedTiming: () => ({ iterations }) });
    this.own.push(a);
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

describe('the hold is the style\'s, read in the source', () => {
  const WEB = path.resolve(__dirname, '../../web/src');
  const rel = (file: string) => path.relative(WEB, file);

  it('no file of web/src that reads the page\'s animations pauses or plays one, or sets its rate', () => {
    const readers = walk(WEB, ['.ts', '.tsx']).filter((file) => /\bgetAnimations\s*\(/.test(readFileSync(file, 'utf8')));
    // The class has members: the hold itself, and the code that waits for transitions.
    expect(readers.map(rel)).toContain('utils/hidden-motion.ts');
    expect(readers.length).toBeGreaterThan(1);
    const touching = readers.flatMap((file) => readFileSync(file, 'utf8').split('\n')
      .map((line, i) => ({ line, at: `${rel(file)}:${i + 1}` }))
      .filter(({ line }) => /\.(pause|play)\s*\(|\bplaybackRate\b/i.test(line.replace(/\/\/.*$/, '')))
      .map(({ line, at }) => `${at} ${line.trim()}`));
    expect(touching, 'an animation that script paused or played is not ended by the engine when its rule stops applying: hold it by the mark').toEqual([]);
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
});
