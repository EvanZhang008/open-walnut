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
 * small ones (28 px), as the Tasks toolbar's. On Home the session header's tools stood 26 px down
 * beside the task panel's keys at 21 and the sidebar's at 20.5: those two bars are no pane heads,
 * and pad their top by the same token.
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
import { openingTagEnd, openingTags, topLevelProps } from './jsx-scan';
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

  it("Home's two top bars are no pane heads but pad their top by the shell row's token", () => {
    // The task panel's toolbar is an overlay over its list and a session header has two rows: neither
    // wears the class, both stand their first row of keys where the sidebar's header row is.
    const pads = (cls: string) => sheets.flatMap((s) => s.decls
      .filter((d) => d.prop === 'padding' && !narrow(d) && d.selectors.some((sel) => classesOf(subjectOf(sel)).includes(cls)))
      .map((d) => ({ where: `${s.name}:${d.line}`, selectors: d.selectors, parts: d.value.split(/\s+(?![^(]*\))/) })));
    const token = 'var(--shell-head-pad)';
    // A session header: its own rule, and the rules that take a hidden header's room away.
    const header = pads('session-panel-header');
    expect(header.some((d) => d.selectors.includes('.session-panel-header') && d.parts[0] === token), 'the session header pads its top by the token').toBe(true);
    for (const d of header) expect([token, '0'], `${d.where}: a session header's top padding is the shell row's, or none where a host or the phone's bar draws the head`).toContain(d.parts[0]);
    // The toolbar inside the shell; its plain rule is the frame outside it (the extension's panel).
    const toolbar = pads('todo-panel-toolbar').filter((d) => d.selectors.some((sel) => sel.includes('.app-shell-navigation')));
    expect(toolbar.length, 'the task panel toolbar has its rule inside the shell').toBeGreaterThan(0);
    for (const d of toolbar) expect([d.parts[0], d.parts[2] ?? d.parts[0]], `${d.where}: the toolbar's block padding is the shell row's`).toEqual([token, token]);
  });

  it("a session header of one row (a pending panel's, a draft's) is the shell's row whole", () => {
    // Two rows end far under the shell's line; one row with the two-row header's 10 px under it
    // ended 3.5 px under that line, a near miss beside the sidebar's and the toolbar's.
    const bottoms = sheets.flatMap((s) => s.decls
      .filter((d) => d.prop === 'padding-bottom' && !narrow(d) && d.selectors.some((sel) => classesOf(subjectOf(sel)).includes('session-panel-header')))
      .map((d) => ({ where: `${s.name}:${d.line}`, selectors: d.selectors, value: d.value })));
    // In Home's strip: a draft beside other session columns has two rows, and its column says so
    // in a custom property the header reads.
    const wide = (d: Decl) => (d.atRules ?? []).some((a) => a.startsWith('@media') && /min-width:\s*769px/.test(a));
    const want: Record<string, string> = {
      'pending-session-panel': 'var(--shell-head-pad)',
      'draft-session-panel': 'var(--draft-head-pad-bottom, var(--shell-head-pad))',
    };
    const strip = (panel: string) => new RegExp(`^\\.main-page-session-column\\s+\\.${panel}\\s*>\\s*\\.session-panel-header$`);
    for (const [panel, value] of Object.entries(want)) {
      const own = bottoms.filter((d) => d.selectors.some((sel) => strip(panel).test(sel.trim())));
      expect(own.map((d) => d.value), `.main-page-session-column .${panel} > .session-panel-header pads its bottom by the shell row's token`).toEqual([value]);
    }
    // The Ask Walnut slot's draft stands beside the task panel too: the same rule names it.
    const askDraft = /^\.ask-walnut-draft\s+\.draft-session-panel\s*>\s*\.session-panel-header$/;
    expect(bottoms.filter((d) => d.selectors.some((sel) => askDraft.test(sel.trim()))).map((d) => d.value), "the Ask Walnut slot's draft header pads its bottom as the strip's").toEqual([want['draft-session-panel']]);
    for (const d of bottoms) {
      expect(d.selectors.every((sel) => askDraft.test(sel.trim()) || Object.keys(want).some((panel) => strip(panel).test(sel.trim()))), `${d.where}: no other rule pads a session header's bottom (${d.selectors.join(', ')})`).toBe(true);
    }
    // Its frames with no header (loading, pending) hold the menu key where the draft's title row has it.
    const bare = sheets.flatMap((s) => s.decls.filter((d) => wide(d) && d.selectors.some((sel) => sel.trim() === '.ask-walnut-bare-header')).map((d) => `${d.prop}: ${d.value}`));
    expect(bare, "the bare menu key's spot on a wide window").toEqual(expect.arrayContaining(['top: var(--shell-head-pad)', 'left: 14px', 'height: 28px']));
    // What the draft's column says for two rows is said on a wide window only (a phone keeps its
    // own header, and its lifted close its 12 px), by the column that holds the draft. It asks its
    // children for the draft (`>`): asked of everything under it, the engine goes through the
    // column's whole chat (tests/e2e/browser/new-row-restyle-budget.spec.ts).
    const holdsDraft = /:has\(\s*>\s*\.draft-session-panel\s*\)/;
    const says = (prop: string) => sheets.flatMap((s) => s.decls.filter((d) => d.prop === prop).map((d) => ({ where: `${s.name}:${d.line}`, d })));
    for (const [prop, value] of [['--draft-head-pad-bottom', '10px'], ['--draft-row-gap', '2px'], ['--draft-close-top', 'var(--shell-head-pad)']] as const) {
      const all = says(prop);
      expect(all.map((x) => x.d.value), `${prop} is said once`).toEqual([value]);
      for (const { where, d } of all) {
        expect(wide(d), `${where}: ${prop} is said on a wide window only`).toBe(true);
        expect(d.selectors.every((sel) => subjectOf(sel.trim()).startsWith('.main-page-session-column') && holdsDraft.test(subjectOf(sel.trim()))), `${where}: ${prop} is said by the column that holds the draft as its child, on itself`).toBe(true);
      }
    }
    const lifted = sheets.flatMap((s) => s.decls.filter((d) => d.prop === 'top' && d.selectors.some((sel) => sel.includes('.draft-session-panel') && classesOf(subjectOf(sel)).includes('session-panel-close'))).map((d) => d.value));
    expect(lifted, "the draft's lifted close stands at the column's answer, 12 px where it gives none (a phone)").toEqual(['var(--draft-close-top, 12px)']);
  });

  it('a draft drawn deeper in a session column is a plain chat: it has no header for the column to give two rows', () => {
    // The column's rule finds its own draft, its child. One more draft can stand in a column, deeper:
    // the Drawing app's assistant, in a session's App pane (SessionPluginAppPane draws the app's pane
    // in the panel; DrawingWorkspace, DrawingAssistant, AskObjectDrawer, DraftSessionPanel). The rule
    // does not find it and need not while it is a plain chat, which draws no session header: every
    // reader of what the column says stands under that header.
    const code = (file: string) => tsx.find((t) => t.file === file)!.code;
    const drawers = openingTags(code('web/src/components/drawing/DrawingAssistant.tsx'), 'AskObjectDrawer');
    expect(drawers.length, 'DrawingAssistant draws its chat through AskObjectDrawer').toBeGreaterThan(0);
    for (const tag of drawers) expect(['', '{true}'], 'every AskObjectDrawer of DrawingAssistant is a plain chat').toContain(topLevelProps(tag).get('plainChat'));
    const drafts = openingTags(code('web/src/components/chat/AskObjectDrawer.tsx'), 'DraftSessionPanel');
    expect(drafts.length, 'AskObjectDrawer draws a draft').toBeGreaterThan(0);
    for (const tag of drafts) expect(tag, 'AskObjectDrawer hands plainChat on to its draft').toMatch(/\{\.\.\.\(props\.plainChat\s*\?\s*\{\s*plainChat:\s*true\b/);
    const draft = code('web/src/components/sessions/DraftSessionPanel.tsx');
    expect(draft.match(/className="session-panel-header"/g) ?? [], 'DraftSessionPanel draws one session header').toHaveLength(1);
    expect(draft, 'and only when it is not a plain chat').toMatch(/\{!plainChat\s*&&\s*<div className="session-panel-header">/);
    const header = draft.indexOf('<div className="session-panel-header">');
    const titleRows = [...draft.matchAll(/className="session-panel-header-top"/g)].map((m) => m.index!);
    expect(titleRows.length, "the draft's title row").toBeGreaterThan(0);
    for (const at of titleRows) expect(at > header && at < elementEnd(draft, header), "the draft's title row is drawn inside its session header").toBe(true);
    // Whatever the header holds reads the column: no rule of the draft's two rows names an element outside it.
    const readers = sheets.flatMap((s) => s.decls
      .filter((d) => /var\(--draft-(tool-row|row-gap|head-pad-bottom|close-top)\b/.test(d.value))
      .flatMap((d) => d.selectors.map((sel) => ({ where: `${s.name}:${d.line}`, sel: sel.trim() }))));
    expect(readers.length, 'the rules that read what the column says').toBeGreaterThan(0);
    for (const r of readers) expect(r.sel, `${r.where}: read under the draft's session header`).toMatch(/\.session-panel-header/);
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
