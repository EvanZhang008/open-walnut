/**
 * The head of a list column stands on the shell's header row (standard.md "Page heads";
 * web/src/styles/page-head.css, `.pane-head`).
 *
 * 2026-12-21, the UI audit at 1280 px: the title of the left pane of a split view stood at five
 * heights. Its words were centred 20 px down in Notes and Memory (their heads already ended on the
 * shell's 42 px header line), 25.5 px in Org, 26.5 px in Passwords (its brand and its list's title)
 * and 28.5 px in Settings, so beside the open sidebar no two pages put their title level with the brand,
 * and the title jumped as the user went from page to page. The user, 2026-11-23: "why this 3 part
 * not aligned"; 2026-11-21: "why the ui still not consistent".
 *
 * The Tasks page's toolbar stood 49 px tall beside the shell's 42 (its line 7 px lower) and its
 * Projects label 12 px down: a column's top bar with no pane title wears the class too. Mail's two
 * bars stood 53 px tall around a 34 px main key and a 34 px search: in a pane head both are the
 * small ones (28 px), as the Tasks toolbar's.
 *
 * One class holds the head's height and its row; every member is found in the source, so a new
 * list column that sizes its own head fails here. Where the column itself starts is not a
 * stylesheet's one rule: tests/e2e/browser/pane-head-row.spec.ts and passwords.spec.ts measure each
 * head against the shell's header in a browser (pane-head-row.ts).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { walk, scanCss, type Decl } from './css-scan';
import { besideIn, classWords, classesOf, elementEnd, subjectOf } from './class-words-scan';
import { openingTagEnd } from './jsx-scan';
import { stripComments } from './source-text-scan';

const ROOT = path.join(__dirname, '../..');
const WEB_SRC = path.join(ROOT, 'web/src');
const HOME = 'styles/page-head.css';
const FAMILY = 'pane-head';
const rel = (f: string) => path.relative(ROOT, f);

/** A pane title that is not the head of a list column. File -> why. */
const NOT_A_COLUMN: Record<string, string> = {
  'web/src/components/tasks/HomeBoardSheet.tsx': "the Board is a sheet over Home: its head is the sheet's, with its own close key and count",
};

/** Classes written beside the family that say what the title is, not which head it is. */
const NOT_A_HEAD_NAME = ['pane-title', 'page-name', 'page-search-row', 'is-lined'];

/** What decides how tall a head is, where its row stands and whether a line ends it. */
const SIZE = /^(height|min-height|max-height|box-sizing|align-items|padding|padding-top|padding-bottom|padding-block|padding-block-start|padding-block-end|margin-top|margin-block|margin-block-start|border|border-width|border-style|border-bottom|border-bottom-width|border-bottom-style|border-bottom-color|border-block|border-block-end|border-block-end-width|border-block-end-style|border-block-end-color)$/;
/** A `margin` moves the head only by its top part. */
const movesHead = (d: Decl) => SIZE.test(d.prop) || (d.prop === 'margin' && !/^(0|0px)(\s|$)/.test(d.value.trim()));

/**
 * A phone's rule: the family is a wide window's, and a phone's heads keep their own rules. Only the
 * phone's media query counts: a container query (Settings' icon rail under 900 px of its own
 * width) and a narrow wide window (Passwords under 860 px) still show the head on the shell's row.
 */
const narrow = (d: Decl) => (d.atRules ?? []).some((a) => a.startsWith('@media') && /max-width:\s*768px/.test(a));

/**
 * How many classes, attributes and pseudo-classes a selector names (`:where()` weighs nothing); an
 * id outranks any number of them, so it counts as the family's weight by itself.
 */
