/**
 * A dialog's close key stands where its title stands: level with the title's first line, and as
 * far from the dialog's right edge as the head's first part is from its left.
 *
 * 2026-12-21, the UI audit, measured on sixteen dialog heads (`wn-dialog-head`): in three dialogs
 * whose head has a line of words under its title (Memory & instructions, What it reads, Usage &
 * Budget) the close key stood 10 and 11 px below the title's line, because the head centred the
 * key against both lines; and in three heads the key stood nearer the edge than the title (a
 * router's settings 19 px against 21, a Settings detail 13 against 21, the avatar dialog 16
 * against 18 by its style). The user, 2026-11-23, of a header whose parts stood at three
 * heights: "why this 3 part not aligned".
 *
 * Two things are read here.
 *  - A head whose title can take a second line, or has something under it, keeps its key at the
 *    top by the header rule's `data-fit-top` (web/src/styles/header-fit.css: the title's first
 *    line stands on the key's centre line). Such a head is found by its markup: its title wears
 *    `wn-title` or a class a style sheet lets wrap, or stands in a wrapper (at any depth inside
 *    the head) that holds another element after the title's branch.
 *  - A head's own style pads its two sides alike: a `padding` of four values whose second and
 *    fourth differ, a `padding-inline` of two different values, or one side set alone.
 *
 * What this does not see: a head whose class is built at run time, a title or a second line
 * drawn by a component, a title with an attribute that holds markup (its tag cannot be read), a
 * side moved by a margin or by a child's own padding, an inline style, and a wrapper whose second
 * child stands beside the title and not under it (listed in SAME_LINE with why). The places
 * themselves are measured in the browser: tests/e2e/browser/dialog-title.ts
 * (`expectDialogHeadLine`, which `expectDialogTitleType` runs for a title that stands in a head).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk, type Decl } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { stripComments } from './source-text-scan';
import { besideIn, classWords, classesOf, elementEnd, subjectOf, valueParts } from './class-words-scan';

const HEAD_CLASS = 'wn-dialog-head';
const TITLE = /(?<![\w-])(?:app-modal-title|data-fit-title)(?![\w-])/;
/** An open, a closing or a self-closed tag (an arrow's `=>` in an attribute is not its end). */
const TAG = /<(\/?)([A-Za-z][\w.]*)\b((?:=>|[^<>])*?)(\/?)>/g;

interface HeadEl { file: string; line: number; own: string; under: boolean; wraps: boolean; top: boolean }

/** The classes a style sheet lets wrap: a rule sets `white-space` to a wrapping value on them. */
function wrappingClasses(decls: readonly Decl[]): Set<string> {
  const out = new Set<string>();
  for (const d of decls) {
    if (d.prop !== 'white-space' || !/^(?:normal|pre-wrap|pre-line|break-spaces)\b/.test(d.value.trim())) continue;
    for (const raw of d.selectors) for (const c of classesOf(subjectOf(raw.trim()))) out.add(c);
  }
  return out;
}

/**
 * Every dialog head of one file whose title can be read: whether something stands after the
 * title's branch in a wrapper inside the head (a line under it, usually), whether the title is
 * one that wraps (`wn-title`, or one of the `wrapping` classes), and whether the head keeps its
 * key at the top.
 */
