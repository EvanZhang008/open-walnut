/**
 * A dialog's words and keys stand one distance from its two sides: `--dialog-inset`
 * (web/src/styles/overlay-family.css).
 *
 * 2026-12-21, measured in the browser on every dialog a spec opens: the family's panel
 * (`.app-modal`) padded 22 px, and eleven dialogs padded by a number of their own, 12 to 20 px
 * (the task picker of a letter 12, the unsubscribe plan, the org chart's question and the old
 * drawing pad 16, the commit view, the import, a plugin's dialog and the avatar 18, a settings
 * detail, the router's settings and the drawing libraries 20). Nothing read a dialog's sides, so
 * each new dialog picked its own.
 *
 * The rule, read from the source:
 *   - a dialog's panel (the element with `wn-dialog`) pads its sides by the inset, or by nothing;
 *   - a panel that pads nothing names its parts in PARTS, and each part pads (or, a row set in by
 *     a margin, is set in) by the inset;
 *   - a head or a foot (`wn-dialog-head`, `wn-dialog-foot`) of a panel that pads nothing pads its
 *     sides by the inset or by nothing; in a panel that pads, it pads its sides by nothing, or runs
 *     out to the panel's edges (`margin: var(--dialog-bleed)`) and pads by the inset in that rule.
 * Rules for a phone's sheet (a width query of 768 px or less, `[data-sheet]`, `.is-phone-layer`)
 * are another layout and are not read. A viewer, a reader, a palette, a terminal, an app in a
 * frame and a sheet as large as the window are other kinds (OTHER_KIND, each with why).
 * In the browser: `expectDialogInset` (tests/e2e/browser/dialog-title.ts).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk, type Decl } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { stripComments } from './source-text-scan';
import { classWords, classesOf, elementEnd, subjectOf, valueParts } from './class-words-scan';

const TOKEN = 'var(--dialog-inset)';
/** The margin that sets a head or a foot out to the edges of a panel that pads. */
const BLEED = 'var(--dialog-bleed)';
/** The family's classes for a head and a foot: a rule may style them under a panel's own class. */
const HEAD_OR_FOOT = ['wn-dialog-head', 'wn-dialog-foot', 'app-modal-actions'];
/** Words on a panel that are the family's, not the dialog's own. */
const FAMILY = new Set(['wn-dialog', 'wn-glass', 'app-modal']);
/** A word that says a state of the panel, not which dialog it is. */
const STATE = /^(?:is|has)-/;

/** Panels that are not a dialog of words and keys, by a class of their own, each with why. */
const OTHER_KIND: Record<string, string> = {
  'file-viewer-panel': 'a viewer as large as the window: a file under a tool bar',
  'hib-reader': 'a reader: a letter at reading width, with a reader\'s margins',
  'notes-popup-container': 'the notes editor in a sheet: a page under a tool bar',
  'org-sheet': 'the org chart in a sheet as large as the window',
  'wf-modal': 'a viewer (a transcript, the background tasks, a task): a pane under a tool bar',
  'raw-view': 'a viewer of raw text: a code block under a tool bar',
  'plan-popup-container': 'a reader: a plan at reading width, with a reader\'s margins',
  'notes-cmdk': 'a command palette: a field and a list of rows from edge to edge',
  'drawing-app-dialog': 'the drawing app in a frame: the app pads itself',
  'session-terminal-panel': 'a terminal in a floating window: its tabs and its screen run from edge to edge',
};

/**
 * Panels that pad nothing themselves (a head with a rule under it, a body that scrolls), by their
 * own class: the selectors of the parts that stand at the inset, as the style sheet writes them.
 */
const PARTS: Record<string, string[]> = {
  'settings-detail-dialog': ['.settings-detail-dialog-head', '.settings-detail-dialog-body'],
  'router-settings-dialog': ['.router-settings-dialog-head', '.router-settings-dialog .org-router-settings-body'],
  'org-avatar-dialog': ['.org-avatar-head', '.org-avatar-who', '.org-avatar-tabs', '.org-avatar-body', '.org-avatar-foot'],
  'pw-modal': ['.pw-modal-head', '.pw-modal-body'],
  'plugin-dialog': ['.plugin-dialog-header', '.plugin-dialog-body'],
  'drawing-library-dialog': ['.drawing-library-head', '.drawing-library-note', '.drawing-library-list', '.drawing-library-foot'],
};

