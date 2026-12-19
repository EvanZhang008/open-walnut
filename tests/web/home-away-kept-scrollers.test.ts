/**
 * Hidden Home: hidden without an inherited property, so a page switch restyles none of it and the
 * Mac app keeps its scroll boxes (web/src/utils/home-away.ts).
 *
 * Home stays mounted behind every other page under `.main-page-wrapper-hidden`. That wrapper was
 * `visibility: hidden`, which restyled all 17,000 of its elements on every switch, both ways
 * (2026-12-10: 650 to 1,100 ms on a dev host, the "slow commit" the user's Mac logged on each
 * return to Home); and in the macOS app WebKit takes a scroll box's scrolling node down while the
 * box is `visibility: hidden`, and keeps the node of one the reader scrolled by wheel for good, with
 * its layers: every visit to another page left one node behind per Home box he had scrolled
 * (2026-12-10: about a dozen visits to Org in 12 hours, while the Mac app's count went from 10 to
 * 95 nodes). Its wrapper now moves it out of the window at its own size, so its elements' computed
 * visibility reads `visible`, and every box in it measures what it is.
 *
 * So code that decides whether an element is on screen by its computed visibility (or
 * checkVisibility's visibility test) asks `insideAwayHome` beside the read, or the read is listed
 * here with why it never meets Home. A new read fails here until it is placed. The hidden rule itself
 * must not bring back an inherited property, and no other rule may name its class (a rule for
 * something inside hidden Home restyles it on every switch).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HOME_AWAY_CLASS, insideAwayHome, stopPast } from '../../web/src/utils/home-away';
import { scanCss, walk } from './css-scan';

const ROOT = path.resolve(__dirname, '../..');
const WEB = path.join(ROOT, 'web/src');
const AWAY = `.${HOME_AWAY_CLASS}`;

/** Files that read visibility and never judge an element of Home, with why. */
const NEVER_HOME: Record<string, string> = {
  'web/src/utils/overlay-exit.ts': 'reads the inline style of the overlay it copies, not whether it shows',
  'web/src/utils/scroller-census.ts': 'reads boxes the reader scrolled, to say how each was lost (hidden Home\'s stay scroll boxes)',
  'web/src/components/board/kanban/KanbanCard.tsx': 'the focus inside a card the person is on: hidden Home takes no focus (useHiddenHome)',
  'web/src/utils/focus-walk.ts': 'whether a stop of the Tab trap that holds the focus can take it (canTakeFocus): hidden Home holds no focus (useHiddenHome), so no trap in it handles a Tab, and a stop of it does take the focus, as the read says',
  'web/src/components/org/thread-sweep-frame.tsx': 'reads whether an Acknowledge of the card that has the sweep\'s focus is hidden in its room under a greyed box (thread-ack-stay.css), not whether the card is on screen: the sweep presses keys only on the frame that has the DOM focus, and hidden Home takes no focus (useHiddenHome)',
  'web/src/components/org/threads-found-marks.ts': 'reads which words of a found thread card show inside the card (a folded part does not), not whether the card is on screen: the answer must be the same while Home is away, or every page switch would draw the found cards again',
};

/** Single reads, in a file that asks insideAwayHome elsewhere, that never judge an element of hidden
 *  Home (a piece of the line, and why). */
const NEVER_HOME_LINES: Array<{ file: string; line: string; why: string }> = [
  { file: 'web/src/utils/truncation-peek-find.ts', line: "cs.visibility === 'hidden' || cs.opacity === '0'", why: 'findCutText walks up from the pointer, and nothing in hidden Home is hit' },
  { file: 'web/src/utils/truncation-peek-find.ts', line: "cs.visibility === 'hidden' || cs.display === 'none'", why: 'cutTextsIn reads the row a pointer or the focus opened, never one in hidden Home' },
  { file: 'web/src/utils/session-open-latency.ts', line: "style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') { styledHidden++", why: "a probe's count of a panel's bodies, after panelInViewport, which asks hiddenByStyle" },
  { file: 'web/src/utils/session-open-latency.ts', line: "style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue", why: 'hasVisibleSessionContent reads the bodies of a panel panelInViewport passed' },
  { file: 'web/src/components/sessions/SheetWidthEdges.tsx', line: 'getComputedStyle(panel).visibility},${panel.className}', why: "a change signature of the panel, not a verdict: the panel's verdict asks insideAwayHome" },
];

