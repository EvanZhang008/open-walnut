/**
 * Hidden Home keeps its scroll boxes (experiment stable_chat_scrollers, web/src/utils/home-away.ts).
 *
 * In the macOS app WebKit takes a scroll box's scrolling node down while the box is
 * `visibility: hidden`, and keeps the node of one the reader scrolled by wheel for good, with its
 * layers. Home stays mounted behind every other page under `.main-page-wrapper-hidden`, which was
 * `visibility: hidden`: every visit to another page left one node behind per Home box he had
 * scrolled since he last came back (2026-12-10: about a dozen visits to Org in 12 hours, while the
 * Mac app's count went from 10 to 95 nodes). With the experiment on, the wrapper stays visible to the
 * engine, see-through and inert; off, it hides as before.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HOME_AWAY_CLASS, HOME_AWAY_KEPT_CLASS, homeAwayClass, insideAwayHome } from '../../web/src/utils/home-away';
import { scanCss, walk } from './css-scan';

const WEB = path.join(__dirname, '../../web/src');
const read = (p: string) => fs.readFileSync(path.join(WEB, p), 'utf8');
const decls = (file: string, selector: string) => scanCss(file, read(file)).filter((d) => d.selectors.join(', ') === selector);

describe('hidden Home, the kept way', () => {
  it('the wrapper class: as before with the experiment off, the kept class added with it on', () => {
    expect(homeAwayClass(false)).toBe(`main-page-wrapper ${HOME_AWAY_CLASS}`);
    expect(homeAwayClass(true)).toBe(`main-page-wrapper ${HOME_AWAY_CLASS} ${HOME_AWAY_KEPT_CLASS}`);
  });

  it('stays visible to the engine and see-through, over the same collapsed, unclickable wrapper', () => {
    const hidden = Object.fromEntries(decls('styles/globals.css', `.${HOME_AWAY_CLASS}`).map((d) => [d.prop, d.value]));
    expect(hidden).toMatchObject({ visibility: 'hidden !important', height: '0 !important', overflow: 'hidden !important', 'pointer-events': 'none !important' });
    const kept = Object.fromEntries(decls('styles/globals.css', `.${HOME_AWAY_CLASS}.${HOME_AWAY_KEPT_CLASS}`).map((d) => [d.prop, d.value]));
    expect(kept).toEqual({ visibility: 'visible !important', opacity: '0 !important' });
  });

  it('App sets the class and inert only while Home is away, the experiment on, in the Mac app', () => {
    // Only Mac desktop WebKit keeps a node (its scroll-end timer is Mac code): every other engine
    // keeps hiding Home by visibility, with no layers kept for nothing.
    const app = read('App.tsx');
    expect(app).toContain("const keepScrollers = useExperimental('stable_chat_scrollers');");
    expect(app).toContain('const keepHomeScrollers = keepScrollers && isMacDesktopWebKit();');
    expect(app).toMatch(/className=\{isHome \? 'main-page-wrapper' : homeAwayClass\(keepHomeScrollers\)\} inert=\{!isHome && keepHomeScrollers \? true : undefined\}/);
  });

  it('what the opacity does not cover is taken out: the top layer, and an away sheet keeps no area', () => {
    const rules = (file: string) => scanCss(file, read(file)).map((d) => `${d.selectors.join(', ')} { ${d.prop}: ${d.value} }`);
    expect(rules('styles/globals.css')).toEqual(expect.arrayContaining([
      `.${HOME_AWAY_KEPT_CLASS} :popover-open { display: none !important }`,
      `.${HOME_AWAY_KEPT_CLASS} dialog:modal { display: none !important }`,
    ]));
    expect(rules('styles/fullscreen-tab.css')).toContain(`html .${HOME_AWAY_KEPT_CLASS} .open-walnut-fullscreen-away { clip-path: inset(50%) !important }`);
  });

  it('no rule hides a kept Home\'s descendants with visibility (that would take their boxes down again)', () => {
    // A rule that hides by visibility and names something Home holds must leave the kept wrapper out.
    const offenders: string[] = [];
    for (const file of walk(WEB, ['.css'])) {
      for (const d of scanCss(file, fs.readFileSync(file, 'utf8'))) {
        if (d.prop !== 'visibility' || !/hidden/.test(d.value)) continue;
        const sel = d.selectors.join(', ');
        if (/open-walnut-fullscreen-away/.test(sel) && !/:not\(\.main-page-wrapper-kept-scrollers \*\)/.test(sel)) offenders.push(`${path.relative(WEB, file)} :: ${sel}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('insideAwayHome reads the class, whichever way Home is hidden', () => {
    const at = (cls: string | null) => ({ closest: (s: string) => (cls && s === `.${HOME_AWAY_CLASS}` ? { className: cls } : null) }) as unknown as Element;
    expect(insideAwayHome(at(HOME_AWAY_CLASS))).toBe(true);
    expect(insideAwayHome(at(null))).toBe(false);
    expect(insideAwayHome(null)).toBe(false);
  });

  it('every check that leaves hidden content out by visibility also leaves kept hidden Home out', () => {
    // With the experiment on, hidden Home is visibility: visible: a check reading visibility alone
    // would count it as shown. It reads the class too (insideAwayHome) or opacity (opacityProperty).
    const misses: string[] = [];
    for (const file of walk(WEB, ['.ts', '.tsx'])) {
      const src = fs.readFileSync(file, 'utf8');
      if (!/visibilityProperty:\s*true/.test(src)) continue;
      if (/insideAwayHome\(/.test(src) || /opacityProperty:\s*true/.test(src)) continue;
      misses.push(path.relative(WEB, file));
    }
    expect(misses).toEqual([]);
  });

  it('every comparison of a computed visibility leaves kept hidden Home out, or says why it need not', () => {
    // Each comparison has insideAwayHome within the 8 lines before it, or is counted here with why
    // it cannot meet Home while it is away (inert: no pointer, no focus, no selection in it).
    const NEED_NOT: Record<string, [number, string]> = {
      'utils/scroller-census.ts': [1, 'reads boxes the reader scrolled, to say how each was lost'],
      'utils/overlay-exit.ts': [1, 'reads the inline style of the overlay it is closing'],
      'utils/session-open-latency.ts': [2, 'the style fallback after the class check, and the bodies of a panel already in the viewport'],
      'utils/truncation-peek-find.ts': [2, 'the text under the pointer, and the cut texts of the row under it'],
      'components/board/kanban/KanbanCard.tsx': [1, 'looks for a focus target inside the card the reader is on'],
      'components/sessions/SheetWidthEdges.tsx': [1, 'an away sheet is hidden by its own class, which it reads first'],
      'components/notes/NotesBubbleMenu.tsx': [1, 'reads the editor the reader is selecting in'],
    };
    const COMPARE = /\.visibility\s*[!=]==\s*['"](hidden|visible)['"]/;
    const now: Record<string, number> = {};
    for (const file of walk(WEB, ['.ts', '.tsx'])) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      let n = 0;
      lines.forEach((l, i) => { if (COMPARE.test(l) && !lines.slice(Math.max(0, i - 8), i + 1).join('\n').includes('insideAwayHome(')) n++; });
      if (n) now[path.relative(WEB, file)] = n;
    }
    expect(now, 'Read hidden Home by its class (utils/home-away.ts insideAwayHome) beside the comparison, or count it in NEED_NOT with why')
      .toEqual(Object.fromEntries(Object.entries(NEED_NOT).map(([f, [n]]) => [f, n])));
  });

  it('the experiment says what it does to Home', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/experimental.ts'), 'utf8');
    const at = src.indexOf("id: 'stable_chat_scrollers'");
    expect(src.slice(at, src.indexOf('default:', at))).toMatch(/Home, while another page shows, also keeps every scroll box/);
  });
});