interface Panel { file: string; line: number; own: string[]; family: boolean; heads: string[]; feet: string[] }

/**
 * Every dialog panel of one file (an element with `wn-dialog`): its own classes, whether it is
 * the family's panel (`app-modal`), and the classes of the heads and feet written inside it.
 */
function panelsIn(file: string, src: string): Panel[] {
  const code = stripComments(src);
  const tags = [...code.matchAll(/<[a-z][\w]*\b(?:=>|[^<>])*?className=/g)].flatMap((m) => {
    const tag = /^<[a-z][\w]*\b(?:=>|[^<>])*?>/.exec(code.slice(m.index!))?.[0];
    return tag ? [{ at: m.index!, words: classWords(tag) }] : [];
  });
  const own = (words: string[], family: string) => words.filter((w) => w !== family && w !== 'app-modal-actions');
  return tags.filter((t) => t.words.includes('wn-dialog')).map((t) => {
    const end = elementEnd(code, t.at);
    const inside = tags.filter((x) => x.at > t.at && x.at < end);
    return {
      file,
      line: code.slice(0, t.at).split('\n').length,
      own: t.words.filter((w) => !FAMILY.has(w) && !STATE.test(w)),
      family: t.words.includes('app-modal'),
      heads: inside.filter((x) => x.words.includes('wn-dialog-head')).flatMap((x) => own(x.words, 'wn-dialog-head')),
      feet: inside.filter((x) => x.words.includes('wn-dialog-foot')).flatMap((x) => own(x.words, 'wn-dialog-foot')),
    };
  });
}

/** The right and the left of a `padding` or `margin` value. */
function sides(value: string): [string, string] {
  const p = valueParts(value);
  const right = p[1] ?? p[0] ?? '';
  return [right, p[3] ?? right];
}