function headsIn(file: string, src: string, wrapping: ReadonlySet<string> = new Set()): HeadEl[] {
  const code = stripComments(src);
  const out: HeadEl[] = [];
  for (const m of code.matchAll(/<[a-z][\w]*\b(?:=>|[^<>])*?className=/g)) {
    const open = m.index!;
    const tag = /^<[a-z][\w]*\b(?:=>|[^<>])*?>/.exec(code.slice(open))?.[0];
    if (!tag) continue;
    const classes = classWords(tag);
    if (!classes.includes(HEAD_CLASS)) continue;
    const end = elementEnd(code, open);
    if (end < 0) continue;
    const inner = code.slice(open + tag.length, end);
    const at = inner.search(TITLE);
    if (at < 0) continue;
    const titleOpen = inner.lastIndexOf('<', at);
    // The title's wrappers inside the head, outermost first: opened and not closed before it.
    const stack: number[] = [];
    for (const t of inner.slice(0, titleOpen).matchAll(TAG)) {
      if (t[1]) stack.pop();
      else if (!t[4]) stack.push(t.index!);
    }
    // Something after the title's branch in one of them, from the title outwards (a row of an
    // icon and the title, then a line under that row).
    let branchEnd = elementEnd(inner, titleOpen);
    let under = false;
    for (const wrapper of [...stack].reverse()) {
      const wrapperEnd = elementEnd(inner, wrapper);
      if (branchEnd < 0 || wrapperEnd < 0) break;
      if (/<[A-Za-z]/.test(inner.slice(branchEnd, wrapperEnd))) { under = true; break; }
      branchEnd = wrapperEnd;
    }
    const titleClasses = classWords(/^<[A-Za-z][\w.]*\b(?:=>|[^<>])*?>/.exec(inner.slice(titleOpen))?.[0] ?? '');
    out.push({
      file,
      line: code.slice(0, open).split('\n').length,
      own: classes.filter((c) => c !== HEAD_CLASS).join('.') || HEAD_CLASS,
      under,
      wraps: titleClasses.includes('wn-title') || titleClasses.some((c) => wrapping.has(c)),
      top: /\sdata-fit-top\b/.test(tag),
    });
  }
  return out;
}

/**
 * Heads whose title's wrapper holds a second element that stands beside the title, on its line,
 * by `file | the head's classes`, each with what it is. A right layout, not a debt: a new one
 * joins with what stands beside its title.
 */
const SAME_LINE: Record<string, string> = {
  'components/sessions/SessionRawView.tsx | raw-view-bar': 'the raw view\'s bar: the session\'s id stands after the title on the same line (one inline row, the head\'s first child)',
  'components/sessions/WorkflowTranscriptModal.tsx | wf-modal-header': 'a transcript\'s bar: its live dot and its counts stand after the title on the same line (one inline row)',
};

/**
 * Heads that hold their dialog's close key under a class of their own, by
 * `file | the head's class`, each with why it is not the family's head. Their sides are read
 * as a head's.
 */
const HEAD_BY_ANOTHER_NAME: Record<string, string> = {
  'components/drawing/LibraryBrowser.tsx | drawing-library-head': 'a head that is a tool row: the title, a search field that takes the room, then the key (the family\'s head gives the room to its first part)',
  'components/tasks/HomeBoardSheet.tsx | home-board-head': 'the board is a sheet as large as the window: its head is a page header that holds the board\'s controls',
  'components/routines/RoutineForm.tsx | routine-modal-header': 'the routine form is an older modal (`modal card`), not a family dialog yet',
};

/**
 * Dialogs with no head, whose close key hangs at the corner, by `file | the key's class`: the
 * dialog's own class and why it has no head. The key's rule ends (`right`) at the dialog's side
 * padding: the dialog's own when it sets one, else the family panel's.
 */
const KEY_AT_THE_CORNER: Record<string, { panel: string; why: string }> = {
  'components/approvals/ApprovalPrompts.tsx | approval-dialog-close': { panel: 'approval-dialog', why: 'an approval has no title row: its first line holds only how long it waits' },
};

/** The dialog family's panel: its `padding` is a dialog's inset unless the dialog sets its own. */
const PANEL = 'app-modal';
/** Other ways to move a placed key off its `right`. */
const MOVES = /^(?:inset(?:-inline(?:-end)?)?|margin(?:-right|-inline(?:-end)?)?|translate|transform)$/;

interface CloseKey { file: string; line: number; own: string[]; head: string | null }

/**
 * Every close key of one file (`wn-dialog-close`, on an element or a component), with its other
 * classes and the head it stands in: the family's, or a class of `named`.
 */
