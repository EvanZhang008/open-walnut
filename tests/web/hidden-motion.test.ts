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
 * throw when script pauses or plays one. The last cases read the source: no file of web/src writes
 * to an animation the style started (a pause, a play, a seek, a rate: each write there is, is to an
 * animation the script made itself or to a transition, and is listed with why), the rule names the
 * module's mark, every endless animation of the stylesheets sits where that rule reaches it, and no
 * observer that watches every attribute works for the mark.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HELD_ATTR, exceptMotionMarks, heldMotionCount, holdMotion, isMotionMark, resetHiddenMotionForTests } from '../../web/src/utils/hidden-motion';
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

  /** A file's lines of code: a line of a comment block is blank, a comment at a line's end is cut. */
  const code = (src: string) => src.split('\n').map((line) => (/^\s*(\/\*|\*)/.test(line) ? '' : line.replace(/\/\/.*$/, '')));
  const sources = walk(WEB, ['.ts', '.tsx']).map((file) => ({ file: rel(file), lines: code(readFileSync(file, 'utf8')) }));

  /** What a file names when it handles animations at all: it reads the page's, makes its own, or is handed some. */
  const DEALS = /\bgetAnimations\s*(?:\?\.)?\s*\(|\.animate\s*\(|\b(?:CSS)?Animation\b|\bCSSTransition\b|\bKeyframeEffect\b|\bupdatePlaybackRate\b|\bupdateTiming\b|\bcommitStyles\b/;
  /** A write to an animation: a call that changes how it plays (by name, by bracket, off the prototype), or its clock or its rate set. */
  const WRITES = /(?:\.|\[\s*['"])(?:pause|play|reverse|finish|cancel|persist|commitStyles|updatePlaybackRate|updateTiming)(?:['"]\s*\])?\s*(?:\?\.)?\s*\(|\.(?:currentTime|startTime|playbackRate)\s*(?:[-+*/]|\?\?|\|\||&&)?=(?!=)|\bprototype\s*\.\s*(?:pause|play|reverse|finish|cancel|updatePlaybackRate)\b/;
  /**
   * Every file of web/src that handles animations and has such a line, how many it has, and why none
   * is a write to an animation the style started. `reads`: the file reads the page's animations too
   * (getAnimations), and this is the shape of every such read in it: what keeps a CSS animation out
   * of what it writes to.
   */
  const WRITERS: Record<string, { lines: number; why: string; reads?: RegExp }> = {
    'hooks/room-glide.ts': { lines: 3, why: 'ends and seeks the glides it is handed, which glideRows made with el.animate()' },
    'hooks/useThreadLanding.ts': { lines: 1, why: 'persist() of a thread stack, not of an animation' },
    'utils/layout-slide.ts': { lines: 2, why: 'cancels the slides it made with el.animate()' },
    'utils/selection-slide.ts': {
      lines: 2,
      why: 'seeks the running transitions of a tab strip to their end to read where an item rests, and puts them back: transitions only',
      reads: /\.getAnimations\(\{ subtree: true \}\)\.filter\(\(a\) => isCssTransition\(a\) && /,
    },
    'utils/truncation-peek-row.ts': { lines: 2, why: 'one reverses an array of saved styles; one cancels the reveal it made with el.animate()' },
    'components/org/leave-carry.ts': { lines: 2, why: 'pauses and plays the slides of a card\'s close, made with el.animate()' },
    'components/org/leave-motion-parts.ts': { lines: 4, why: 'one cancels a row\'s slide, made with el.animate(); three reverse arrays of elements' },
    'components/org/leave-motion-run.ts': {
      lines: 7,
      why: 'starts, keeps and cancels a close\'s own fades, timer and slides, made with el.animate(); of the page\'s animations it takes one clock\'s time',
      reads: /\.getAnimations\(\)\.find\([^\n]*\)\?\.currentTime;/,
    },
    'components/org/leave-motion-settle.ts': { lines: 8, why: 'pauses, plays and seeks a close\'s own clocks, made with el.animate()' },
    'components/org/leave-motion.ts': { lines: 4, why: 'starts and cancels a close\'s own timer, slides and fades, made with el.animate()' },
  };

  it('no file of web/src writes to an animation the style started: each line that pauses, plays, ends, seeks or sets the rate of one is in a listed file, with why', () => {
    const dealing = sources.filter(({ lines }) => lines.some((line) => DEALS.test(line)));
    // The class has members: the hold itself, the code that waits for transitions, the closes that run their own.
    expect(dealing.map(({ file }) => file)).toEqual(expect.arrayContaining(['utils/hidden-motion.ts', 'utils/after-transitions.ts', 'utils/selection-slide.ts']));
    expect(dealing.length).toBeGreaterThan(15);
    const found = dealing
      .map(({ file, lines }) => ({ file, lines, writes: lines.flatMap((line, i) => (WRITES.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : [])) }))
      .filter(({ writes }) => writes.length > 0);
    const why = 'an animation the style started is the engine\'s to play and to end: one that script paused or played was not ended when its rule stopped applying. Hold it by the mark (utils/hidden-motion.ts); a write to an animation the script made with el.animate(), or to a transition, is listed in WRITERS with why';
    expect(found.filter(({ file }) => !WRITERS[file]).flatMap(({ writes }) => writes), why).toEqual([]);
    expect(Object.fromEntries(found.map(({ file, writes }) => [file, writes.length])), `a line added or gone in a listed file (read it, then set its count): ${why}`)
      .toEqual(Object.fromEntries(Object.entries(WRITERS).map(([file, { lines }]) => [file, lines])));
    // A listed file that reads the page's animations: every read in it has the shape that keeps a CSS animation out.
    const unproven = found.flatMap(({ file, lines }) => {
      const src = lines.join('\n');
      const reads = src.match(/\bgetAnimations\s*(?:\?\.)?\s*\(/g)?.length ?? 0;
      const shape = WRITERS[file]?.reads;
      if (reads === 0 && !shape) return [];
      const shaped = shape ? src.match(new RegExp(shape.source, 'g'))?.length ?? 0 : 0;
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

  // The mark is an attribute written at every hide and every show. It moves no box and changes no
  // word, so an observer that watches every attribute, to measure or to read again, leaves it out.
  it('every observer of web/src that watches all attributes leaves the mark out', () => {
    const watchers = sources.flatMap(({ file, lines }) => {
      const src = lines.join('\n');
      const all = [...src.matchAll(/\.observe\s*\([^;{]*\{([^}]*)\}\s*\)/g)].filter(([, options]) => /\battributes\s*:\s*true\b/.test(options!) && !/\battributeFilter\b/.test(options!));
      return all.length ? [{ file, skips: /\b(isMotionMark|exceptMotionMarks)\s*\(/.test(src) }] : [];
    });
    // The class has members: the chat list's scroll keeper, the header's folded items, the drawing's overlay, the rail's pill.
    expect(watchers.map(({ file }) => file)).toEqual(expect.arrayContaining(['hooks/scroll-anchor-changes.ts', 'components/sessions/SessionHeaderMore.tsx', 'components/drawing/canvas-overlay.ts']));
    expect(watchers.filter(({ skips }) => !skips).map(({ file }) => file), 'an observer of every attribute works at each hide and show of Home for the mark of held motion: wrap its callback in exceptMotionMarks, or judge each record with isMotionMark (utils/hidden-motion.ts), or give it an attributeFilter').toEqual([]);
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
