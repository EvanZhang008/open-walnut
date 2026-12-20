/**
 * The parts of a header row stand on one line (web/src/styles/header-fit.css).
 *
 * 2026-11-23, the user, of a node's header on the Org page whose name, counts and tools stood at
 * three heights: "why this 3 part not aligned". That header was laid out again the same day. The
 * audit of 2026-12-20 measured every row marked `data-fit-header` and found seven more whose title
 * stood 2 to 3 px off the keys beside it, of two causes:
 *  - a head that keeps its keys at the top of a title that wraps, or has a line under it, by an
 *    `align-items: flex-start` of its own: a 22 px line beside a 28 px key (the Org chart's sheet,
 *    the Passwords list, a router's settings dialog, a letter's subject);
 *  - a head on `align-items: baseline` whose key starts with an icon: such a key has no baseline
 *    of words and stands on the icon's edge (Settings > Hosts' Overview, the side chats' popover,
 *    Mail's router block).
 *
 * So no style sheet gives a marked header row an alignment of its own. A row stands on the rule's
 * centre line, or it is marked `data-fit-top`, where the family rule stands the first line of the
 * title on the keys' centre line. The rows left with their own alignment are listed with what was
 * measured, and the list only gets shorter. And in a head marked `data-fit-top` no rule moves a
 * key off the head's top by a margin: the first cut of this change left a 4 px margin on one
 * head's keys and a -4 px one on another's, each 4 px off the title the rule had just placed.
 *
 * What this does not see: an `align-self` on a child, an inline style, a row or a key whose class
 * is not written as a literal on its tag, a key drawn by a component. The geometry itself is
 * measured in the browser, at each head that was off: tests/e2e/browser/header-line.ts
 * (`expectTitleOnKeysLine`).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk } from './css-scan';
import { WEB_SRC, allMarkedRows, markedRowsIn, topMarksOffRow } from './header-fit-scan';

/** An alignment that leaves the row's one centre line. */
const OFF_CENTRE = /^(?:flex-start|start|flex-end|end|self-start|self-end|(?:first |last )?baseline)\b/;

/** The last compound of a selector: the element the rule styles. */
function subjectOf(selector: string): string {
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~')) from = i + 1;
  }
  return selector.slice(from);
}

interface OwnAlignment { file: string; line: number; selector: string; value: string }

/** Rules of one style sheet that give a marked header row an alignment off the centre line. */
function ownAlignments(file: string, css: string, rowClasses: ReadonlySet<string>): OwnAlignment[] {
  const out: OwnAlignment[] = [];
  for (const d of scanCss(file, css)) {
    if (d.prop !== 'align-items' || !OFF_CENTRE.test(d.value)) continue;
    for (const selector of d.selectors) {
      const subject = subjectOf(selector.trim());
      if (subject.includes('::')) continue; // a generated box of the row, not the row
      const classes = [...subject.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]!);
      if (classes.some((c) => rowClasses.has(c))) out.push({ file, line: d.line, selector: selector.trim(), value: d.value });
    }
  }
  return out;
}

/** The margin a declaration puts at an element's block start, or '' when it sets none. */
function blockStartMargin(prop: string, value: string): string {
  const v = value.replace(/\s*!important$/, '');
  if (prop === 'margin-top' || prop === 'margin-block-start') return v;
  if (prop !== 'margin' && prop !== 'margin-block') return '';
  let depth = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '(') depth++;
    else if (v[i] === ')') depth--;
    else if (v[i] === ' ' && depth === 0) return v.slice(0, i);
  }
  return v;
}

