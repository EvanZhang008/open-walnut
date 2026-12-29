/**
 * On a phone a control takes its 44 px tap from the rule at its component's one definition, never
 * from a screen's own (standard.md "A finger on a phone"): a family key keeps its drawing (28 or
 * 34 px) and gets a centred 44 px target (buttons.css). A screen that sizes EVERY button under it
 * (`.some-page :is(button, ...) { min-height: 44px }`) redraws the family's keys as 44 px capsules,
 * unlike every other page: until 2026-12-25 the Routines page did, and its Run now / Edit / Delete,
 * its chips and its Cancel / Create were all 44 px tall, its fields 44 where the phone's are 46.
 *
 * This guard finds every phone rule that gives a bare `button` (no class of its own) a 44 px
 * height. Such a rule leaves the family's keys out (`:not(.btn ...)`), or is listed below with why.
 * A NEW blanket rule fails here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk, scanCss, type Decl } from './css-scan';

const ROOT = join(__dirname, '..', '..');
const WEB = join(ROOT, 'web', 'src');
const rel = (p: string) => relative(ROOT, p).split('\\').join('/');
const decls: Decl[] = walk(WEB, ['.css']).flatMap((f) => scanCss(rel(f), readFileSync(f, 'utf8')));

/** A screen's own blanket rule that stays for now, with why. Burn the list down, never add to it lightly. */
const NOT_WALKED = "a screen's own rule from before the family's target; its keys are still drawn 44 px, the screen is not walked yet";
const LISTED: Record<string, string> = {
  '.is-phone-layer .tdp-footer button': NOT_WALKED,
  'html body .notification-panel.nfc-panel-wide .notification-panel-header button': NOT_WALKED,
  'html body .notification-panel.nfc-panel-wide .nfc-quiet-toggle button': NOT_WALKED,
  'html body .notification-panel.nfc-panel-wide .notification-feed-item button': NOT_WALKED,
  '.notification-panel li.hpb-row :is(button, a[href], [role=\'button\'])': NOT_WALKED,
  '.app-shell-navigation .cal-toolbar .cal-nav-btns button': NOT_WALKED,
  '.app-shell-navigation .cal-grid-controls button': NOT_WALKED,
  '.app-shell-navigation .navigation-heading :is(button, [role=button])': "the phone's top bar: its menu and bell are the bar's own keys",
  ".app-shell-navigation .task-board-pane :is(button, [role='button'], [role='tab']):not(.kanban-card, .kanban-card *)": NOT_WALKED,
  '.app-shell.app-shell-navigation .page-search-row :is(button, a.btn):not(.wn-field *)': NOT_WALKED,
  '.empty-state-actions > button': "the empty state's own definition (a family part, not a screen)",
  ".app-shell-navigation .ask-card:where(:not(.thread-light > .ask-card)) :is(button, [role='button'], a[href], input:not([type='hidden'], [type='checkbox'], [type='radio']), textarea, select)": "the ask card's own definition (a family part, not a screen)",
};

const isPhone = (d: Decl, sel: string) => /\.app-shell-navigation|\.is-phone-layer/.test(sel) || d.atRules.some((a) => /max-width:\s*\d+px/.test(a));
const sizes44 = (d: Decl) => (d.prop === 'min-height' || d.prop === 'height') && /^(4[4-9]|[5-9]\d)px$/.test(d.value);

/** The selector's subject (its last compound) names a bare `button`: directly, or inside `:is(...)` / `:where(...)`. */
function bareButtonSubject(sel: string): boolean {
  // The last compound: split on combinators outside parentheses.
  let depth = 0; let cut = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (c === '(') depth++; else if (c === ')') depth--;
    else if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~')) cut = i + 1;
  }
  const subject = sel.slice(cut);
  if (/^button(?![\w.#\[-])/.test(subject)) return true; // `button`, `button:hover`
  const m = subject.match(/^:(?:is|where)\(([^)]*(?:\([^)]*\)[^)]*)*)\)/);
  return !!m && m[1].split(',').some((part) => /^\s*button\s*$/.test(part));
}
const leavesFamilyOut = (sel: string) => /:not\([^)]*\.btn\b/.test(sel);

describe("no screen sizes the family's keys on a phone", () => {
  const blanket = new Map<string, string>();
  for (const d of decls) {
    if (!sizes44(d)) continue;
    for (const sel of d.selectors) {
      if (!isPhone(d, sel) || !bareButtonSubject(sel) || leavesFamilyOut(sel)) continue;
      blanket.set(sel, `${d.file}:${d.line}`);
    }
  }

  it('the scan reads a blanket rule and its exemption (it is not blind)', () => {
    expect(bareButtonSubject(".app-shell-navigation .x :is(button, [role='button'])")).toBe(true);
    expect(bareButtonSubject('.app-shell-navigation .x > button')).toBe(true);
    expect(bareButtonSubject('.app-shell-navigation button.session-delivery-meta')).toBe(false);
    expect(bareButtonSubject('.app-shell-navigation .x .btn')).toBe(false);
    expect(leavesFamilyOut(".app-shell-navigation .routines-view :is(button, [role='button']):not(.btn, .toggle-switch)")).toBe(true);
  });

  it("the Routines page sizes only its own rows by name, never a bare button, input or select", () => {
    const routines = decls.filter((d) => sizes44(d) && d.selectors.some((s) => s.includes('.routines-view')));
    expect(routines.length).toBeGreaterThan(0);
    const blanketHere = routines.flatMap((d) => d.selectors.filter((s) => s.includes('.routines-view'))
      .filter((s) => bareButtonSubject(s) || /(^|[\s>+~(,])(input|select)(?![\w-])/.test(s))
      .map((s) => `${d.file}:${d.line} ${s}`));
    expect(blanketHere).toEqual([]);
  });

  it('every blanket rule is listed with why', () => {
    const unlisted = [...blanket].filter(([sel]) => !(sel in LISTED)).map(([sel, at]) => `${at} ${sel}`);
    expect(unlisted, "a screen's rule sizes every button under it, the family's keys included: leave them out with :not(.btn), or list the rule with why").toEqual([]);
  });

  it('every listed rule still exists', () => {
    expect(Object.keys(LISTED).filter((sel) => !blanket.has(sel))).toEqual([]);
  });
});