function closeKeysIn(file: string, src: string, named: ReadonlySet<string>): CloseKey[] {
  const code = stripComments(src);
  const spans: { from: number; to: number; name: string }[] = [];
  const keys: { at: number; own: string[] }[] = [];
  for (const m of code.matchAll(/<[A-Za-z][\w.]*\b(?:=>|[^<>])*?className=/g)) {
    const open = m.index!;
    const tag = /^<[A-Za-z][\w.]*\b(?:=>|[^<>])*?>/.exec(code.slice(open))?.[0];
    if (!tag) continue;
    const classes = classWords(tag);
    if (classes.includes('wn-dialog-close')) keys.push({ at: open, own: classes.filter((c) => c !== 'wn-dialog-close' && c !== 'btn' && !c.startsWith('btn-')) });
    const name = classes.includes(HEAD_CLASS) ? HEAD_CLASS : classes.find((c) => named.has(c));
    const end = name ? elementEnd(code, open) : -1;
    if (name && end > 0) spans.push({ from: open, to: end, name });
  }
  return keys.map(({ at, own }) => ({ file, line: code.slice(0, at).split('\n').length, own, head: spans.find((s) => s.from < at && at < s.to)?.name ?? null }));
}

/** The side padding a rule's `padding` gives: its second part (one value pads all four sides). */
const sideOf = (padding: string): string | undefined => { const parts = valueParts(padding); return parts[1] ?? parts[0]; };

/**
 * What is wrong with where the style sheets place a corner key of class `key` in a dialog of
 * class `panel`: every `right` on it, in any rule and at any width, is the dialog's side padding
 * (the dialog's own, else the family panel's), and nothing else moves it.
 */
function cornerKeyBreaks(decls: readonly Decl[], key: string, panel: string): string[] {
  const subject = (d: Decl, cls: string) => d.selectors.some((s) => classesOf(subjectOf(s.trim())).includes(cls));
  const paddings = (cls: string) => decls.filter((d) => d.prop === 'padding' && d.atRules.length === 0 && d.selectors.some((s) => s.trim() === `.${cls}`));
  const side = sideOf((paddings(panel).at(-1) ?? paddings(PANEL).at(-1))?.value ?? '');
  const mine = decls.filter((d) => subject(d, key));
  const rights = mine.filter((d) => d.prop === 'right');
  const out: string[] = [];
  if (!side || !/^(?:\d+px|var\(--dialog-inset\))$/.test(side)) out.push(`.${panel} and .${PANEL} set no side padding in px or by the inset`);
  if (rights.length === 0) out.push(`.${key} has no right`);
  for (const d of rights) if (d.value.trim() !== side) out.push(`${d.file}:${d.line} ${d.selectors.join(', ')} { right: ${d.value} } is not the dialog's side padding (${side})`);
  for (const d of mine.filter((x) => MOVES.test(x.prop))) out.push(`${d.file}:${d.line} ${d.selectors.join(', ')} { ${d.prop}: ${d.value} } moves the key off its right`);
  return out;
}

interface Uneven { file: string; line: number; selector: string; decl: string }