const isZero = (v: string) => /^0(?:px)?$/.test(v);
/** A rule for a phone's sheet: under a width query of 768 px or less, or on the phone's layer. */
const phone = (d: Decl) => d.atRules.some((a) => [...a.matchAll(/max-width:\s*(\d+)px/g)].some((m) => Number(m[1]) <= 768)) || d.selectors.some((s) => /\[data-sheet|\.is-phone-layer/.test(s));
/** A rule for the desktop dialog. Any other at-rule (a wider query, a container, a feature) is read. */
const plain = (d: Decl) => !phone(d);
/** The classes of the element each rule styles, read once per rule: every dialog asks every rule. */
const subjects = new WeakMap<Decl, Set<string>>();
function names(d: Decl, cls: string): boolean {
  let of = subjects.get(d);
  if (!of) subjects.set(d, of = new Set(d.selectors.flatMap((s) => classesOf(subjectOf(s.trim())))));
  return of.has(cls);
}
const where = (d: Decl) => `${d.file}:${d.line} ${d.selectors.join(', ')} { ${d.prop}: ${d.value} }`;

/** The side values a declaration sets, when it pads: `padding`, or one side of it. */
function padSides(d: Decl): string[] {
  if (d.prop === 'padding') return sides(d.value);
  if (d.prop === 'padding-inline') { const p = valueParts(d.value); return [p[0] ?? '', p[1] ?? p[0] ?? '']; }
  return d.prop === 'padding-left' || d.prop === 'padding-right' || d.prop === 'padding-inline-start' || d.prop === 'padding-inline-end' ? [d.value.trim()] : [];
}

/** The side values a declaration sets, when it sets a margin: `margin`, or one side of it. */
function marginSides(d: Decl): string[] {
  if (d.prop === 'margin') return sides(d.value);
  if (d.prop === 'margin-inline') { const p = valueParts(d.value); return [p[0] ?? '', p[1] ?? p[0] ?? '']; }
  return d.prop === 'margin-left' || d.prop === 'margin-right' || d.prop === 'margin-inline-start' || d.prop === 'margin-inline-end' ? [d.value.trim()] : [];
}

/** Declarations on `cls` that pad a side by something other than the inset or nothing. */
function oddPads(decls: readonly Decl[], cls: string): string[] {
  return decls.filter((d) => plain(d) && names(d, cls) && padSides(d).some((v) => v !== TOKEN && !isZero(v))).map(where);
}

/**
 * What is wrong with the heads and feet of a panel that pads its own sides: each rule that styles
 * one (by the part's own class, or by the family's class under one of the panel's) pads its sides
 * by nothing, or sets the part out to the panel's edges and pads by the inset.
 */
function headFootBreaks(decls: readonly Decl[], panel: Panel): string[] {
  const own = [...panel.heads, ...panel.feet];
  const under = (d: Decl) => d.selectors.some((s) => panel.own.some((c) => classesOf(s).includes(c)));
  const rules = new Map<string, Decl[]>();
  for (const d of decls) {
    if (!plain(d) || !(own.some((c) => names(d, c)) || (HEAD_OR_FOOT.some((c) => names(d, c)) && under(d)))) continue;
    const key = `${d.file} ${d.atRules.join(' ')} ${d.selectors.join(', ')}`;
    rules.set(key, [...(rules.get(key) ?? []), d]);
  }
  const out: string[] = [];
  for (const rule of rules.values()) {
    const pads = rule.flatMap(padSides);
    const margins = rule.flatMap(marginSides);
    const flat = pads.every(isZero) && margins.every((v) => isZero(v) || v === 'auto' || v === BLEED);
    const bleeds = pads.length > 0 && pads.every((v) => v === TOKEN) && margins.length > 0 && margins.every((v) => v === BLEED);
    const at = rule.find((d) => padSides(d).length > 0 || marginSides(d).length > 0);
    if (!flat && !bleeds && at) out.push(`${at.file}:${at.line} ${at.selectors.join(', ')}: in a panel that pads, a head or a foot pads its sides by nothing, or has margin ${BLEED} and pads by the inset`);
  }
  return out;
}

/**
 * Whether the panel's own rules leave its sides unpadded: the last one that pads says. Last in
 * the order the sheets are read, not in the cascade's: a rule that names more classes and stands
 * earlier wins in the browser, and `expectDialogInset` is what sees that.
 */
function padsNothing(decls: readonly Decl[], panel: Panel): boolean {
  const own = decls.filter((d) => plain(d) && d.prop === 'padding' && panel.own.some((c) => names(d, c)));
  const last = own.at(-1);
  return last ? sides(last.value).every(isZero) : !panel.family;
}

/** What is wrong with one part of a panel that pads nothing: the rule with exactly this selector sets it in by the inset. */
function partBreaks(decls: readonly Decl[], selector: string): string[] {
  const mine = decls.filter((d) => plain(d) && d.selectors.some((s) => s.trim() === selector));
  const set = (prop: string) => mine.filter((d) => d.prop === prop).at(-1);
  const [pad, margin] = [set('padding'), set('margin')];
  const by = (d: Decl | undefined) => (d ? sides(d.value) : ['0', '0']);
  const padded = by(pad).every((v) => v === TOKEN) && by(margin).every(isZero);
  const setIn = by(margin).every((v) => v === TOKEN) && by(pad).every(isZero);
  if (mine.length === 0) return [`${selector}: no such rule`];
  return padded || setIn ? [] : [`${selector}: its sides are ${pad ? `padding ${pad.value}` : 'unpadded'}${margin ? `, margin ${margin.value}` : ''}, not the inset`];
}

/** What is wrong with one dialog's sides. */
function insetBreaks(decls: readonly Decl[], panel: Panel, parts: Readonly<Record<string, string[]>>): string[] {
  const at = `${panel.file}:${panel.line}`;
  const out = panel.own.flatMap((c) => oddPads(decls, c));
  if (!padsNothing(decls, panel)) return [...out, ...headFootBreaks(decls, panel)];
  out.push(...[...panel.heads, ...panel.feet].flatMap((c) => oddPads(decls, c)));
  const listed = panel.own.find((c) => c in parts);
  if (!listed) return [...out, `${at} ${panel.own.join(' ') || '(no class of its own)'}: the panel pads nothing, and its parts are not named in PARTS`];
  // Each part by the rule that names it, and by every rule on the part's own class. A part named
  // under the panel (`.x-dialog .shared-body`) is shared with a page: only its rules under the panel.
  return [...new Set([...out, ...parts[listed]!.flatMap((s) => {
    const cls = classesOf(subjectOf(s)).at(-1)!;
    const read = s.trim() === `.${cls}` ? decls : decls.filter((d) => d.selectors.some((x) => classesOf(x).includes(listed)));
    return [...partBreaks(decls, s), ...oddPads(read, cls)];
  })])];
}

describe('dialog sides: one inset', () => {
  const sources = walk(WEB_SRC, ['.tsx'])
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .sort()
    .map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
  const all = walk(WEB_SRC, ['.css']).sort().flatMap((f) => scanCss(path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
  // Only what sets a side: the scan is of every rule of the app, once per dialog.
  const decls = all.filter((d) => /^(?:padding|margin)/.test(d.prop));
  const panels = sources.flatMap((s) => panelsIn(s.file, s.src));
  const other = (p: Panel) => p.own.find((c) => c in OTHER_KIND);
  const dialogs = panels.filter((p) => !other(p));

  it('reads the dialogs of the app', () => {
    expect(panels.length).toBeGreaterThanOrEqual(44);
    expect(dialogs.length).toBeGreaterThanOrEqual(32);
    expect(dialogs.filter((p) => padsNothing(decls, p)).length).toBeGreaterThanOrEqual(6);
  });

  it('the inset is one number, and the family\'s panel pads by it', () => {
    const token = all.filter((d) => d.prop === '--dialog-inset');
    expect(token.map((d) => `${d.file} ${d.value.trim()}`)).toEqual(['styles/overlay-family.css 22px']);
    const family = decls.filter((d) => plain(d) && d.prop === 'padding' && d.selectors.some((s) => s.trim() === '.app-modal'));
    expect(family.map((d) => sides(d.value))).toEqual([[TOKEN, TOKEN]]);
    expect(all.filter((d) => d.prop === '--dialog-bleed').map((d) => d.value.trim())).toEqual(['calc(-1 * var(--dialog-inset))']);
    // The family's own rules for a head and a foot pad no side: the panel does.
    const bare = decls.filter((d) => plain(d) && d.selectors.some((s) => classesOf(s).every((c) => HEAD_OR_FOOT.includes(c)) && classesOf(s).length > 0));
    expect(bare.filter((d) => [...padSides(d), ...marginSides(d)].some((v) => !isZero(v) && v !== 'auto')).map(where)).toEqual([]);
  });

  it('a dialog pads its sides by the inset: the panel, or each part of a panel that pads nothing', () => {
    const breaks = [...new Set(dialogs.flatMap((p) => insetBreaks(decls, p, PARTS)))];
    expect(breaks, 'a dialog\'s side padding is var(--dialog-inset), on the panel or on each part of a panel that pads nothing (PARTS). A viewer, a reader or a palette joins OTHER_KIND with why').toEqual([]);
  });

  it('each listed panel is still there, and still of its kind', () => {
    const owned = new Set(panels.flatMap((p) => p.own));
    expect(Object.keys(OTHER_KIND).filter((c) => !owned.has(c)), 'gone: take it out of OTHER_KIND').toEqual([]);
    const unpadded = new Set(dialogs.filter((p) => padsNothing(decls, p)).flatMap((p) => p.own));
    expect(Object.keys(PARTS).filter((c) => !unpadded.has(c)), 'the panel pads itself now, or is gone: take it out of PARTS').toEqual([]);
    for (const why of Object.values(OTHER_KIND)) expect(why.length).toBeGreaterThan(20);
  });

  it('finds a panel, a head, a foot or a part that pads by a number of its own', () => {
    const tsx = [
      '<div className="app-modal a-dialog wn-dialog"><div className="a-head wn-dialog-head" /><div className="app-modal-actions a-foot wn-dialog-foot" /></div>',
      '<div className={`b-dialog wn-dialog${phone ? \' is-sheet\' : \'\'}`}><header className="b-head wn-dialog-head" /><div className="b-body" /></div>',
      '{/* <div className="c-dialog wn-dialog" /> in a comment */}',
    ].join('\n');
    const [a, b] = panelsIn('x.tsx', tsx);
    expect(panelsIn('x.tsx', tsx)).toHaveLength(2);
    expect(a).toEqual({ file: 'x.tsx', line: 1, own: ['a-dialog'], family: true, heads: ['a-head'], feet: ['a-foot'] });
    expect(b).toEqual({ file: 'x.tsx', line: 2, own: ['b-dialog'], family: false, heads: ['b-head'], feet: [] });
    const sheet = (css: string) => scanCss('a.css', css);
    const parts = { 'b-dialog': ['.b-head', '.b-dialog .b-body'] };
    // The family's panel with nothing of its own, and one that repeats the inset.
    expect(insetBreaks(sheet('.a-head { padding: 0 0 8px; }'), a!, parts)).toEqual([]);
    expect(insetBreaks(sheet('.a-dialog { padding: 16px var(--dialog-inset) 14px; }'), a!, parts)).toEqual([]);
    // A number of its own: on the panel, on a head, on a foot, on one side alone.
    expect(insetBreaks(sheet('.app-modal.a-dialog { padding: 16px 18px 14px; }'), a!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet('.a-head { padding: 12px 20px; }'), a!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet('.a-dialog > .a-foot { padding-right: 12px; }'), a!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet('.a-dialog { padding: 20px var(--dialog-inset) 16px 12px; }'), a!, parts)).toHaveLength(1);
    // A phone's sheet is another layout; a wider query, or one that is not about width, is the desktop's.
    expect(insetBreaks(sheet('@media (max-width: 600px) { .a-dialog { padding: 12px; } }\n.a-dialog[data-sheet=\'true\'] { padding: 12px 16px; }\n.is-phone-layer .a-dialog { padding: 12px; }'), a!, parts)).toEqual([]);
    expect(insetBreaks(sheet('@media (min-width: 900px) { .a-dialog { padding: 12px; } }'), a!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet('@media (pointer: coarse) { .a-head { padding: 0 12px; } }'), a!, parts)).toHaveLength(1);
    // In a panel that pads: a head or a foot styled by the family's class under the panel's, a head
    // that pads by the inset again (its words would stand at twice the inset), a bleed by a number.
    expect(insetBreaks(sheet('.app-modal.a-dialog > .wn-dialog-foot { padding: 12px 18px 16px; }'), a!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet('.a-head { padding: 12px var(--dialog-inset); }'), a!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet('.a-head { margin: -20px -22px 0; padding: 20px var(--dialog-inset) 6px; }'), a!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet('.a-head { margin: -20px var(--dialog-bleed) 0; padding: 20px var(--dialog-inset) 6px; }\n.a-dialog.is-split > .wn-dialog-foot { margin: 0 var(--dialog-bleed) -16px; }\n.a-foot { margin-left: auto; }'), a!, parts)).toEqual([]);
    // A panel that pads nothing: its parts are named, and each stands at the inset.
    const right = '.b-head { padding: 12px var(--dialog-inset); }\n.b-dialog .b-body { padding: 16px var(--dialog-inset) 20px; }';
    expect(insetBreaks(sheet(right), b!, parts)).toEqual([]);
    expect(insetBreaks(sheet(right), b!, {})).toHaveLength(1);
    expect(insetBreaks(sheet(right.replace('16px var(--dialog-inset) 20px', '16px 20px 20px')), b!, parts)).not.toEqual([]);
    // A part under another selector, or by one side alone.
    expect(insetBreaks(sheet(`${right}\n.b-dialog.is-wide .b-body { padding: 4px 18px; }`), b!, parts)).toHaveLength(1);
    expect(insetBreaks(sheet(`${right}\n.b-head { padding-left: 8px; }`), b!, parts)).toHaveLength(1);
    // A part shared with a page keeps the page's own rule.
    expect(insetBreaks(sheet(`${right}\n.b-body { padding: 0 20px 16px 38px; }`), b!, parts)).toEqual([]);
    expect(insetBreaks(sheet('.b-head { padding: 12px var(--dialog-inset); }'), b!, parts)).toEqual(['.b-dialog .b-body: no such rule']);
    // A row set in by its margin, not by padding; never by both.
    expect(insetBreaks(sheet('.b-head { margin: 6px var(--dialog-inset) 6px; }\n.b-dialog .b-body { padding: 0 var(--dialog-inset); }'), b!, parts)).toEqual([]);
    expect(insetBreaks(sheet('.b-head { margin: 6px var(--dialog-inset) 6px; padding: 0 var(--dialog-inset); }\n.b-dialog .b-body { padding: 0 var(--dialog-inset); }'), b!, parts)).toHaveLength(1);
    // A panel of its own that pads itself is not asked for parts.
    expect(insetBreaks(sheet('.b-dialog { padding: 20px var(--dialog-inset) 16px; }'), b!, {})).toEqual([]);
  });
});
