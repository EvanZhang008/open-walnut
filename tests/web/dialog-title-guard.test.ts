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
 * Seven more titles had a type of their own outside the first guard's sight. Three stood in a
 * head that was listed as a viewer's bar though its title is plain words (Background tasks and a
 * workflow's transcript 14 px, the raw view 14 px bold). Four stood in a dialog with no head of
 * the family (`wn-dialog` and no `wn-dialog-head`: a question with its keys at the foot, a dialog
 * whose top row holds a search field): Libraries 14 px and 500, the Org chart's question and its
 * node form 650, the mail unsubscribe plan a size and weight of its own. So a dialog with no
 * head is read too: it holds the title class, or is listed with what it shows instead of a name
 * in words.
 *
 * A rule is read as the title's when its subject is the title class under anything, a class
 * written beside it on the title's tag, or the title by its place under the class of a dialog's
 * head or of the dialog itself: an `h1`, an `h2` or `[data-fit-title]` (`.x-dialog h2`: the shape
 * of four of the first seven), and an `h3` to `h6`, a `strong` or a `b` where that tag is the one
 * the dialog's title is written in (`.x-bar strong`; an `h3` elsewhere in a dialog is a section
 * of its body).
 *
 * What this does not see: a title drawn by a component the head only names, a head whose class
 * is built at run time, an inline style, a rule that reaches the title by its place alone
 * (`.x-head > :first-child`), a heading under a head that is not of the family
 * (`.x-head h2` where `x-head` wears no `wn-dialog-head`), a title written in a `div` or a
 * `span` and reached by that tag, a dialog listed as not named by words that later gets a title
 * of its own, a dialog that wears no `wn-dialog` (the Passwords unlock sheet draws the gate's
 * card), and a title class that stands after a dialog in its file but belongs to something else.
 * The type itself is measured in the browser:
 * tests/e2e/browser/dialog-title.ts (`expectDialogTitleType`).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { stripComments } from './source-text-scan';

const TITLE_CLASS = 'app-modal-title';

interface Head { file: string; line: number; classes: string[]; own: string; wearsTitle: boolean; beside: string[]; dialog: string[]; titleTags: string[] }

/** The tags that wear the title class in a piece of markup (`h2`, `h3`, `strong`). */
function titleTagsIn(markup: string): string[] {
  return [...markup.matchAll(/<([A-Za-z][\w.]*)\b[^<>]*?className=\{?\s*[`'"]([^`'"]*)[`'"]/g)]
    .filter((m) => m[2]!.split(/\s+/).includes(TITLE_CLASS))
    .map((m) => m[1]!.toLowerCase());
}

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
      titleTags: titleTagsIn(inside),
    });
  }
  return out;
}

interface Dialog { file: string; line: number; own: string; classes: string[]; hasHead: boolean; wearsTitle: boolean; titleTags: string[] }

const TITLE_WORD = new RegExp(`(?<![\\w-])${TITLE_CLASS}(?![\\w-])`);

/**
 * Every element of one file that wears `wn-dialog`, with what stands between it and the next one
 * (or the end of the file): a head of the family, the title class.
 */
