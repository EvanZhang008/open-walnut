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

  it('App sets the class and inert only while Home is away and the experiment is on', () => {
    const app = read('App.tsx');
    expect(app).toContain("useExperimental('stable_chat_scrollers')");
    expect(app).toMatch(/className=\{isHome \? 'main-page-wrapper' : homeAwayClass\(keepScrollers\)\} inert=\{!isHome && keepScrollers \? true : undefined\}/);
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

  it('the experiment says what it does to Home', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/experimental.ts'), 'utf8');
    const at = src.indexOf("id: 'stable_chat_scrollers'");
    expect(src.slice(at, src.indexOf('default:', at))).toMatch(/Home, while another page shows, also keeps every scroll box/);
  });
});