/** Padding declarations that set the two sides of a dialog head apart. */
function unevenSides(decls: readonly Decl[], headClasses: ReadonlySet<string>): Uneven[] {
  const isHead = (raw: string) => {
    const subject = subjectOf(raw.trim());
    return !subject.includes('::') && classesOf(subject).some((c) => headClasses.has(c));
  };
  const out: Uneven[] = [];
  // One side set alone, by rule: both sides set to one value in the same rule are alike.
  const alone = new Map<string, Decl[]>();
  for (const d of decls) {
    if (!d.selectors.some(isHead)) continue;
    const v = valueParts(d.value.replace(/\s*!important\s*$/, ''));
    const uneven = (d.prop === 'padding' && v.length === 4 && v[1] !== v[3]) || (d.prop === 'padding-inline' && v.length === 2 && v[0] !== v[1]);
    if (uneven) for (const raw of d.selectors.filter(isHead)) out.push({ file: d.file, line: d.line, selector: raw.trim(), decl: `${d.prop}: ${d.value}` });
    if (/^padding-(?:left|right|inline-start|inline-end)$/.test(d.prop)) {
      const rule = `${d.file}|${d.atRules.join('|')}|${d.selectors.join(',')}`;
      alone.set(rule, [...(alone.get(rule) ?? []), d]);
    }
  }
  for (const sides of alone.values()) {
    const start = sides.filter((d) => /left|start/.test(d.prop)).at(-1);
    const endSide = sides.filter((d) => /right|end/.test(d.prop)).at(-1);
    if (start && endSide && start.value === endSide.value) continue;
    for (const d of sides) for (const raw of d.selectors.filter(isHead)) out.push({ file: d.file, line: d.line, selector: raw.trim(), decl: `${d.prop}: ${d.value}` });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/**
 * Rules that pad the two sides of a dialog head apart, by `file | selector`, each with why.
 * Only these, and only fewer.
 */
const UNEVEN_ON_PURPOSE: Record<string, string> = {
};

describe('dialog heads: the close key stands where the title stands', () => {
  const sources = walk(WEB_SRC, ['.tsx'])
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .sort()
    .map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
  const decls = walk(WEB_SRC, ['.css']).sort().flatMap((f) => scanCss(path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
  const heads = sources.flatMap((s) => headsIn(s.file, s.src, wrappingClasses(decls)));
  const otherHeads = (file: string) => new Set(Object.keys(HEAD_BY_ANOTHER_NAME).filter((k) => k.startsWith(`${file} | `)).map((k) => k.split(' | ')[1]!));
  const headClasses = new Set([HEAD_CLASS, ...sources.flatMap((s) => besideIn(s.src, HEAD_CLASS)).filter((c) => c !== 'app-modal-title'), ...Object.keys(HEAD_BY_ANOTHER_NAME).map((k) => k.split(' | ')[1]!)]);
  const uneven = unevenSides(decls, headClasses);
  const closeKeys = sources.flatMap((s) => closeKeysIn(s.file, s.src, otherHeads(s.file)));
  const cornerKey = (k: CloseKey) => k.own.map((c) => `${k.file} | ${c}`).find((e) => e in KEY_AT_THE_CORNER);
  const headKey = (h: HeadEl) => `${h.file} | ${h.own}`;
  const ruleKey = (u: Uneven) => `${u.file} | ${u.selector}`;

  it('reads the dialog heads of the app', () => {
    expect(heads.length).toBeGreaterThanOrEqual(18);
    expect(heads.filter((h) => h.under).map((h) => h.own)).toEqual(expect.arrayContaining(['am-head', 'session-usage-heading', 'router-settings-dialog-head']));
    expect(heads.filter((h) => h.wraps).map((h) => h.own)).toEqual(expect.arrayContaining(['settings-detail-dialog-head', 'router-settings-dialog-head', HEAD_CLASS]));
    expect([...headClasses]).toEqual(expect.arrayContaining(['am-head', 'settings-detail-dialog-head', 'router-settings-dialog-head', 'plugin-dialog-header']));
  });

  it('a head whose title wraps, or has something under it, keeps its close key at the top', () => {
    const off = heads.filter((h) => !h.top && (h.wraps || (h.under && !(headKey(h) in SAME_LINE)))).map((h) => `${h.file}:${h.line} ${h.own}${h.wraps ? ' (its title wraps)' : ''}`);
    expect(off, 'mark the head data-fit-header and data-fit-top (and its title data-fit-title): centred against two lines, the close key stands below the title\'s first line. A second part that stands beside the title joins SAME_LINE with what it is').toEqual([]);
  });

  it('a head pads its two sides alike', () => {
    const off = uneven.filter((u) => !(ruleKey(u) in UNEVEN_ON_PURPOSE)).map((u) => `${u.file}:${u.line} ${u.selector} { ${u.decl} }`);
    expect(off, 'the close key ends as far from the dialog\'s right edge as the title starts from its left').toEqual([]);
  });

  it('a close key stands in a head, or hangs at the corner of a dialog with none, at the dialog\'s inset', () => {
    expect(closeKeys.length).toBeGreaterThanOrEqual(28);
    const loose = closeKeys.filter((k) => !k.head && !cornerKey(k)).map((k) => `${k.file}:${k.line}`);
    expect(loose, 'put the close key in the dialog\'s head (wn-dialog-head). A head under another class joins HEAD_BY_ANOTHER_NAME; a dialog with no head joins KEY_AT_THE_CORNER by its key\'s own class').toEqual([]);
    // The corner key ends as far from the dialog's right edge as the dialog pads its sides.
    for (const [entry, { panel }] of Object.entries(KEY_AT_THE_CORNER)) expect(cornerKeyBreaks(decls, entry.split(' | ')[1]!, panel), entry).toEqual([]);
  });

  it('each listed head and rule is still there, and the uneven rules only get fewer', () => {
    const named = new Set(closeKeys.filter((k) => k.head && k.head !== HEAD_CLASS).map((k) => `${k.file} | ${k.head}`));
    expect(Object.keys(HEAD_BY_ANOTHER_NAME).filter((k) => !named.has(k)), 'gone, or it is the family\'s head now: take it out of HEAD_BY_ANOTHER_NAME').toEqual([]);
    const atCorner = new Set(closeKeys.filter((k) => !k.head).map(cornerKey));
    expect(Object.keys(KEY_AT_THE_CORNER).filter((e) => !atCorner.has(e)), 'its key stands in a head now: take it out of KEY_AT_THE_CORNER').toEqual([]);
    for (const why of [...Object.values(HEAD_BY_ANOTHER_NAME), ...Object.values(KEY_AT_THE_CORNER).map((k) => k.why)]) expect(why.length).toBeGreaterThan(20);
    const still = new Set(heads.filter((h) => h.under && !h.top).map(headKey));
    expect(Object.keys(SAME_LINE).filter((k) => !still.has(k)), 'gone, or it keeps its key at the top now: take it out of SAME_LINE').toEqual([]);
    const live = new Set(uneven.map(ruleKey));
    expect(Object.keys(UNEVEN_ON_PURPOSE).filter((k) => !live.has(k)), 'gone from the style sheets: take it out of UNEVEN_ON_PURPOSE').toEqual([]);
    expect(Object.keys(UNEVEN_ON_PURPOSE).length).toBeLessThanOrEqual(0);
    for (const why of [...Object.values(SAME_LINE), ...Object.values(UNEVEN_ON_PURPOSE)]) expect(why.length).toBeGreaterThan(20);
  });

  it('finds a close key outside every head, and a corner key moved off the dialog\'s inset', () => {
    const tsx = [
      '<div className="a-head wn-dialog-head"><h2 className="app-modal-title">A</h2><button className="btn btn-icon wn-dialog-close" /></div>',
      '<header className="b-tools"><input className="b-search" /><button className="btn btn-icon b-close wn-dialog-close" /></header>',
      '<div className="app-modal c-dialog wn-dialog"><button className="btn btn-icon c-close wn-dialog-close" /><p>C</p></div>',
      '{/* <button className="btn btn-icon wn-dialog-close" /> in a comment */}',
      '<div className="d-body"><IconKey className="wn-dialog-close d-close" onPress={() => close()} /></div>',
    ].join('\n');
    expect(closeKeysIn('x.tsx', tsx, new Set(['b-tools'])).map((k) => [k.line, k.own.join(' '), k.head])).toEqual([
      [1, '', HEAD_CLASS],
      [2, 'b-close', 'b-tools'],
      [3, 'c-close', null],
      [5, 'd-close', null],
    ]);
    const sheet = (css: string) => scanCss('a.css', `.app-modal { padding: 20px 22px 16px; }\n${css}`);
    expect(cornerKeyBreaks(sheet('.c-close { position: absolute; top: 15px; right: 22px; }'), 'c-close', 'c-dialog')).toEqual([]);
    expect(cornerKeyBreaks(sheet('.c-close { right: 12px; }'), 'c-close', 'c-dialog')).toHaveLength(1);
    // The dialog's own padding is its inset.
    expect(cornerKeyBreaks(sheet('.c-dialog { padding: 16px; }\n.c-close { right: 16px; }'), 'c-close', 'c-dialog')).toEqual([]);
    expect(cornerKeyBreaks(sheet('.c-dialog { padding: 16px; }\n.c-close { right: 22px; }'), 'c-close', 'c-dialog')).toHaveLength(1);
    // A rule at some width, or under a layer, counts; so does another way to move the key.
    expect(cornerKeyBreaks(sheet('.c-close { right: 22px; }\n@media (max-width: 768px) { .is-phone-layer .c-close { right: 12px; } }'), 'c-close', 'c-dialog')).toHaveLength(1);
    expect(cornerKeyBreaks(sheet('.c-close { right: 22px; margin-right: -10px; }'), 'c-close', 'c-dialog')).toHaveLength(1);
    expect(cornerKeyBreaks(sheet('.c-close { inset: 10px 12px auto auto; }'), 'c-close', 'c-dialog')).toHaveLength(2);
  });

  it('finds a head whose title wraps or has something under it, and a head padded apart', () => {
    const tsx = [
      '<div className="a-head wn-dialog-head" data-fit-header=""><div className="a-text"><div className="app-modal-title" data-fit-title="">A</div><div className="a-sub">{name}</div></div><button className="btn btn-icon wn-dialog-close" /></div>',
      '<header className="b-head wn-dialog-head" data-fit-header="" data-fit-top=""><div><h2 className="app-modal-title" data-fit-title="">B</h2>{sub && <p className="b-sub">{sub}</p>}</div><button className="btn btn-icon wn-dialog-close" /></header>',
      '<div className="c-head wn-dialog-head"><h2 className="app-modal-title">C</h2><button className="btn btn-icon wn-dialog-close" onClick={() => close()} /></div>',
      '<div className={`d-head wn-dialog-head${wide ? " is-wide" : ""}`}><div className="d-text"><strong data-fit-title="">D</strong></div><span className="d-sub">beside the wrapper, not in it</span></div>',
      '<div className="e-head wn-dialog-head"><button className="btn btn-icon wn-dialog-close" /></div>',
      '{/* <div className="f-head wn-dialog-head"> in a comment */}',
      '<div className="g-head wn-dialog-head" data-fit-header=""><div className="app-modal-title wn-title" data-fit-title="">G</div><button className="btn btn-icon wn-dialog-close" /></div>',
      '<div className="h-head wn-dialog-head"><div className="h-text"><span className="h-row"><i className="h-icon" /><b className="app-modal-title">H</b></span><p className="h-sub">a level out</p></div></div>',
      '<div className="i-head wn-dialog-head" data-fit-header data-fit-top><h2 className="app-modal-title i-title" data-fit-title>I</h2></div>',
    ].join('\n');
    const wrapping = wrappingClasses(scanCss('a.css', '.i-head .i-title[data-fit-title] { white-space: normal; }\n.c-head h2 { white-space: nowrap; }\n.j-note { white-space: pre-wrap; }'));
    expect([...wrapping]).toEqual(['i-title', 'j-note']);
    expect(headsIn('a.tsx', tsx, wrapping).map((h) => [h.line, h.own, h.under, h.wraps, h.top])).toEqual([
      [1, 'a-head', true, false, false],
      [2, 'b-head', true, false, true],
      [3, 'c-head', false, false, false],
      [4, 'd-head.is-wide', false, false, false],
      [7, 'g-head', false, true, false],
      [8, 'h-head', true, false, false],
      [9, 'i-head', false, true, true],
    ]);
    const css = [
      '.a-head { padding: 16px 18px 12px 20px; }',
      '.b-head { padding: 12px 20px; }',
      '.b-head { padding: 10px 16px 10px 16px; }',
      '.x .c-head { padding-right: 8px; }',
      '.d-head { padding-left: 14px; padding-right: 14px; }',
      '@media (max-width: 768px) { .d-head { padding-inline: 12px 4px; } }',
      '.a-head::after { padding: 1px 2px 3px 4px; }',
      '.a-head .a-text { padding: 1px 2px 3px 4px; }',
      '.other { padding: 1px 2px 3px 4px; }',
      '.e-head { padding: calc(var(--x) + 2px) 12px 0 var(--y); }',
    ].join('\n');
    expect(unevenSides(scanCss('a.css', css), new Set(['a-head', 'b-head', 'c-head', 'd-head', 'e-head'])).map((u) => `${u.line} ${u.selector} ${u.decl}`)).toEqual([
      '1 .a-head padding: 16px 18px 12px 20px',
      '4 .x .c-head padding-right: 8px',
      '6 .d-head padding-inline: 12px 4px',
      '10 .e-head padding: calc(var(--x) + 2px) 12px 0 var(--y)',
    ]);
  });
});