function dialogsIn(file: string, src: string): Dialog[] {
  const code = stripComments(src);
  const found: { open: number; classes: string[] }[] = [];
  for (const m of code.matchAll(/(?<![\w-])wn-dialog(?![\w-])/g)) {
    const open = code.lastIndexOf('<', m.index!);
    if (open < 0 || found.some((f) => f.open === open)) continue;
    const classes = classWords(code.slice(open, open + 600));
    if (classes.includes('wn-dialog')) found.push({ open, classes });
  }
  return found.map((d, i) => {
    const inside = code.slice(d.open, found[i + 1]?.open ?? code.length);
    const isOwn = (c: string) => !/^(?:wn-|is-)/.test(c) && c !== 'app-modal';
    const own = d.classes.filter(isOwn);
    // Its name is the last class it always wears (written before any `${...}` of a template).
    const literal = /className=\{?\s*(`[^`]*`|'[^']*'|"[^"]*")/.exec(code.slice(d.open, d.open + 600))?.[1] ?? '';
    const always = literal.slice(1, -1).split('${')[0]!.split(/\s+/).filter((c) => /^[A-Za-z][\w-]*$/.test(c) && isOwn(c));
    return {
      file,
      line: code.slice(0, d.open).split('\n').length,
      own: always.at(-1) ?? own.at(-1) ?? 'wn-dialog',
      classes: own,
      hasHead: /(?<![\w-])wn-dialog-head(?![\w-])/.test(inside),
      wearsTitle: TITLE_WORD.test(inside),
      titleTags: titleTagsIn(inside),
    };
  });
}

/**
 * Heads that are not a dialog's name in words, by `file | the head's own class`, each with what it
 * is. Only these, and only fewer: a new dialog that borrows a viewer's bar is asked what it is.
 */
const OTHER_KIND: Record<string, string> = {
  'components/common/FileViewer.tsx | file-viewer-header': 'a viewer\'s bar: the name of the file it shows, beside the viewer\'s keys',
  'components/sessions/SessionTerminal.tsx | session-terminal-header': 'a viewer\'s bar: the folder of a terminal, beside the terminal\'s keys',
  'components/sessions/BashToolCall.tsx | plan-popup-header': 'a viewer\'s bar: a command and its output, in muted words over the text itself',
  'components/sessions/SessionPanel.tsx | plan-popup-header': 'a viewer\'s bar: a plan, in muted words over the text itself',
  'components/notes/GlobalNotesPopup.tsx | notes-popup-header': 'a pane in a popup: its title is the pane title (page-head.css)',
  'components/org/OrgChartSheet.tsx | org-sheet-head': 'a sheet\'s head: its title is the pane title (page-head.css)',
  'components/notes/wiki-link/WikiLinkDisambiguation.tsx | notes-wikilink-disambig-header': 'a sentence that asks which note is meant, not a title',
};
const kindKey = (h: Pick<Head, 'file' | 'own'>) => `${h.file} | ${h.own}`;

/**
 * Dialogs with no head of the family that are not named by words, by `file | the dialog's own
 * class`, each with what it shows instead. Only these, and only fewer.
 */
const NO_WORD_TITLE: Record<string, string> = {
  'components/approvals/ApprovalPrompts.tsx | approval-dialog': 'the request to approve: its own sentence leads the dialog, in the type the card draws it in, one step larger',
  'components/chat/DrawingPad.tsx | drawing-app-dialog': 'the drawing app in a full window: its tools fill the top, there is no name to read',
  'components/inbox/LetterReader.tsx | hib-reader': 'a letter\'s reader: the letter\'s subject leads it, in the reader\'s own type',
  'components/notes/CommandPalette.tsx | notes-cmdk': 'a palette: a search field and its results, with no title',
  'components/tasks/TaskDetailModal.tsx | task-detail-modal': 'a task\'s pane in a dialog: the pane brings its own head (the task\'s title)',
  'components/sessions/SessionTerminal.tsx | session-terminal-panel': 'the terminal: its bar is a component written above it in the file (session-terminal-header, listed in OTHER_KIND)',
};

/**
 * A rule that sets the type of a title that wears the title class, by `file | selector`, with why.
 * Only these, and only fewer.
 */
const OWN_TYPE: Record<string, string> = {
  'styles/first-run.css | .fr-head .app-modal-title': 'the first-run dialog is headed by an uppercase section label over its steps ("SET UP WALNUT"), the look of every section label',
};

/** The classes written beside the title class on the same tag, anywhere in one file. */
function besideIn(src: string): string[] {
  return [...stripComments(src).matchAll(/className=\{?\s*[`'"]([^`'"]*)[`'"]/g)]
    .map((c) => c[1]!.split(/\s+/))
    .filter((words) => words.includes(TITLE_CLASS))
    .flatMap((words) => words.filter((w) => w !== TITLE_CLASS && w !== 'wn-dialog-head' && /^[A-Za-z][\w-]*$/.test(w)));
}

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
 * the word dialogs' heads and of the dialogs they stand in, each with the tags its title is
 * written in.
 */
function ownTypes(file: string, css: string, scopes: ReadonlyMap<string, ReadonlySet<string>>, besideClasses: ReadonlySet<string>): TypeRule[] {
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
      // mark under a dialog's head or the dialog itself. An `h1`, an `h2` and the fit mark are a
      // title in any dialog; an `h3` to `h6`, a `strong` or a `b` only where the title is written in it.
      const tag = /^(?::is\()?(h[1-6]|strong|b)\b/.exec(subject)?.[1];
      const under = classesOf(selector);
      const byPlace = tag === 'h1' || tag === 'h2' || subject.includes('[data-fit-title]')
        ? under.some((c) => scopes.has(c) || c === 'wn-dialog-head' || c === 'wn-dialog')
        : tag !== undefined && under.some((c) => scopes.get(c)?.has(tag));
      const hit = (!family && subjectClasses.includes(TITLE_CLASS))
        || subjectClasses.some((c) => besideClasses.has(c))
        || byPlace;
      if (hit) out.push({ file, line: d.line, selector, decl: `${d.prop}: ${d.value}` });
    }
  }
  return out;
}

describe('dialog titles: one type', () => {
  const sources = walk(WEB_SRC, ['.tsx'])
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .sort()
    .map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
  const heads = sources.flatMap((s) => headsIn(s.file, s.src));
  const wordHeads = heads.filter((h) => !(kindKey(h) in OTHER_KIND));
  const dialogs = sources.flatMap((s) => dialogsIn(s.file, s.src));
  const bare = dialogs.filter((d) => !d.hasHead);
  const wordBare = bare.filter((d) => !(kindKey(d) in NO_WORD_TITLE));
  // Each class of a word dialog or of its head, with the tags its title is written in.
  const scopes = new Map<string, Set<string>>();
  const scope = (classes: string[], tags: string[]) => {
    for (const c of classes) {
      if (c === 'wn-dialog-head' || c === TITLE_CLASS) continue;
      const set = scopes.get(c) ?? new Set<string>();
      for (const t of tags) set.add(t);
      scopes.set(c, set);
    }
  };
  for (const h of wordHeads) scope([...h.classes, ...h.dialog], h.titleTags);
  for (const d of wordBare) scope(d.classes, d.titleTags);
  // Every class written beside the title class on a title's tag, in a head or not. `wn-title` is
  // the text-fit family's mark (a title that wraps), not a look of this title.
  const besideClasses = new Set(sources.flatMap((s) => besideIn(s.src)).filter((c) => c !== 'wn-title'));
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), css: fs.readFileSync(f, 'utf8') }));
  const found = sheets.flatMap((s) => ownTypes(s.file, s.css, scopes, besideClasses));
  const key = (r: TypeRule) => `${r.file} | ${r.selector}`;

  it('reads the dialog heads of the app', () => {
    expect(heads.length).toBeGreaterThan(25);
    expect(wordHeads.length).toBeGreaterThan(15);
    expect(scopes.has('pw-modal-head')).toBe(true);
    // the dialog's own class too: `.hii-selector h2` was one of the first seven
    expect(scopes.has('hii-selector')).toBe(true);
    expect(scopes.has('plugin-dialog')).toBe(true);
    expect(besideClasses.has('settings-detail-dialog-title')).toBe(true);
    // the dialogs with no head of the family, and a title's own class outside a head
    expect(dialogs.length).toBeGreaterThan(40);
    expect(bare.length).toBeGreaterThan(12);
    expect(scopes.has('drawing-library-dialog')).toBe(true);
    // the tag a title is written in, where it is not an h1 or an h2
    expect(scopes.get('raw-view-bar')?.has('strong')).toBe(true);
    expect(scopes.get('oc-confirm')?.has('h3')).toBe(true);
    expect(besideClasses.has('oc-confirm-title')).toBe(true);
  });

  it('a dialog with no head of the family holds its title in the title class', () => {
    const off = wordBare.filter((d) => !d.wearsTitle).map((d) => `${d.file}:${d.line} ${d.classes.join(' ')}`);
    expect(off, `a dialog's title wears ${TITLE_CLASS}; a dialog that is not named by words (a reader, a palette, a pane) joins NO_WORD_TITLE with what it shows`).toEqual([]);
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
    expect(Object.keys(OTHER_KIND).length).toBeLessThanOrEqual(7);
    // a listed dialog is still there, still has no head, and still holds no title class
    const still = new Set(bare.filter((d) => !d.wearsTitle).map(kindKey));
    expect(Object.keys(NO_WORD_TITLE).filter((k) => !still.has(k)), 'gone, or it has a head or the title class now: take it out of NO_WORD_TITLE').toEqual([]);
    expect(Object.keys(NO_WORD_TITLE).length).toBeLessThanOrEqual(6);
    const live = new Set(found.map(key));
    expect(Object.keys(OWN_TYPE).filter((k) => !live.has(k)), 'gone from the style sheets: take it out of OWN_TYPE').toEqual([]);
    expect(Object.keys(OWN_TYPE).length).toBeLessThanOrEqual(1);
    for (const why of [...Object.values(OTHER_KIND), ...Object.values(NO_WORD_TITLE), ...Object.values(OWN_TYPE)]) expect(why.length).toBeGreaterThan(20);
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
    expect(headsIn('a.tsx', tsx).map((h) => h.titleTags)).toEqual([['h2'], [], ['div']]);
    // A class that only starts like the title class is not it; the dialog's own classes are read.
    const boxed = '<div className={`q-box wn-dialog${wide ? " is-wide" : ""}`} role="dialog"><header className="q-head wn-dialog-head"><div className="app-modal-title-row"><h2>T</h2></div><button className="btn btn-icon wn-dialog-close">x</button></header></div>';
    expect(headsIn('b.tsx', boxed).map((h) => [h.own, h.wearsTitle, h.dialog])).toEqual([['q-head', false, ['q-box']]]);
    // Each dialog is read up to the next one: a head of the family, the title class, its own classes.
    const three = [
      boxed,
      '<form className="app-modal r-shell r-ask wn-dialog" role="dialog"><h3 className="app-modal-title r-title">Sure?</h3><div className="wn-dialog-foot" /></form>',
      "<div className={`s-view${embedded ? ' s-embedded' : ' wn-dialog'}`}><strong>Raw</strong></div>",
      '{/* a wn-dialog in a comment is no dialog */}',
    ].join('\n');
    expect(dialogsIn('c.tsx', three).map((d) => [d.line, d.own, d.classes, d.hasHead, d.wearsTitle])).toEqual([
      [1, 'q-box', ['q-box'], true, false],
      [2, 'r-ask', ['r-shell', 'r-ask'], false, true],
      [3, 's-view', ['s-view', 's-embedded'], false, false],
    ]);
    expect(besideIn(three)).toEqual(['r-title']);
    expect(dialogsIn('c.tsx', three).map((d) => d.titleTags)).toEqual([[], ['h3'], []]);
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
      '.r-ask h3 { font-weight: 650; }',
      '.s-bar strong { font-size: 14px; }',
      '.s-bar b { font-size: 14px; }',
      '.r-ask button { font-size: 12px; }',
    ].join('\n');
    // q-box's title is an h2, r-ask's an h3, s-bar's a strong: an h3 under q-box is a section of its body.
    const scopes = new Map([['x-head', new Set<string>()], ['y-head', new Set<string>()], ['q-box', new Set(['h2'])], ['r-ask', new Set(['h3'])], ['s-bar', new Set(['strong'])]]);
    expect(ownTypes('a.css', css, scopes, new Set(['x-title'])).map((r) => `${r.line} ${r.selector} ${r.decl}`)).toEqual([
      '3 .x-head .app-modal-title font-size: 17px',
      '4 .x-title line-height: 20px',
      '5 .y-head h2 font-weight: 700',
      '9 .q-box h2 font-size: 14px',
      '11 .q-box [data-fit-title] font-weight: 700',
      '12 .wn-dialog-head h2 font-size: 16px',
      '13 .q-box :is(h2) line-height: 2',
      '14 .r-ask h3 font-weight: 650',
      '15 .s-bar strong font-size: 14px',
    ]);
  });
});