/** How near a read the file must ask insideAwayHome, in lines (the same check, or the guard above it). */
const NEAR = 8;

/** A read of an element's computed visibility, not a write of it nor the page's visibilityState. */
const READS = /(?:\.visibility\s*(?:===|!==|==|!=)|(?:visibilityProperty|checkVisibilityCSS)\s*:\s*true|getComputedStyle\([^)]*\)\.visibility\b|getPropertyValue\(\s*['"`]visibility['"`]\s*\))/;

/** What the hidden rule may set, and why each restyles nothing inside Home: none is inherited, and
 *  none is one WebKit restyles the subtree for (opacity, content-visibility). Anything else turned
 *  on the wrapper (visibility, pointer-events, a custom property, ...) restyles every element of
 *  Home on every switch, both ways. */
const ALLOWED = ['height', 'min-height', 'flex', 'overflow', 'transform'];

describe('hidden Home and visibility', () => {
  it('every read of an element\'s computed visibility asks insideAwayHome beside it, or is listed', () => {
    const offenders: string[] = [];
    const seen = new Set<string>();
    const seenLines = new Set<number>();
    for (const file of walk(WEB, ['.ts', '.tsx'])) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      // Comments blanked, lines kept (so a line number is the file's).
      const src = fs.readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
        .replace(/^\s*\/\/.*$/gm, '');
      if (!READS.test(src)) continue;
      seen.add(rel);
      if (NEVER_HOME[rel]) continue;
      const lines = src.split('\n');
      lines.forEach((text, i) => {
        if (!READS.test(text)) return;
        const listed = NEVER_HOME_LINES.findIndex((l) => l.file === rel && text.includes(l.line));
        if (listed >= 0) { seenLines.add(listed); return; }
        const near = lines.slice(Math.max(0, i - NEAR), i + NEAR + 1).some((l) => /\binsideAwayHome\(/.test(l));
        if (!near) offenders.push(`${rel}:${i + 1}`);
      });
    }
    expect(offenders, 'read whether an element shows with insideAwayHome too (utils/home-away.ts), or list the read with why').toEqual([]);
    // A listed file or line that no longer reads visibility leaves the list.
    expect(Object.keys(NEVER_HOME).filter((f) => !seen.has(f))).toEqual([]);
    expect(NEVER_HOME_LINES.filter((_, i) => !seenLines.has(i)).map((l) => `${l.file}: ${l.line}`)).toEqual([]);
  });

  it('insideAwayHome reads the class', () => {
    const at = (cls: string | null) => ({ closest: (s: string) => (cls && s === AWAY ? { className: cls } : null) }) as unknown as Element;
    expect(insideAwayHome(at(HOME_AWAY_CLASS))).toBe(true);
    expect(insideAwayHome(at(null))).toBe(false);
    expect(insideAwayHome(null)).toBe(false);
  });
});

describe('the hidden rule', () => {
  it('changes no inherited property, moves Home out of the window at its own size, and is the only rule of its class', () => {
    const rules: Array<{ file: string; selector: string; body: string }> = [];
    for (const file of walk(WEB, ['.css'])) {
      const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (m[1]!.includes(AWAY)) rules.push({ file: path.relative(ROOT, file), selector: m[1]!.trim(), body: m[2]! });
      }
    }
    // A rule for something inside hidden Home restyles it on every switch, both ways.
    expect(rules.map((r) => `${r.file}: ${r.selector}`)).toEqual([`web/src/styles/globals.css: ${AWAY}`]);
    const rule = rules[0]!.body;
    const props = rule.split(';').map((d) => d.split(':')[0]!.trim()).filter(Boolean);
    expect(props.filter((p) => !ALLOWED.includes(p)), `only ${ALLOWED.join(', ')} on ${AWAY}: anything else restyles every element of Home`).toEqual([]);
    // Far up and left of the window (no IntersectionObserver of the window sees it, and no page can
    // scroll to it), and moved only: every box in it measures its own size and place. Drawn at no
    // size (scale(0)) each measured 0, and a chat growing while Home was away put its reader on
    // another row (2026-12-11).
    const transform = rule.match(/transform:\s*([^;]*?)\s*(?:!important)?\s*(?:;|$)/)?.[1];
    expect(transform).toMatch(/^translate\(-\d{5,}px,\s*-\d{5,}px\)$/);
    expect(rule, 'nothing that changes what a box of Home measures').not.toMatch(/\b(?:scale|matrix|zoom|rotate|skew|perspective)\b/);
    // Its scroll boxes stay what they are: nothing in it is taken out of the layout.
    expect(rule).not.toMatch(/display\s*:|content-visibility/);
  });

  it('the wrapper takes no inherited state from the markup either, in every engine and either way of the experiment', () => {
    const app = fs.readFileSync(path.join(WEB, 'App.tsx'), 'utf8');
    const at = app.lastIndexOf('<div', app.indexOf('ref={homeRef}'));
    const wrapper = app.slice(at, app.indexOf('>', at) + 1);
    expect(wrapper).toMatch(/className=\{isHome \? 'main-page-wrapper' : `main-page-wrapper \$\{HOME_AWAY_CLASS\}`\}/);
    expect(wrapper).not.toMatch(/\binert\b|style=/);
    expect(wrapper).toMatch(/aria-hidden=\{isHome \? undefined : true\}/);
  });

  it('no rule hides an element of hidden Home with visibility (that would take its scroll boxes down)', () => {
    // The one rule that hides by visibility and names something Home holds leaves Home out by its
    // wrapper's class that never changes, so a switch restyles nothing for it.
    const offenders: string[] = [];
    for (const file of walk(WEB, ['.css'])) {
      for (const d of scanCss(file, fs.readFileSync(file, 'utf8'))) {
        if (d.prop !== 'visibility' || !/hidden/.test(d.value)) continue;
        const sel = d.selectors.join(', ');
        if (/open-walnut-fullscreen-away/.test(sel) && !d.selectors.every((s) => /:not\(\.main-page-wrapper \*\)/.test(s))) offenders.push(`${path.relative(WEB, file)} :: ${sel}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the experiment stable_chat_scrollers no longer says it changes how Home hides', () => {
    // Home keeps its scroll boxes for everyone now; the experiment keeps a chat's own across a switch.
    const src = fs.readFileSync(path.join(ROOT, 'src/core/experimental.ts'), 'utf8');
    const at = src.indexOf("id: 'stable_chat_scrollers'");
    expect(src.slice(at, src.indexOf('default:', at))).not.toMatch(/Home, while another page shows/);
  });
});

describe('stopPast', () => {
  // Elements in document order: before Home, Home, after Home (compareDocumentPosition by index).
  const make = (order: number) => ({ order }) as unknown as HTMLElement;
  const home = {
    compareDocumentPosition: (el: { order: number }) => (el.order > 0 ? 4 /* FOLLOWING */ : 2 /* PRECEDING */),
  } as unknown as Element;
  const sidebar = make(-2);
  const rail = make(-1);
  const pageFirst = make(1);
  const pageLast = make(2);
  const stops = [sidebar, rail, pageFirst, pageLast];

  it('a Tab into hidden Home goes on to the first stop after it', () => {
    expect(stopPast(home, stops, false)).toBe(pageFirst);
  });

  it('a Shift+Tab into it goes back to the last stop before it', () => {
    expect(stopPast(home, stops, true)).toBe(rail);
  });

  it('with nothing on the far side it wraps around, and with no stops it is nobody', () => {
    expect(stopPast(home, [sidebar, rail], false)).toBe(sidebar);
    expect(stopPast(home, [pageFirst, pageLast], true)).toBe(pageLast);
    expect(stopPast(home, [], false)).toBeNull();
  });
});