/** Rules of one style sheet that move a key of a top head off the head's top by a margin. */
function movedKeys(file: string, css: string, keyClasses: ReadonlySet<string>): OwnAlignment[] {
  const out: OwnAlignment[] = [];
  for (const d of scanCss(file, css)) {
    const margin = blockStartMargin(d.prop, d.value);
    if (margin === '' || /^(?:0(?:px)?|auto)$/.test(margin)) continue;
    for (const selector of d.selectors) {
      const subject = subjectOf(selector.trim());
      if (subject.includes('::')) continue;
      const classes = [...subject.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]!);
      if (classes.some((c) => keyClasses.has(c))) out.push({ file, line: d.line, selector: selector.trim(), value: `${d.prop}: ${d.value}` });
    }
  }
  return out;
}

/**
 * Rows that keep an alignment of their own, each with what was measured in the browser. Only
 * these, and only fewer: a row that joins the centre line or the top rule leaves the list.
 */
const KEEPS_ITS_OWN: Record<string, string> = {
  'styles/globals.css | .cmd-card-header': 'a 24 px key at the top of a 22.5 px name with its description under it: 0.75 px by their sizes; the Commands page is opened by its address only and has no browser test',
  'styles/session-taskbar.css | .session-taskbar-card-head': 'a baseline of words only: a title that wraps beside the one key Open, which has no icon, measured 0 px off the title\'s first line',
};

const key = (a: Pick<OwnAlignment, 'file' | 'selector'>) => `${a.file} | ${a.selector}`;

