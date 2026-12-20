/**
 * The bars of the views beside the chat are one bar: one height, and a view's name in one type.
 *
 * 2026-12-20, the UI audit, measured on every bar that shares the split bar height
 * (`min-height: var(--split-bar-h)`, 43 px, "so split views line their bars up"): the Board's bar,
 * the terminal's and, when it held a key, the Threads' and the Inbox's stood 45 px tall, because
 * 8 px of block padding around a 28 px key and the bar's 1 px line make 45. The chat's bar beside
 * them stayed 43, so the line under the two bars stepped 2 px at the divider. And a view's name
 * was 13 px in four bars (Board, Threads, Inbox, Changed) and 12 px in three (VS Code, Web, an
 * App). The user, 2026-11-23, of controls that each had a look: "why they are not even consistent".
 *
 * So a split bar's block padding is 0, the token `--split-bar-pad` (which leaves a 28 px key
 * exactly the bar's height) or at most 7 px, no rule gives a bar a height over 43 px, and the name
 * of a view is written in `split-bar-title`, whose one rule (globals.css, in no at-rule) is the
 * only one that gives it a size or a weight.
 *
 * A bar is found by its style rule (it declares `min-height: var(--split-bar-h)`), so a new view's
 * bar joins by using the token. What this does not see: a key taller than 28 px in a bar (the
 * phone's larger keys make a bar taller there, on purpose), a bar that wraps onto two rows (the
 * Changed view's toolbar in a column of 1280 px or less draws its line under the title row, 43 px
 * down: `expectSplitLine` measures it), a border or a strip that moves a bar's
 * line, a padding set by an inline style or reached through another class of the bar, a name
 * drawn by a component the bar holds, and a bar that does not use the token at all. The height
 * and the line are measured in the browser: tests/e2e/browser/split-bar.ts (`expectSplitBar`).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk, type Decl } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { stripComments } from './source-text-scan';
import { besideIn, classWords, classesOf, subjectOf, TYPE_PROPS } from './class-words-scan';

const TITLE_CLASS = 'split-bar-title';
const HEIGHT_TOKEN = 'var(--split-bar-h)';
const PAD_TOKEN = 'var(--split-bar-pad)';
const FAMILY_SHEET = 'styles/globals.css';
const BAR_PX = 43;

/** The classes of each bar's own compound (`.fv-html-toolbar.fv-doc-bar` is one bar of two classes). */
function barsIn(decls: readonly Decl[]): string[][] {
  const seen = new Map<string, string[]>();
  for (const d of decls) {
    if (d.prop !== 'min-height' || !d.value.includes(HEIGHT_TOKEN)) continue;
    for (const sel of d.selectors) {
      const classes = classesOf(subjectOf(sel.trim()));
      if (classes.length > 0) seen.set(classes.join('.'), classes);
    }
  }
  return [...seen.values()];
}