function weight(selector: string): number {
  const s = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').replace(/::[\w-]+/g, '').replace(/\[[^\]]*\]/g, '[x]');
  const ids = (s.match(/#[A-Za-z][\w-]*/g) ?? []).length;
  return ids * 2 + (s.match(/\.[A-Za-z][\w-]*|\[x\]|:(?!not\(|is\(|has\()[a-z-]+/g) ?? []).length;
}

const tsx = walk(WEB_SRC, ['.tsx']).map((file) => ({ file: rel(file), code: stripComments(fs.readFileSync(file, 'utf8')) }));
const sheets = walk(WEB_SRC, ['.css']).map((file) => {
  const name = path.relative(WEB_SRC, file);
  return { name, decls: scanCss(name, fs.readFileSync(file, 'utf8')) };
});

/** Every tag that writes the class, with where it opens and where its element ends. */
function wearers(code: string, cls: string): { open: number; end: number; words: string[]; tag: string; whole: string }[] {
  const out: { open: number; end: number; words: string[]; tag: string; whole: string }[] = [];
  for (const m of code.matchAll(/<([a-z][a-z0-9]*)\b[^<>]*?className=\{?\s*(?:`[^`]*`|'[^']*'|"[^"]*")/g)) {
    const words = classWords(m[0]);
    if (words.includes(cls)) out.push({ open: m.index!, end: elementEnd(code, m.index!), words, tag: m[1]!, whole: code.slice(m.index!, openingTagEnd(code, m.index! + 1 + m[1]!.length) + 1) });
  }
  return out;
}

/** The titles of list columns: a pane title that names its page, or one that is the page's `<h1>`. */
const titles = tsx.flatMap(({ file, code }) =>
  wearers(code, 'pane-title')
    .filter((t) => t.words.includes('page-name') || t.tag === 'h1')
    .map((t) => ({ file, at: t.open, words: t.words, line: code.slice(0, t.open).split('\n').length })),
);

/** The classes that name a head: every class written beside the family on a tag. */
const headNames = [...new Set(tsx.flatMap(({ code }) => besideIn(code, FAMILY, NOT_A_HEAD_NAME)))].sort();

describe('the head of a list column stands on the shell row', () => {
  it('finds the list columns (the scan is not blind)', () => {
    expect(titles.length).toBeGreaterThanOrEqual(5);
    expect(headNames.length).toBeGreaterThanOrEqual(11);
    for (const file of Object.keys(NOT_A_COLUMN)) expect(titles.some((t) => t.file === file), `${file} is listed but writes no such title`).toBe(true);
  });

  it.each(titles.filter((t) => !(t.file in NOT_A_COLUMN)).map((t) => [`${t.file}:${t.line}`, t] as const))('%s: the title is in a pane head', (_where, t) => {
    const code = tsx.find((f) => f.file === t.file)!.code;
    const heads = wearers(code, FAMILY);
    for (const h of heads) expect(h.end, `${t.file}: the pane head's element could not be read to its end`).toBeGreaterThan(h.open);
    const inHead = t.words.includes(FAMILY) || heads.some((h) => h.open < t.at && t.at < h.end);
    expect(inHead, `${t.file}:${t.line}: a list column's title stands in a .pane-head (page-head.css), which holds the head's height and row; or name the file in NOT_A_COLUMN with why`).toBe(true);
  });

  it('one stylesheet draws the head, as tall as the shell header beside it', () => {
    const named = sheets.flatMap((s) => s.decls.filter((d) => d.selectors.some((x) => classesOf(x).includes(FAMILY))).map((d) => s.name));
    expect([...new Set(named)]).toEqual([HOME]);

    const home = sheets.find((s) => s.name === HOME)!.decls.filter((d) => d.selectors.some((x) => classesOf(x).includes(FAMILY)));
    const value = (sel: string, prop: string) => home.find((d) => d.selectors.includes(sel) && d.prop === prop);
    // The head ends on a 1 px line as the shell's header does, drawn only on `is-lined`: 28 px keys and
    // that line fill its height.
    const pad = 'var(--shell-head-pad)';
    expect(value('.pane-head.pane-head', 'border-bottom')?.value).toBe('1px solid transparent');
    expect(value('.pane-head.pane-head.is-lined', 'border-bottom-color')?.value).toBe('var(--border)');
    expect(value('.pane-head.pane-head', 'min-height')?.value).toBe('var(--shell-head)');
    expect(value('.pane-head.pane-head', 'box-sizing')?.value).toBe('border-box');
    expect(value('.pane-head.pane-head', 'padding-top')?.value).toBe(pad);
    expect(value('.pane-head.pane-head', 'padding-bottom')?.value).toBe(pad);
    // A head whose title has a line under it keeps its own top alignment (header-fit.css).
    expect(value('.pane-head.pane-head:not([data-fit-top])', 'align-items')?.value).toBe('center');
    // It sets no `display`: a view that hides its head in a narrow window still does (a `display` of
    // the family's weight showed Passwords' brand again at 820 px). Each head is a flex row itself (below).
    expect(home.filter((d) => d.prop === 'display').map((d) => d.selectors.join(', '))).toEqual([]);
    // A phone's head is the page's search row: the family is a wide window's.
    for (const d of home) expect((d.atRules ?? []).some((a) => /min-width: 769px/.test(a)), `${HOME}:${d.line}: the pane head is a wide window's rule`).toBe(true);

    // The row is the shell's: one token, read by the sidebar's header and by the head.
    const all = sheets.flatMap((s) => s.decls);
    const token = all.filter((d) => d.prop === '--shell-head');
    expect(token.map((d) => [d.file, d.selectors.join(', '), d.value])).toEqual([['styles/globals.css', ':root', '42px']]);
    expect(all.filter((d) => d.prop === '--shell-head-pad').map((d) => [d.file, d.value])).toEqual([['styles/globals.css', 'calc((var(--shell-head) - 29px) / 2)']]);
    const shell = all.filter((d) => d.prop === 'height' && d.selectors.some((x) => /\.sidebar-header$/.test(x.trim())) && !narrow(d));
    expect(shell.some((d) => d.value === 'var(--shell-head)'), 'the sidebar header is as tall as --shell-head').toBe(true);
  });

  /** A head name whose own rule makes it a flex row. */
  const flexByRule = (name: string) => sheets.some((s) => s.decls.some((d) => d.prop === 'display' && d.value === 'flex' && !narrow(d) && d.selectors.some((sel) => classesOf(subjectOf(sel)).includes(name))));

  it.each(headNames.map((name) => [name] as const))('.%s: is a flex row, so the family can centre what stands in it', (name) => {
    // Each tag that wears the name: by the header rule, or by the rule of a head name it wears (a
    // modifier such as Mail's back bar is a flex row by `.mail-pane-head` beside it).
    const tags = tsx.flatMap(({ file, code }) => wearers(code, name).filter((w) => w.words.includes(FAMILY)).map((w) => ({ file, w })));
    expect(tags.length, `.${name}: no tag wears it beside the family`).toBeGreaterThan(0);
    for (const { file, w } of tags) {
      const ok = /\bdata-fit-header\b/.test(w.whole) || w.words.some((c) => headNames.includes(c) && flexByRule(c));
      expect(ok, `${file}: .${name}: a pane head is a flex row by its own rule (\`display: flex\`) or the header rule (\`data-fit-header\`); the family sets none, so a view can still hide its head`).toBe(true);
    }
  });

  it.each(headNames.map((name) => [name] as const))('.%s: no rule that outranks or ties the family sizes the head', (name) => {
    const hits: string[] = [];
    for (const s of sheets) {
      if (s.name === HOME) continue;
      for (const d of s.decls) {
        if (!movesHead(d) || narrow(d)) continue;
        for (const sel of d.selectors) {
          if (classesOf(subjectOf(sel)).includes(name) && weight(sel) >= 2) hits.push(`${s.name}:${d.line} ${sel} { ${d.prop}: ${d.value} }`);
        }
      }
    }
    expect(hits, `a head's height, row and line are .pane-head's (page-head.css): a view sets its sides (padding-inline) and what stands in it\n${hits.join('\n')}`).toEqual([]);
  });
});