describe('header rows: the parts stand on one line', () => {
  const rows = allMarkedRows();
  const rowClasses = new Set(rows.flatMap((r) => r.classes));
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => ({ file: path.relative(WEB_SRC, f), css: fs.readFileSync(f, 'utf8') }));
  const found = sheets.flatMap((s) => ownAlignments(s.file, s.css, rowClasses));
  // The keys of the top heads by the classes of their own: a family class (`btn`, `btn-icon`) is every key's.
  const topKeyClasses = new Set(rows.filter((r) => r.top).flatMap((r) => r.keyClasses).filter((c) => !/^btn(?:-|$)/.test(c)));

  it('reads the marked header rows of the app', () => {
    expect(rows.length).toBeGreaterThan(80);
    expect(rowClasses.has('org-detail-head')).toBe(true);
    expect(rowClasses.has('org-sheet-head')).toBe(true);
  });

  it('no style sheet gives a marked header row an alignment of its own', () => {
    const off = found.filter((a) => !(key(a) in KEEPS_ITS_OWN)).map((a) => `${a.file}:${a.line} ${a.selector} { align-items: ${a.value} }`);
    expect(off, 'a header row stands on the centre line (header-fit.css), or is marked data-fit-top where its keys stay at the top of its title').toEqual([]);
  });

  it('the rows that keep their own alignment only get fewer, and each still does', () => {
    const live = new Set(found.map(key));
    expect(Object.keys(KEEPS_ITS_OWN).filter((k) => !live.has(k)), 'gone from the style sheets: take it out of the list').toEqual([]);
    expect(Object.keys(KEEPS_ITS_OWN).length).toBeLessThanOrEqual(2);
    for (const why of Object.values(KEEPS_ITS_OWN)) expect(why.length).toBeGreaterThan(20);
  });

  it('a head marked data-fit-top is a marked header row, and the family rule places its title', () => {
    for (const file of walk(WEB_SRC, ['.tsx'])) {
      expect(topMarksOffRow(fs.readFileSync(file, 'utf8')), `${path.relative(WEB_SRC, file)}: data-fit-top stands only on an element that carries data-fit-header`).toBe(0);
    }
    expect(rows.filter((r) => r.top).length).toBeGreaterThanOrEqual(6);
    const rule = fs.readFileSync(path.join(WEB_SRC, 'styles/header-fit.css'), 'utf8');
    expect(rule).toMatch(/\[data-fit-header\]\[data-fit-top\] \{ align-items: flex-start; \}/);
    expect(rule).toMatch(/\[data-fit-header\]\[data-fit-top\] \[data-fit-title\],\s*\[data-fit-header\]\[data-fit-top\] > \[data-fit-sub\] \{ padding-top: max\(0px, calc\(\(var\(--fit-key, 28px\) - 1lh\) \/ 2\)\); \}/);
  });

  it('in a head that keeps its keys at its top, no rule moves a key off the top by a margin', () => {
    expect([...topKeyClasses].sort()).toEqual(expect.arrayContaining(['hib-reader-close', 'mail-router-actions', 'org-side-close', 'wn-dialog-close']));
    const moved = sheets.flatMap((s) => movedKeys(s.file, s.css, topKeyClasses)).map((a) => `${a.file}:${a.line} ${a.selector} { ${a.value} }`);
    expect(moved, 'the family rule stands the title on the centre of a key at the head\'s top: a margin on the key takes it off that line').toEqual([]);
  });

  it('finds each shape of a row with its own alignment', () => {
    const classes = new Set(['x-head']);
    const css = [
      '.x-head { display: flex; align-items: baseline; }',
      '@media (max-width: 600px) { .box > .x-head[data-fit-header] { align-items: flex-start; } }',
      '.x-head.is-open, .y { align-items: first baseline }',
      '.x-head { align-items: center; }',
      '.x-head .x-title { align-items: flex-start; }',
      '.x-head::after { align-items: flex-end; }',
      '.other { align-items: flex-start; }',
    ].join('\n');
    expect(ownAlignments('a.css', css, classes).map((a) => `${a.line} ${a.selector} ${a.value}`)).toEqual([
      '1 .x-head baseline',
      '2 .box > .x-head[data-fit-header] flex-start',
      '3 .x-head.is-open first baseline',
    ]);
    expect(subjectOf('.a > .b:is(.c, .d) .e[data-x="1 2"]')).toBe('.e[data-x="1 2"]');
    const keys = new Set(['x-close', 'x-actions']);
    const margins = [
      '.x-close { margin-block: -4px; }',
      '.box .x-actions { display: flex; margin-top: 4px; }',
      '.x-close { margin: calc(2px - 4px) 0 0 auto; }',
      '.x-close { margin: 0 4px; margin-left: -6px; margin-block-start: 0; }',
      '.x-actions { margin-top: auto; }',
      '.other { margin-top: 4px; }',
    ].join('\n');
    expect(movedKeys('a.css', margins, keys).map((a) => `${a.line} ${a.selector} ${a.value}`)).toEqual([
      '1 .x-close margin-block: -4px',
      '2 .box .x-actions margin-top: 4px',
      '3 .x-close margin: calc(2px - 4px) 0 0 auto',
    ]);
    expect(markedRowsIn('a.tsx', '<div className={`x-head ${on ? "is-on" : ""}`} onClick={() => go()} data-fit-header="" data-fit-top="">').map((r) => [r.classes, r.top])).toEqual([[['x-head', 'is-on'], true]]);
    // The keys of a row: its buttons and its actions box, by the classes written on them.
    expect(markedRowsIn('a.tsx', '<header className="x-head" data-fit-header="" data-fit-top=""><h2 className="x-title" data-fit-title="">T</h2><span className="x-actions" data-fit-actions=""><button className="btn btn-icon x-close" onClick={() => go()}>x</button></span></header>')[0]!.keyClasses).toEqual(['x-actions', 'btn', 'btn-icon', 'x-close']);
    // The mark in a comment is on no element; on an element that is not a header row it is counted.
    expect(topMarksOffRow('{/* data-fit-top keeps the keys up */}<div className="x-head" data-fit-header="" data-fit-top="" />')).toBe(0);
    expect(topMarksOffRow('<div className="x-box" data-fit-top=""><b>t</b></div>')).toBe(1);
    // A tag whose end is misread never lends its classes to the row inside it.
    expect(markedRowsIn('a.tsx', '<div className="outer" title={a > b ? "it\'s" : ""}>\n<header className="x-head" data-fit-header="">').map((r) => [r.line, r.classes])).toEqual([[2, ['x-head']]]);
  });
});