/** Split a value on its top-level spaces (not the ones inside `calc( )` or `var( )`). */
function parts(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of value.trim()) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (/\s/.test(c) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/** The block-start and block-end values a padding declaration sets, or none for the inline ones. */
function blockPads(prop: string, value: string): string[] {
  const v = parts(value.replace(/\s*!important\s*$/, ''));
  if (prop === 'padding') return v.length <= 2 ? [v[0]!] : [v[0]!, v[2]!];
  if (prop === 'padding-block') return v;
  if (prop === 'padding-top' || prop === 'padding-bottom' || prop === 'padding-block-start' || prop === 'padding-block-end') return v;
  return [];
}

/** A block padding that keeps a bar with a 28 px key at the bar's height. */
const fits = (pad: string): boolean => pad === '0' || pad === PAD_TOKEN || (/^\d+(?:\.\d+)?px$/.test(pad) && parseFloat(pad) <= 7);

interface Off { file: string; line: number; selector: string; decl: string }

/** A `min-height` or `height` in px over the bar's own. */
const tallHeight = (prop: string, value: string): boolean =>
  (prop === 'min-height' || prop === 'height') && /^\d+(?:\.\d+)?px\b/.test(value.trim()) && parseFloat(value) > BAR_PX;

/** Padding and height declarations on a split bar that can make it taller than the bar's height. */
function tallPads(decls: readonly Decl[], bars: readonly string[][]): Off[] {
  const out: Off[] = [];
  for (const d of decls) {
    const pads = blockPads(d.prop, d.value);
    if ((pads.length === 0 || pads.every(fits)) && !tallHeight(d.prop, d.value)) continue;
    for (const raw of d.selectors) {
      const selector = raw.trim();
      const subject = subjectOf(selector);
      if (subject.includes('::')) continue;
      const classes = classesOf(subject);
      if (bars.some((bar) => bar.every((c) => classes.includes(c)))) out.push({ file: d.file, line: d.line, selector, decl: `${d.prop}: ${d.value}` });
    }
  }
  return out;
}

/**
 * Padding rules that may make a split bar taller, by `file | selector`, each with why. Only these,
 * and only fewer.
 */
const TALLER_ON_PURPOSE: Record<string, string> = {
};

interface BarEl { file: string; line: number; bar: string; namesView: boolean }

/**
 * Where the element that opens at `open` ends, by counting the tags of its name (an arrow's `=>`
 * in an attribute is not a tag's end); -1 when its own tag cannot be read that way.
 */
function elementEnd(code: string, open: number): number {
  const name = /^<([a-z][\w]*)/.exec(code.slice(open, open + 60))?.[1];
  if (!name) return -1;
  const tag = new RegExp(`<${name}\\b(?:=>|[^<>])*?(/?)>|</${name}>`, 'g');
  tag.lastIndex = open;
  let depth = 0;
  for (let m = tag.exec(code); m; m = tag.exec(code)) {
    if (depth === 0 && m.index !== open) return -1;
    if (m[0].startsWith('</')) depth--;
    else if (m[1] !== '/') depth++;
    if (depth === 0) return m.index + m[0].length;
  }
  return -1;
}

/**
 * Every element of one file that wears a split bar's classes, and whether it holds the title
 * class: in its own markup, up to its closing tag (or, when that cannot be read, up to the next
 * bar of the file).
 */
function barElsIn(file: string, src: string, bars: readonly string[][]): BarEl[] {
  const code = stripComments(src);
  const found = [...code.matchAll(/<[a-z][\w]*\b(?:=>|[^<>])*?className=/g)].flatMap((m) => {
    const classes = classWords(code.slice(m.index!, m.index! + 500));
    const bar = bars.find((b) => b.every((c) => classes.includes(c)));
    return bar ? [{ open: m.index!, bar: bar.join('.') }] : [];
  });
  const title = new RegExp(`(?<![\\w-])${TITLE_CLASS}(?![\\w-])`);
  return found.map((f, i) => {
    const end = elementEnd(code, f.open);
    return {
      file,
      line: code.slice(0, f.open).split('\n').length,
      bar: f.bar,
      namesView: title.test(code.slice(f.open, end > 0 ? end : found[i + 1]?.open ?? code.length)),
    };
  });
}

/** Type declarations on a view's name outside the family rule: the one in globals.css, in no at-rule. */
function ownType(decls: readonly Decl[], beside: ReadonlySet<string>): string[] {
  const off: string[] = [];
  for (const d of decls) {
    if (!TYPE_PROPS.has(d.prop)) continue;
    for (const raw of d.selectors) {
      const selector = raw.trim();
      const subject = subjectOf(selector);
      if (subject.includes('::')) continue;
      const classes = classesOf(subject);
      const family = selector === `.${TITLE_CLASS}` && d.file === FAMILY_SHEET && d.atRules.length === 0;
      if ((!family && classes.includes(TITLE_CLASS)) || classes.some((c) => beside.has(c))) off.push(`${d.file}:${d.line} ${selector} { ${d.prop}: ${d.value} }`);
    }
  }
  return off;
}

/**
 * Bars that do not name a view in words, by `file | the bar's classes`, each with what leads it
 * instead. Only these, and only fewer.
 */
const LED_ANOTHER_WAY: Record<string, string> = {
  'components/sessions/SessionTerminal.tsx | session-terminal-header': 'the terminal\'s bar names the folder it runs in, in mono, beside its state',
  'components/common/FileContentView.tsx | fv-html-toolbar.fv-doc-bar': 'the Files bar leads with the file\'s crumbs (folders, then the file\'s name in weight 600)',
  'components/sessions/SessionFileExplorer.tsx | fv-html-toolbar.fv-doc-bar': 'the Files bar with no file open: the folder\'s crumbs',
  'components/sessions/SessionFileExplorer.tsx | sfe-tree-head': 'the file tree\'s head is one key naming the folder it lists',
  'components/sessions/SessionPanel.tsx | session-chat-bar': 'the chat\'s own bar: a muted "Chat" beside the fold key; the chat is the main column and needs no heading',
};

describe('split bars: one height, one type for a view\'s name', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), css: fs.readFileSync(f, 'utf8') }));
  const decls = sheets.flatMap((s) => scanCss(s.file, s.css));
  const bars = barsIn(decls);
  const tall = tallPads(decls, bars);
  const sources = walk(WEB_SRC, ['.tsx'])
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .sort()
    .map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
  const els = sources.flatMap((s) => barElsIn(s.file, s.src, bars));
  const beside = new Set(sources.flatMap((s) => besideIn(s.src, TITLE_CLASS)));
  const key = (o: Off) => `${o.file} | ${o.selector}`;
  const elKey = (e: BarEl) => `${e.file} | ${e.bar}`;

  it('reads the bars of the app', () => {
    expect(bars.length).toBeGreaterThanOrEqual(10);
    expect(bars.map((b) => b.join('.'))).toEqual(expect.arrayContaining(['task-board-bar', 'session-threads-bar', 'session-inbox-bar', 'session-code-header', 'session-terminal-header', 'session-diff-toolbar', 'session-chat-bar']));
    expect(els.length).toBeGreaterThanOrEqual(14);
    expect(beside.has('task-board-bar-title')).toBe(true);
    expect(beside.has('session-code-label')).toBe(true);
  });

  it('no padding and no height makes a split bar taller than the bar height', () => {
    const off = tall.filter((o) => !(key(o) in TALLER_ON_PURPOSE)).map((o) => `${o.file}:${o.line} ${o.selector} { ${o.decl} }`);
    expect(off, `a split bar's block padding is 0, ${PAD_TOKEN} or at most 7px, and no rule gives it a height over ${BAR_PX}px: with more, a bar that holds a 28 px key is taller than the chat's bar beside it`).toEqual([]);
  });

  it('a bar names its view in the title class', () => {
    const off = els.filter((e) => !e.namesView && !(elKey(e) in LED_ANOTHER_WAY)).map((e) => `${e.file}:${e.line} ${e.bar}`);
    expect(off, `a view's name wears ${TITLE_CLASS}; a bar led by something else (a file's crumbs, a folder) joins LED_ANOTHER_WAY with what leads it`).toEqual([]);
  });

  it('no style sheet gives a view\'s name a size or a weight of its own', () => {
    expect(ownType(decls, beside), `the type of a view's name is set once: .${TITLE_CLASS} in ${FAMILY_SHEET}, in no media or container query`).toEqual([]);
  });

  it('the listed bars and rules only get fewer, and each is still there', () => {
    const still = new Set(els.filter((e) => !e.namesView).map(elKey));
    expect(Object.keys(LED_ANOTHER_WAY).filter((k) => !still.has(k)), 'gone, or it names its view in the title class now: take it out of LED_ANOTHER_WAY').toEqual([]);
    expect(Object.keys(LED_ANOTHER_WAY).length).toBeLessThanOrEqual(5);
    const live = new Set(tall.map(key));
    expect(Object.keys(TALLER_ON_PURPOSE).filter((k) => !live.has(k)), 'gone from the style sheets: take it out of TALLER_ON_PURPOSE').toEqual([]);
    expect(Object.keys(TALLER_ON_PURPOSE).length).toBeLessThanOrEqual(0);
    for (const why of [...Object.values(LED_ANOTHER_WAY), ...Object.values(TALLER_ON_PURPOSE)]) expect(why.length).toBeGreaterThan(20);
  });

  it('the token and the family rule are what the standard names', () => {
    const globals = sheets.find((s) => s.file === FAMILY_SHEET)!.css;
    expect(globals).toMatch(/--split-bar-h: 43px;/);
    // 28 px of key + 1 px of line + twice the padding = the bar's height
    expect(globals).toMatch(/--split-bar-pad: calc\(\(var\(--split-bar-h\) - 29px\) \/ 2\);/);
    const rule = /(?:^|\n)\.split-bar-title \{([^}]*)\}/.exec(globals)?.[1] ?? '';
    expect(rule).toMatch(/font-size: var\(--font-size-md\);/);
    expect(rule).toMatch(/font-weight: 600;/);
    // The Changed toolbar in two rows: its break is the line under the title row, edge to edge.
    const breaks = decls.filter((d) => d.selectors.some((s) => s.trim() === '.session-diff-toolbar-break') && d.atRules.some((a) => a.includes('session-diff-toolbar')));
    const of = (prop: string) => breaks.filter((d) => d.prop === prop).map((d) => d.value);
    expect(of('height')).toEqual(['1px']);
    expect(of('background')).toEqual(['var(--border)']);
    expect(of('margin')).toEqual(['1px -12px']);
    // The title row's strut is a key tall and takes back the toolbar's column gap, by its name.
    const on = (selector: string, prop: string) => decls.filter((d) => d.prop === prop && d.atRules.length === 0 && d.selectors.some((s) => s.trim() === selector)).map((d) => d.value);
    expect(on('.session-diff-toolbar::before', 'height')).toEqual(['28px']);
    expect(on('.session-diff-toolbar::before', 'margin-right')).toEqual(['calc(-1 * var(--session-diff-toolbar-gap))']);
    expect(on('.session-diff-toolbar', 'gap')).toEqual(['6px var(--session-diff-toolbar-gap)']);
  });

  it('finds a bar by the token, its padding in each form, and its element', () => {
    const css = [
      '.a-bar { display: flex; padding: 8px 12px; min-height: var(--split-bar-h); }',
      '.b-tool.b-bar { padding: 0 8px 0 12px; min-height: var(--split-bar-h); }',
      '.c-bar { padding: var(--split-bar-pad) 12px; min-height: var(--split-bar-h); }',
      '.wide .c-bar { padding-block: 10px; }',
      '.c-bar.is-docked { padding: 4px 10px; min-height: 36px; }',
      '.a-bar::after { padding: 20px; }',
      '.other { padding: 20px; }',
      '@media (max-width: 600px) { .b-tool.b-bar.is-phone { padding-top: 12px; } }',
      '.a-bar { padding: calc(var(--x) + 2px) 12px 7px; }',
      '.c-bar.is-tall { min-height: 46px; }',
      '.c-bar.is-short { height: 43px; min-height: 0; }',
    ].join('\n');
    const decls2 = scanCss('a.css', css);
    const found = barsIn(decls2);
    expect(found).toEqual([['a-bar'], ['b-tool', 'b-bar'], ['c-bar']]);
    expect(tallPads(decls2, found).map((o) => `${o.line} ${o.selector} ${o.decl}`)).toEqual([
      '1 .a-bar padding: 8px 12px',
      '4 .wide .c-bar padding-block: 10px',
      '8 .b-tool.b-bar.is-phone padding-top: 12px',
      '9 .a-bar padding: calc(var(--x) + 2px) 12px 7px',
      '10 .c-bar.is-tall min-height: 46px',
    ]);
    expect(blockPads('padding', '1px 2px 3px 4px')).toEqual(['1px', '3px']);
    expect(blockPads('padding-inline', '20px')).toEqual([]);
    const tsx = [
      '<div className="a-bar" data-fit-header=""><span className="split-bar-title a-title">Board</span></div>',
      '<div className={`b-tool b-bar${fold ? " is-fold" : ""}`}><span className="crumb">a</span></div>',
      '<div className="b-tool">not a bar: one class of two</div>',
      '{/* <div className="c-bar"> in a comment */}',
      '<span className="split-bar-title-row">no title</span>',
      // An arrow before className is not the tag's end; a bar's name is looked for in its own markup only.
      '<div ref={(el) => setBar(el)} className="c-bar"><div className="c-in"><button /></div></div>',
      '<span className={`split-bar-title d-title${shared ? " d-title-shared" : ""} d-after`}>after a bar, not in it</span>',
      '<div className="a-bar" icon={<I />}><b>its own tag cannot be read: up to the next bar</b></div>',
      '<div className="c-bar"><span className="split-bar-title">C</span></div>',
    ].join('\n');
    expect(barElsIn('a.tsx', tsx, found).map((e) => [e.line, e.bar, e.namesView])).toEqual([
      [1, 'a-bar', true], [2, 'b-tool.b-bar', false], [6, 'c-bar', false], [8, 'a-bar', false], [9, 'c-bar', true],
    ]);
    // The classes beside the title class: before, inside and after a template's value.
    expect(besideIn(tsx, TITLE_CLASS)).toEqual(['a-title', 'd-title', 'd-title-shared', 'd-after']);
    // The family rule is the one in globals.css outside any at-rule; a second one anywhere is a type of its own.
    const type = [
      ...scanCss(FAMILY_SHEET, '.split-bar-title { font-size: var(--font-size-md); }\n@media (max-width: 768px) { .split-bar-title { font-size: 15px; } }\n.d-title-shared { font-weight: 500; }\n.d-title-row { font-weight: 500; }'),
      ...scanCss('styles/other.css', '.split-bar-title { font-weight: 500; }\n.x .split-bar-title { color: red; }'),
    ];
    expect(ownType(type, new Set(besideIn(tsx, TITLE_CLASS)))).toEqual([
      'styles/globals.css:2 .split-bar-title { font-size: 15px }',
      'styles/globals.css:3 .d-title-shared { font-weight: 500 }',
      'styles/other.css:1 .split-bar-title { font-weight: 500 }',
    ]);
  });
});
