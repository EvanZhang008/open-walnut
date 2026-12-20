/**
 * A dialog that is named by words draws its title in one type: `app-modal-title` (globals.css),
 * 15 px, weight 600, line 1.4.
 *
 * 2026-12-20, the UI audit, measured on every dialog head (`wn-dialog-head`): the title was 15 px
 * and 600 in eleven dialogs and something of its own in seven more: 14 px bold (Choose a task),
 * 16 px (a plugin's dialog, the drawing pad), 17 px bold (Passwords' import), and 15 px on a line
 * of 20 or 22.5 (a Settings detail, a router's settings). The user, 2026-11-23, of controls that
 * each had a look: "why they are not even consistent".
 *
 * So the head of a dialog holds its title in the one class, and no stylesheet gives that title a
 * size or a weight of its own. A head that is not a dialog's name in words is another kind and is
 * listed with what it is: the bar of a viewer (the name of the file, the session or the command
 * it shows) and the head of a pane or a sheet (the pane title, page-head.css).
 *
 * A rule is read as the title's when its subject is the title class under anything, a class
 * written beside it on the title's tag, or a heading or `[data-fit-title]` under the class of a
 * dialog's head or of the dialog itself (`.x-dialog h2`: the shape of four of the seven).
 *
 * What this does not see: a title drawn by a component the head only names, a head whose class
 * is built at run time, an inline style, and a rule that reaches the title by its place alone
 * (`.x-head > :first-child`). The type itself is measured in the browser:
 * tests/e2e/browser/dialog-title.ts (`expectDialogTitleType`).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { stripComments } from './source-text-scan';

const TITLE_CLASS = 'app-modal-title';

interface Head { file: string; line: number; classes: string[]; own: string; wearsTitle: boolean; beside: string[]; dialog: string[] }

/** The class words written in the first `className` of an open tag, `${on ? ' x' : ''}` words too. */
function classWords(open: string): string[] {
  const literal = /className=\{?\s*(`[^`]*`|'[^']*'|"[^"]*")/.exec(open)?.[1] ?? '';
  const words = literal.slice(1, -1).replace(/\$\{[^}]*\}/g, (expr) => ` ${[...expr.matchAll(/['"]([^'"]*)['"]/g)].map((q) => q[1]).join(' ')} `);
  return words.split(/\s+/).filter((c) => /^[A-Za-z][\w-]*$/.test(c));
}

/** Every element of one file that wears `wn-dialog-head`, with what it holds up to its close key. */
function headsIn(file: string, src: string): Head[] {
  const code = stripComments(src);
  const out: Head[] = [];
  for (const m of code.matchAll(/\bwn-dialog-head\b/g)) {
    const open = code.lastIndexOf('<', m.index!);
    if (open < 0) continue;
    const classes = classWords(code.slice(open, open + 400));
    if (!classes.includes('wn-dialog-head')) continue;
    const rest = code.slice(open, open + 2500);
    const close = rest.indexOf('wn-dialog-close');
    const inside = close > 0 ? rest.slice(0, close) : rest.slice(0, 1200);
    // The classes written beside the title class on the title's own tag.
    const beside = [...inside.matchAll(/className=\{?\s*[`'"]([^`'"]*)[`'"]/g)]
      .map((c) => c[1]!.split(/\s+/))
      .filter((words) => words.includes(TITLE_CLASS))
      .flatMap((words) => words.filter((w) => w !== TITLE_CLASS && w !== 'wn-dialog-head' && /^[A-Za-z][\w-]*$/.test(w)));
    // The dialog the head stands in: the nearest element before it that wears `wn-dialog`.
    const before = code.slice(Math.max(0, open - 6000), open);
    const dialog = [...before.matchAll(/className=\{?\s*(`[^`]*`|'[^']*'|"[^"]*")/g)]
      .map((c) => classWords(c[0]))
      .filter((words) => words.includes('wn-dialog'))
      .at(-1)
      ?.filter((w) => !/^(?:wn-|is-)/.test(w)) ?? [];
    out.push({
      file,
      line: code.slice(0, open).split('\n').length,
      classes,
      own: classes.find((c) => c !== 'wn-dialog-head') ?? 'wn-dialog-head',
      wearsTitle: new RegExp(`(?<![\\w-])${TITLE_CLASS}(?![\\w-])`).test(inside),
      beside,
      dialog,
    });
  }
  return out;
}

/**
 * Heads that are not a dialog's name in words, by `file | the head's own class`, each with what it
 * is. Only these, and only fewer: a new dialog that borrows a viewer's bar is asked what it is.
 */
const OTHER_KIND: Record<string, string> = {
  'components/common/FileViewer.tsx | file-viewer-header': 'a viewer\'s bar: the name of the file it shows, beside the viewer\'s keys',
  'components/sessions/BackgroundTasksPanel.tsx | wf-modal-header': 'a viewer\'s bar: the background tasks of a session',
  'components/sessions/WorkflowTranscriptModal.tsx | wf-modal-header': 'a viewer\'s bar: a workflow\'s transcript',
  'components/sessions/SessionRawView.tsx | raw-view-bar': 'a viewer\'s bar: a session\'s raw record',
  'components/sessions/SessionTerminal.tsx | session-terminal-header': 'a viewer\'s bar: the terminal of a session',
  'components/sessions/BashToolCall.tsx | plan-popup-header': 'a viewer\'s bar: a command and its output, in muted words over the text itself',
  'components/sessions/SessionPanel.tsx | plan-popup-header': 'a viewer\'s bar: a plan, in muted words over the text itself',
  'components/notes/GlobalNotesPopup.tsx | notes-popup-header': 'a pane in a popup: its title is the pane title (page-head.css)',
  'components/org/OrgChartSheet.tsx | org-sheet-head': 'a sheet\'s head: its title is the pane title (page-head.css)',
  'components/notes/wiki-link/WikiLinkDisambiguation.tsx | notes-wikilink-disambig-header': 'a sentence that asks which note is meant, not a title',
};
const kindKey = (h: Pick<Head, 'file' | 'own'>) => `${h.file} | ${h.own}`;

/**
 * A rule that sets the type of a title that wears the title class, by `file | selector`, with why.
 * Only these, and only fewer.
 */
const OWN_TYPE: Record<string, string> = {
  'styles/first-run.css | .fr-head .app-modal-title': 'the first-run dialog is headed by an uppercase section label over its steps ("SET UP WALNUT"), the look of every section label',
};

const TYPE_PROPS = new Set(['font-size', 'font-weight', 'line-height', 'font']);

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

const classesOf = (s: string) => [...s.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]!);

interface TypeRule { file: string; line: number; selector: string; decl: string }

/**
 * Rules of one style sheet that give a dialog title a type of its own. `scopes` are the classes of
 * the word dialogs' heads and of the dialogs they stand in.
 */
function ownTypes(file: string, css: string, scopes: ReadonlySet<string>, besideClasses: ReadonlySet<string>): TypeRule[] {
  const out: TypeRule[] = [];
  for (const d of scanCss(file, css)) {
    if (!TYPE_PROPS.has(d.prop)) continue;
    for (const raw of d.selectors) {
      const selector = raw.trim();
      const subject = subjectOf(selector);
      if (subject.includes('::')) continue;
      const subjectClasses = classesOf(subject);
      const family = selector === `.${TITLE_CLASS}`;
      // the title class itself under anything; a class written beside it; a title by its tag or its
      // mark under a dialog's head or the dialog itself
      const titleByPlace = /^h[12]\b/.test(subject) || /^:is\(h[12]\)/.test(subject) || subject.includes('[data-fit-title]');
      const hit = (!family && subjectClasses.includes(TITLE_CLASS))
        || subjectClasses.some((c) => besideClasses.has(c))
        || (titleByPlace && classesOf(selector).some((c) => scopes.has(c) || c === 'wn-dialog-head' || c === 'wn-dialog'));
      if (hit) out.push({ file, line: d.line, selector, decl: `${d.prop}: ${d.value}` });
    }
  }
  return out;
}

describe('dialog titles: one type', () => {
  const heads = walk(WEB_SRC, ['.tsx'])
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .sort()
    .flatMap((f) => headsIn(path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
  const wordHeads = heads.filter((h) => !(kindKey(h) in OTHER_KIND));
  const headClasses = new Set(wordHeads.flatMap((h) => [...h.classes, ...h.dialog]).filter((c) => c !== 'wn-dialog-head' && c !== TITLE_CLASS));
  // `wn-title` is the text-fit family's mark (a title that wraps), not a look of this title.
  const besideClasses = new Set(heads.flatMap((h) => h.beside).filter((c) => c !== 'wn-title'));
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), css: fs.readFileSync(f, 'utf8') }));
  const found = sheets.flatMap((s) => ownTypes(s.file, s.css, headClasses, besideClasses));
  const key = (r: TypeRule) => `${r.file} | ${r.selector}`;

  it('reads the dialog heads of the app', () => {
    expect(heads.length).toBeGreaterThan(25);
    expect(wordHeads.length).toBeGreaterThan(15);
    expect(headClasses.has('pw-modal-head')).toBe(true);
    // the dialog's own class too: `.hii-selector h2` was one of the seven
    expect(headClasses.has('hii-selector')).toBe(true);
    expect(headClasses.has('plugin-dialog')).toBe(true);
    expect(besideClasses.has('settings-detail-dialog-title')).toBe(true);
  });

  it('the head of a dialog named by words holds its title in the title class', () => {
    const off = wordHeads.filter((h) => !h.wearsTitle).map((h) => `${h.file}:${h.line} ${h.classes.join(' ')}`);
    expect(off, `a dialog's title wears ${TITLE_CLASS}; a head of another kind (a viewer's bar, a pane's head) joins OTHER_KIND with what it is`).toEqual([]);
  });

  it('no style sheet gives a dialog title a size or a weight of its own', () => {
    const off = found.filter((r) => !(key(r) in OWN_TYPE)).map((r) => `${r.file}:${r.line} ${r.selector} { ${r.decl} }`);
    expect(off, `the type of a dialog's title is ${TITLE_CLASS}'s alone (globals.css)`).toEqual([]);
  });

  it('the listed heads and rules only get fewer, and each is still there', () => {
    const owns = new Set(heads.map(kindKey));
    expect(Object.keys(OTHER_KIND).filter((k) => !owns.has(k)), 'gone from the app: take it out of OTHER_KIND').toEqual([]);
    expect(Object.keys(OTHER_KIND).length).toBeLessThanOrEqual(10);
    const live = new Set(found.map(key));
    expect(Object.keys(OWN_TYPE).filter((k) => !live.has(k)), 'gone from the style sheets: take it out of OWN_TYPE').toEqual([]);
    expect(Object.keys(OWN_TYPE).length).toBeLessThanOrEqual(1);
    for (const why of [...Object.values(OTHER_KIND), ...Object.values(OWN_TYPE)]) expect(why.length).toBeGreaterThan(20);
  });

  it('the family rule is the type the standard names', () => {
    const globals = sheets.find((s) => s.file === 'styles/globals.css')!.css;
    const rule = /(?:^|\n)\.app-modal-title \{([^}]*)\}/.exec(globals)?.[1] ?? '';
    expect(rule).toMatch(/font-size: var\(--font-size-lg\);/);
    expect(rule).toMatch(/font-weight: 600;/);
    expect(rule).toMatch(/line-height: 1\.4;/);
  });

  it('finds each shape of a head and of a rule with its own type', () => {
    const tsx = [
      '<header className="x-head wn-dialog-head" data-fit-header=""><h2 className="app-modal-title x-title" data-fit-title="">T</h2><button className="btn btn-icon wn-dialog-close">x</button></header>',
      '<div className={`y-head${wide ? " is-wide" : ""} wn-dialog-head`}><h2 data-fit-title="">T</h2><button className="btn btn-icon wn-dialog-close">x</button><div className="app-modal-title">later</div></div>',
      '{/* a wn-dialog-head in a comment is no head */}',
      '<div className="app-modal-title z-title wn-dialog-head"><span>T</span></div>',
    ].join('\n');
    expect(headsIn('a.tsx', tsx).map((h) => [h.line, h.own, h.wearsTitle, h.beside])).toEqual([
      [1, 'x-head', true, ['x-title']],
      [2, 'y-head', false, []],
      [4, 'app-modal-title', true, ['z-title']],
    ]);
    // A class that only starts like the title class is not it; the dialog's own classes are read.
    const boxed = '<div className={`q-box wn-dialog${wide ? " is-wide" : ""}`} role="dialog"><header className="q-head wn-dialog-head"><div className="app-modal-title-row"><h2>T</h2></div><button className="btn btn-icon wn-dialog-close">x</button></header></div>';
    expect(headsIn('b.tsx', boxed).map((h) => [h.own, h.wearsTitle, h.dialog])).toEqual([['q-head', false, ['q-box']]]);
    const css = [
      '.app-modal-title { font-size: var(--font-size-lg); font-weight: 600; line-height: 1.4; }',
      '.x-head .app-modal-title { flex: 1; min-width: 0; }',
      '.x-head .app-modal-title { font-size: 17px; }',
      '.x-title { margin: 0; line-height: 20px; }',
      '.y-head h2 { margin: 0; font-weight: 700; }',
      '.y-head h2::after { font-size: 10px; }',
      '.y-head .y-note { font-size: 12px; }',
      '.other h2 { font-size: 20px; }',
      '.q-box h2 { font-size: 14px; }',
      '.q-box h3 { font-size: 13px; }',
      '.q-box [data-fit-title] { font-weight: 700; }',
      '.wn-dialog-head h2 { font-size: 16px; }',
      '.q-box :is(h2) { line-height: 2; }',
    ].join('\n');
    expect(ownTypes('a.css', css, new Set(['x-head', 'y-head', 'q-box']), new Set(['x-title'])).map((r) => `${r.line} ${r.selector} ${r.decl}`)).toEqual([
      '3 .x-head .app-modal-title font-size: 17px',
      '4 .x-title line-height: 20px',
      '5 .y-head h2 font-weight: 700',
      '9 .q-box h2 font-size: 14px',
      '11 .q-box [data-fit-title] font-weight: 700',
      '12 .wn-dialog-head h2 font-size: 16px',
      '13 .q-box :is(h2) line-height: 2',
    ]);
  });
});
