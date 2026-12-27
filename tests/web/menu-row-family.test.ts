/**
 * One row, one key-hint footer, one open trigger for every menu (web/src/styles/overlay-family.css).
 *
 * 2026-11-23, the UI audit: 54 menus drew their one-line rows at eleven heights from 24 to 36 px; four
 * key-hint footers had four paddings, three type sizes and filled, outlined and bare keys; two menu
 * triggers stayed grey while their menu was open, where the others turn on. The user: "all of it
 * should be consistent".
 *
 *   1. Every row class of a hand-built `wn-menu` box is in the family's row list (one height,
 *      --overlay-row-height), or named below with why it is not one line of words.
 *   2. Every footer of key hints is `wn-menu-foot`, and every key cap in one is `wn-key`.
 *   3. Every button that opens a menu or popover (its ref is the anchor or trigger the surface is placed
 *      against) says so with aria-haspopup, so the button family draws it on while open.
 *   4. Under the pointer, and under the keyboard's highlight, a row is the one light grey (--bg-hover) in
 *      every menu. 2026-12-12, the UI audit: the task menus, the shared context menu, the + and send
 *      menus and the vault's menus answered in the accent tint, the agent and command card menus in
 *      --bg-secondary, the pickers and the other menus in --bg-hover. The user's pick, 2026-12-15: all
 *      of them the light grey, with blue left to the current value (the Picked row's name). The
 *      scan reads the stylesheets of web/src; a plugin's styles (strings in its own source) are not in it.
 *   5. A row has the family's corner wherever it stands in a menu: the corner rule names the row list
 *      class for class. 2026-12-23, a sweep of the session panel's menus: the corner was given to
 *      role'd rows and to direct children only, so the task menu's group toggles and the rows a group
 *      opens (plain buttons inside the group) answered the pointer with a square fill.
 *   6. A row that holds the keyboard's focus is that grey with the family's 2 px accent ring inside
 *      it, by one rule of the family. 2026-12-24, the UI audit: a focused row was the browser's own
 *      thin dark ring in 24 menus, the grey alone in three, an accent ring with no grey in four (two of
 *      them outside the row, where a menu clips it) and the text colour's ring in the model and mode
 *      menus. No sheet draws a focused row another way.
 *   7. A row that deletes answers the pointer and the keyboard in one red tint (--error-subtle, the
 *      error's 10 % fill), by one rule of the family that names every danger row of a menu.
 *      2026-12-25, the UI audit: the task menu and the shared context menu answered in a 12 % red,
 *      the notes and file tree menus in 10 %, the command card's menu in a literal 8 % red, and the
 *      agent card's, the send, the board lane's, the thread and the calendar's menus in the grey.
 *   8. A menu built by hand writes its rows as the family's plain row (`wn-menu-row`), never by a
 *      rule on the bare `button` element of its box. 2026-12-25, the UI audit: the right-click
 *      menus of the notes tree, the file tree, a code view and the calendar drew every `button` in
 *      the box, in two skins, out of sight of these lists, with the browser's ring under the keyboard.
 * The drawn height of the big menus' rows is checked in tests/e2e/browser/big-menu-shape.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { sourceLiterals } from '../helpers/source-literals';
import { scanCss, walk } from './css-scan';

const WEB_SRC = path.join(__dirname, '../../web/src');
const FAMILY_CSS = fs.readFileSync(path.join(WEB_SRC, 'styles/overlay-family.css'), 'utf8');
const rel = (f: string) => path.relative(WEB_SRC, f).split(path.sep).join('/');
const tsx = walk(WEB_SRC, ['.tsx']);

/** The classes the family's row rule names (the `html :is(.wn-menu, .wn-overlay) :is(...)` list). */
function familyRows(): Set<string> {
  const m = FAMILY_CSS.match(/html :is\(\.wn-menu, \.wn-overlay\) :is\(([^)]*)\)/);
  if (!m) throw new Error('overlay-family.css has no row rule');
  return new Set([...m[1].matchAll(/\.([\w-]+)/g)].map((x) => x[1]));
}

/** Row classes of a menu box that are not one line of words, each with why. */
const NOT_A_ONE_LINE_ROW: Record<string, string> = {
  'adopt-worker-row': 'a task title over its project line: two lines by design',
  'session-control-option': "a mode's name over its description: two lines by design",
  'org-organize-act': "an Organize action's name and, at its right, what it would touch: one line, its words read and not drawn (tests/web/thread-organize-render.test.ts)",
  'org-organize-prompt-key': "the icon key at the end of an Organize row (View prompt opens a dialog), a control beside the row's action, not a row",
  'cal-form-row': "the event form's calendar field, a trigger inside a form, not a menu row",
  'tp-row-title': "a table row's title, not a menu row",
  'session-taskbar-open': "a key inside the taskbar's More row (.session-taskbar-more-row is the row)",
  'session-taskbar-close': "a key inside the taskbar's More row (.session-taskbar-more-row is the row)",
  'wn-context-menu-pill': 'a pill in a run of pills: the shared Chip',
  'tag-pills-menu-row': 'a run of tag pills, the chip family',
  'badge': 'a badge that opens a menu, not a row in one',
};

const ROLE = /role=["'{](?:`|")?(menuitem\w*|option)/;
const TAG = /<(button|a|div|li)\b(?:[^>"'{]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*?>/g;

function staticClasses(tag: string): string[] {
  const m = tag.match(/className=(?:"([^"]*)"|\{`([^`]*)`\})/);
  if (!m) return [];
  return (m[1] ?? m[2]).split('${')[0].split(/\s+/).filter(Boolean);
}

describe('one row height for every menu', () => {
  it('every row class of a menu box is a family row, or named with why not', () => {
    const rows = familyRows();
    const off: string[] = [];
    for (const f of tsx) {
      const src = fs.readFileSync(f, 'utf8');
      if (!/className=\{?[`"'][^`"']*\bwn-menu(?![\w-])/.test(src)) continue;
      for (const m of src.matchAll(TAG)) {
        const tag = m[0];
        const classes = staticClasses(tag);
        const rowish = ROLE.test(tag) || (m[1] === 'button' && classes.some((c) => /(?:^|-)(item|row|opt|option)$/.test(c)));
        if (!rowish) continue;
        // A row with a role and no class at all is drawn by nobody's list: it names the family's plain row.
        if (!classes.length) { if (m[1] === 'button' && !/\bclassName=/.test(tag)) off.push(`${rel(f)}:${src.slice(0, m.index).split('\n').length} <button role> with no class`); continue; }
        if (classes.some((c) => rows.has(c) || c in NOT_A_ONE_LINE_ROW)) continue;
        off.push(`${rel(f)}:${src.slice(0, m.index).split('\n').length} .${classes[0]}`);
      }
    }
    expect(off, 'add the row class to the row rule in overlay-family.css, or name it in NOT_A_ONE_LINE_ROW with why; a plain row of a menu built by hand is `wn-menu-row`').toEqual([]);
  });

  it('the exceptions are still in the source', () => {
    const all = tsx.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    for (const c of Object.keys(NOT_A_ONE_LINE_ROW)) expect(all, c).toMatch(new RegExp(`\\b${c}\\b`));
  });

  it('a row of the family is 30 px: 6 px above and below an 18 px line', () => {
    expect(FAMILY_CSS).toMatch(/--overlay-row-height: 30px;/);
    expect(FAMILY_CSS).toMatch(/--overlay-row-pad-y: 6px;/);
    // Its words are one size in every menu, and on a phone every row is finger-sized.
    expect(FAMILY_CSS).toMatch(/--overlay-row-font: var\(--font-size-sm\);/);
    expect(FAMILY_CSS).toMatch(/font-size: var\(--overlay-row-font\);/);
    expect(FAMILY_CSS).toMatch(/@media \(max-width: 768px\)[^{]*\{\s*:root \{ --overlay-row-height: 44px; \}/);
  });

  // 2026-11-26, the UI audit at 390 wide: the phone's stylesheet gave the ⋮ menus' rows 44 px and
  // their chips 14 px words, so those menus' rows were 44 px and every other menu's 30 px. A phone's
  // row height comes from the family's one variable, so no phone stylesheet sets a menu row's
  // height or the size of its words.
  it('no phone stylesheet sizes a menu row of its own', () => {
    const rows = familyRows();
    // The Pin row's chips and its Others key, and the rows of its Others flyout.
    for (const c of ['task-kebab-tier-btn', 'task-pin-more', 'task-pin-opt']) rows.add(c);
    const off: string[] = [];
    for (const f of walk(WEB_SRC, ['.css'])) {
      const phoneSheet = /\/phone[^/]*\.css$/.test(f);
      for (const d of scanCss(f, fs.readFileSync(f, 'utf8'))) {
        if (!/^(?:min-height|height|font-size)$/.test(d.prop)) continue;
        // A phone's rule: in a phone stylesheet, or under the phone's own condition anywhere.
        if (!phoneSheet && !d.atRules.some((a) => /max-width: ?768px/.test(a))) continue;
        for (const sel of d.selectors) {
          const last = sel.trim().split(/\s+/).pop() ?? '';
          // The Pin row's chips stay finger-sized keys; only the size of their words is the menu's.
          const sized = new Set(rows);
          if (d.prop !== 'font-size') { sized.delete('task-kebab-tier-btn'); sized.delete('task-pin-more'); }
          const menuRow = [...last.matchAll(/\.([\w-]+)/g)].some((c) => sized.has(c[1])) || (/\[role=['"]?menuitem/.test(last) && /menu/.test(sel));
          if (menuRow) off.push(`${rel(f)}:${d.line} ${sel} { ${d.prop}: ${d.value} }`);
        }
      }
    }
    expect(off, 'a menu row is sized by --overlay-row-height and --overlay-row-font (overlay-family.css)').toEqual([]);
  });
});

/** Rows of a menu the height rule does not name: two lines by design, or a row of the task menus' own. */
const MORE_MENU_ROWS = ['adopt-worker-row', 'session-control-option', 'task-kebab-project-current', 'task-kebab-info'];
const POINTER_STATE = /:hover|:focus-visible|\[aria-selected=|\[data-active=|\.focused(?![\w-])|\.is-active(?![\w-])/;
/** The menus' one grey, or no fill at all (a row that is off). */
const POINTER_FILLS = new Set(['var(--bg-hover)', 'none', 'transparent']);
/** Fills under the pointer that are not the grey, each with why. `file | selector`. */
const OWN_POINTER_FILL: Record<string, string> = {};

/** The red tint of a row that deletes (the error's 10 % fill, standard.md "State"). */
const DANGER_TINT = 'var(--error-subtle)';
/** The selectors of the family's one rule for a row that deletes (overlay-family.css). */
function dangerRowSelectors(): string[] {
  const decls = scanCss('styles/overlay-family.css', FAMILY_CSS).filter((d) => /^background(-color)?$/.test(d.prop) && d.value === DANGER_TINT);
  return [...new Set(decls.flatMap((d) => d.selectors))];
}
/** `file | selector` of the family's danger rule: a fill of its own that every menu shares. */
const familyDanger = () => new Set(dangerRowSelectors().map((s) => `styles/overlay-family.css | ${s}`));

/** The last compound of a selector: the element the rule paints. */
function lastCompound(selector: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && ' >+~'.includes(ch)) cut = i + 1;
  }
  return selector.slice(cut);
}

/** `file | selector` of every rule that fills a menu row under the pointer or the keyboard with a fill of its own. */
export function ownPointerFills(sheets: [string, string][], rows: Set<string>): string[] {
  const out: string[] = [];
  const withoutNot = (s: string) => s.replace(/:not\([^()]*\)/g, '');
  for (const [file, text] of sheets) {
    for (const d of scanCss(file, text)) {
      if (d.prop !== 'background' && d.prop !== 'background-color') continue;
      if (POINTER_FILLS.has(d.value)) continue;
      for (const sel of d.selectors) {
        const last = withoutNot(lastCompound(sel));
        if (!POINTER_STATE.test(last)) continue;
        const classes = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        if (classes.some((c) => rows.has(c))) out.push(`${file} | ${sel}`);
      }
    }
  }
  return out;
}

describe('one fill under the pointer for every menu row', () => {
  const rows = new Set(['menu-row', 'pick-option']);
  it('finds the accent tint, a second grey and a keyboard highlight of its own, and passes the grey', () => {
    expect(ownPointerFills([['a.css', '.menu-row:hover { background: var(--accent-subtle); }']], rows)).toEqual(['a.css | .menu-row:hover']);
    expect(ownPointerFills([['a.css', '.box .menu-row:hover:not(:disabled), .box .other:hover { background-color: var(--bg-secondary); }']], rows)).toEqual(['a.css | .box .menu-row:hover:not(:disabled)']);
    expect(ownPointerFills([['a.css', ".menu-row[data-active='true'], .menu-row.focused, .pick-option:focus-visible { background: var(--accent-subtle-hover); }"]], rows)).toEqual(["a.css | .menu-row[data-active='true']", 'a.css | .menu-row.focused', 'a.css | .pick-option:focus-visible']);
    // A browse list writes the row the arrows are on as aria-selected: the same grey.
    expect(ownPointerFills([['a.css', '.pick-option[aria-selected="true"] { background: var(--bg-secondary); }']], rows)).toEqual(['a.css | .pick-option[aria-selected="true"]']);
    // The grey, a row that is off, a row at rest, a row that is not the one under the pointer, another class.
    expect(ownPointerFills([['a.css', '.menu-row:hover { background: var(--bg-hover); }\n.menu-row:disabled:hover { background: none; }\n.menu-row { background: var(--bg); }\n.menu-row:not(:hover) { background: var(--bg); }\n.card:hover { background: var(--accent-subtle); }']], rows)).toEqual([]);
  });

  it('no stylesheet fills a menu row under the pointer with a fill of its own', () => {
    const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [rel(f), fs.readFileSync(f, 'utf8')] as [string, string]);
    const found = ownPointerFills(sheets, new Set([...familyRows(), ...MORE_MENU_ROWS]));
    const danger = familyDanger();
    expect(found.filter((g) => !(g in OWN_POINTER_FILL) && !danger.has(g)), 'A menu row under the pointer (or the keyboard) is `background: var(--bg-hover)` in every menu; blue is the current value. Write the grey, or list the rule in OWN_POINTER_FILL with why').toEqual([]);
    expect(Object.keys(OWN_POINTER_FILL).filter((k) => !found.includes(k)), 'a listed fill no longer exists: remove its line').toEqual([]);
  });
});

describe('one key-hint footer', () => {
  /** Each element whose class names a foot or hint line, with its JSX up to its closing tag. */
  function footers(src: string): Array<{ at: number; classes: string; body: string }> {
    const out: Array<{ at: number; classes: string; body: string }> = [];
    for (const m of src.matchAll(/<(div|span)\b[^>]*className=(?:"([^"]*)"|\{`([^`]*)`\})[^>]*>/g)) {
      const classes = m[2] ?? m[3];
      if (!classes.split(/\s+/).some((c) => /(?:^|-)(foot|footer|hint|hints|hintbar)$/.test(c))) continue;
      const tag = m[1];
      let depth = 1;
      let i = m.index! + m[0].length;
      const re = new RegExp(`<${tag}\\b|</${tag}>`, 'g');
      re.lastIndex = i;
      let n: RegExpExecArray | null;
      while (depth && (n = re.exec(src))) { depth += n[0].startsWith('</') ? -1 : 1; i = n.index; }
      out.push({ at: m.index!, classes, body: src.slice(m.index! + m[0].length, i) });
    }
    return out;
  }

  /** A line that names a key but is not a footer of key hints: one key beside a form's own buttons
   *  ("⌘↵ to send"), or a hint inside a row or a toolbar. */
  const NOT_A_FOOTER: Record<string, string> = {
    'wn-key-hint': 'one hint inside a KeyHints footer',
    'wn-typed-hint': 'one hint for words to type inside a KeyHints footer',
    'chat-recall-hint': "the composer's line over a recalled message, inside the composer",
    'tree-path-hint': "a key hint inside the thread path bar's toolbar",
    'qb-mode-row-hint': "a quick bar mode row's own line, inside the row",
    'ceo-composer-foot': "the CEO composer's Cancel and Send, with one send hint",
    'ceo-composer-hint': "the CEO composer's one send hint",
    'passage-comment-card-edit-foot': "a comment's Cancel and Save, with one save hint",
    'passage-comment-card-edit-hint': "a comment's one save hint",
    'quote-pin-comment-foot': "a quote comment's Cancel and Save, with one save hint",
    'quote-pin-comment-hint': "a quote comment's one save hint",
    'qtc-confirm-key-hint': "the quick task confirm's one line beside its buttons",
  };
  const KEYS = /<kbd|<Key |↑↓|⏎|↵|⌘|\besc\b|\bEsc\b/;

  it('the exceptions to the footer are still in the source', () => {
    const all = tsx.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    for (const c of Object.keys(NOT_A_FOOTER)) expect(all, c).toMatch(new RegExp(`\\b${c}\\b`));
  });

  it('every footer that shows keys is wn-menu-foot (KeyHints), and its keys are wn-key', () => {
    const off: string[] = [];
    for (const f of tsx) {
      const src = fs.readFileSync(f, 'utf8');
      if (!src.includes('<kbd') && !src.includes('<Key ')) continue;
      for (const foot of footers(src)) {
        if (!KEYS.test(foot.body) || foot.classes.split(/\s+/).some((c) => c in NOT_A_FOOTER)) continue;
        const where = `${rel(f)}:${src.slice(0, foot.at).split('\n').length}`;
        if (!/\bwn-menu-foot\b/.test(foot.classes)) off.push(`${where} .${foot.classes.split(/\s+/)[0]} is not wn-menu-foot`);
        for (const k of foot.body.matchAll(/<kbd\b[^>]*>/g)) if (!/\bwn-key\b/.test(k[0])) off.push(`${where} a key without wn-key`);
      }
    }
    expect(off).toEqual([]);
  });

  it('the family draws the footer and the key; no footer or key draws its own', () => {
    expect(FAMILY_CSS).toMatch(/html \.wn-menu-foot \{/);
    expect(FAMILY_CSS).toMatch(/html \.wn-key \{/);
    const css = walk(WEB_SRC, ['.css']).filter((f) => !f.endsWith('overlay-family.css'));
    const off: string[] = [];
    for (const f of css) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/([^{}]*(?:\.wn-key|\.qb-key|wm-foot|keys-hint|cmdk-footer|\.qb-foot)(?![\w-])[^{}]*)\{([^}]*)\}/g)) {
        if (/\b(border|background|font-size|font|padding|color)\s*:/.test(m[2].replace(/--[\w-]+\s*:/g, ''))) off.push(`${rel(f)}: ${m[1].trim()}`);
      }
    }
    expect(off).toEqual([]);
  });
});

describe('a menu trigger is on while its menu is open', () => {
  it('every button a surface is placed against says it opens one (aria-haspopup)', () => {
    const off: string[] = [];
    for (const f of tsx) {
      const src = fs.readFileSync(f, 'utf8');
      const anchors = new Set([
        ...[...src.matchAll(/(?:triggerRef|anchorRef|anchor)=\{(\w+)\}/g)].map((m) => m[1]),
        ...[...src.matchAll(/useMenuPlacement\(\s*(\w+)/g)].map((m) => m[1]),
        ...[...src.matchAll(/anchorRef:\s*(\w+)/g)].map((m) => m[1]),
      ]);
      if (!anchors.size) continue;
      for (const m of src.matchAll(/<button\b[^>]*?>/gs)) {
        const ref = m[0].match(/\bref=\{(\w+)\}/);
        if (ref && anchors.has(ref[1]) && !m[0].includes('aria-haspopup')) off.push(`${rel(f)}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(off).toEqual([]);
  });
});

/** What the family's keyboard row declares (overlay-family.css). */
const KEYBOARD_ROW: Record<string, string> = { background: 'var(--bg-hover)', outline: '2px solid var(--accent)', 'outline-offset': '-2px' };
/** Rows the focus rule names beside the row list: two lines by design, so the height rule leaves them out. */
const FOCUS_ROWS_MORE = ['adopt-worker-row', 'session-control-option'];
/** The row it leaves out: the shared context menu's highlight is a class its keys and pointer both move
 *  (`.focused`, the same grey and ring), and the row the browser focused there is not the one Enter runs. */
const FOCUS_ROWS_LESS = ['wn-context-menu-item'];
/** `file | selector` of a focused row drawn another way, each with why. */
const OWN_KEYBOARD_ROW: Record<string, string> = {
  'styles/thread-stack-chrome.css | .thread-menu-item:focus-visible': "the same grey and ring, the ring drawn as an inset shadow by the thread menu's own sheet",
};

/** `file | selector` of every rule that draws a menu row holding the focus another way than the family's. */
export function ownKeyboardRows(sheets: [string, string][], rows: Set<string>): string[] {
  const out = new Set<string>();
  for (const [file, text] of sheets) {
    for (const d of scanCss(file, text)) {
      const prop = d.prop === 'background-color' ? 'background' : d.prop;
      if (!(prop in KEYBOARD_ROW) && prop !== 'box-shadow') continue;
      if (d.value.replace(/\s+/g, ' ').trim() === KEYBOARD_ROW[prop]) continue;
      for (const sel of d.selectors) {
        const last = lastCompound(sel);
        if (!/:focus(?:-visible)?(?![\w-])/.test(last)) continue;
        if ([...last.matchAll(/\.([\w-]+)/g)].some((m) => rows.has(m[1]))) out.add(`${file} | ${sel}`);
      }
    }
  }
  return [...out];
}

describe('one keyboard row for every menu', () => {
  const focusRows = () => new Set([...familyRows()].filter((r) => !FOCUS_ROWS_LESS.includes(r)).concat(FOCUS_ROWS_MORE));

  it('the focus rule names the row list class for class and draws the grey with the ring inside', () => {
    const m = FAMILY_CSS.match(/html :is\(([^)]*)\):focus-visible\s*\{([^}]*)\}/);
    expect(m, 'overlay-family.css has no rule for a row that holds the focus').not.toBeNull();
    expect([...m![1].matchAll(/\.([\w-]+)/g)].map((x) => x[1]).sort()).toEqual([...focusRows()].sort());
    for (const [prop, value] of Object.entries(KEYBOARD_ROW)) expect(m![2]).toContain(`${prop}: ${value};`);
  });

  it('finds a ring of its own, a ring outside the row and a fill with no ring, and passes the family\'s', () => {
    const rows = new Set(['menu-row']);
    expect(ownKeyboardRows([['a.css', '.menu-row:focus-visible { outline: 2px solid var(--fg); outline-offset: -2px; }']], rows)).toEqual(['a.css | .menu-row:focus-visible']);
    expect(ownKeyboardRows([['a.css', '.key:focus-visible, .menu-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }']], rows)).toEqual(['a.css | .menu-row:focus-visible']);
    expect(ownKeyboardRows([['a.css', '.menu-row:hover, .menu-row:focus-visible { background: var(--bg-hover); outline: none; }']], rows)).toEqual(['a.css | .menu-row:focus-visible']);
    expect(ownKeyboardRows([['a.css', '.box[data-keyed] :is(.menu-row, .other):focus { background: var(--accent-subtle); }']], rows)).toEqual(['a.css | .box[data-keyed] :is(.menu-row, .other):focus']);
    // The family's own values, a row with the focus inside it, a row under the pointer, another class.
    expect(ownKeyboardRows([['a.css', '.box[data-keyed] .menu-row:focus { background: var(--bg-hover); outline: 2px solid var(--accent); outline-offset: -2px; }\n.menu-row:focus-within { background: var(--bg); }\n.menu-row:hover { background: var(--bg-secondary); }\n.key:focus-visible { outline: 2px solid var(--fg); }']], rows)).toEqual([]);
  });

  it('no stylesheet draws a focused menu row another way', () => {
    const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [rel(f), fs.readFileSync(f, 'utf8')] as [string, string]);
    const found = ownKeyboardRows(sheets, focusRows());
    const danger = familyDanger();
    expect(found.filter((g) => !(g in OWN_KEYBOARD_ROW) && !danger.has(g)), 'A menu row that holds the focus is drawn by the family (overlay-family.css): the grey with the 2 px accent ring inside. Remove the rule, write the same values, or list it in OWN_KEYBOARD_ROW with why.').toEqual([]);
    expect(Object.keys(OWN_KEYBOARD_ROW).filter((k) => !found.includes(k)), 'a listed rule no longer exists: remove its line').toEqual([]);
  });
});

/** A class that marks a row as one that deletes: `danger`, `is-danger`, or a name that ends in it. */
const DANGER_CLASS = /(?:^|-)danger$/;
const GENERIC_DANGER = new Set(['danger', 'is-danger']);
/** The class names a className attribute can write: its plain string, or, of an expression, the fixed
 *  words of its templates and the strings it quotes (never a name of the code: `item.danger ? ... : ...`). */
function writtenClasses(plain: string | undefined, expr: string | undefined): string[] {
  if (plain !== undefined) return [...new Set(plain.split(/\s+/).filter(Boolean))];
  const text = expr ?? '';
  const templates = [...text.matchAll(/`((?:[^`$]|\$(?!\{)|\$\{(?:[^{}]|\{[^{}]*\})*\})*)`/g)].map((m) => m[1].replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, ' '));
  const quoted = sourceLiterals(text).filter((l) => l.quote === "'" || l.quote === '"').map((l) => l.value);
  return [...new Set([...templates, ...quoted].join(' ').split(/[^\w-]+/).filter(Boolean))];
}
/** What the family's danger rule must name for each danger row the components write: `.row.danger` for a
 *  plain `danger` beside a row class, the class itself when it carries the row's name. */
export function dangerRowsWritten(sources: [string, string][], rows: Set<string>): Array<{ at: string; needs: string }> {
  const out: Array<{ at: string; needs: string }> = [];
  const rowList = [...rows];
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/className=(?:"([^"]*)"|\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\})/g)) {
      const classes = writtenClasses(m[1], m[2]);
      const marks = classes.filter((c) => DANGER_CLASS.test(c));
      if (!marks.length) continue;
      const row = classes.find((c) => rows.has(c));
      const at = `${file}:${src.slice(0, m.index).split('\n').length}`;
      for (const mark of marks) {
        if (GENERIC_DANGER.has(mark)) { if (row) out.push({ at, needs: `.${row}.${mark}` }); }
        else if (row || rowList.some((r) => mark.startsWith(`${r}-`))) out.push({ at, needs: `.${mark}` });
      }
    }
  }
  return out;
}
/** `file | selector` of every rule outside the family's that fills a danger row under the pointer or the keyboard. */
export function ownDangerFills(sheets: [string, string][], rows: Set<string>, named: Set<string>): string[] {
  const out: string[] = [];
  const withoutNot = (s: string) => s.replace(/:not\([^()]*\)/g, '');
  for (const [file, text] of sheets) {
    for (const d of scanCss(file, text)) {
      if (!/^background(-color)?$/.test(d.prop)) continue;
      for (const sel of d.selectors) {
        const last = withoutNot(lastCompound(sel));
        if (!POINTER_STATE.test(last)) continue;
        const classes = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        const marks = classes.filter((c) => DANGER_CLASS.test(c));
        if (!marks.length) continue;
        const menuRow = classes.some((c) => rows.has(c)) || marks.some((c) => named.has(c) && !GENERIC_DANGER.has(c));
        if (menuRow) out.push(`${file} | ${sel}`);
      }
    }
  }
  return out;
}

describe('one answer for a row that deletes', () => {
  const selectors = dangerRowSelectors();
  const ruleText = selectors.join(', ');
  /** Every class the family's danger rule names. */
  const named = new Set([...ruleText.matchAll(/\.([\w-]+)/g)].map((m) => m[1]));

  it('the family draws it once: the red tint under the pointer and under the keyboard', () => {
    expect(selectors.length, 'overlay-family.css has no rule that fills a danger row with --error-subtle').toBeGreaterThan(0);
    expect(ruleText).toMatch(/:hover/);
    expect(ruleText).toMatch(/:focus-visible/);
    // A row that is off never lights up.
    expect(ruleText).toMatch(/:not\(:disabled, \[aria-disabled='true'\]\)/);
  });

  it('reads a plain danger beside a row class, a class that carries the row\'s name, and leaves a key alone', () => {
    const rows = new Set(['menu-row']);
    expect(dangerRowsWritten([['a.tsx', '<button className="menu-row danger">']], rows)).toEqual([{ at: 'a.tsx:1', needs: '.menu-row.danger' }]);
    expect(dangerRowsWritten([['a.tsx', "<button className={`menu-row${danger ? ' is-danger' : ''}`}>"]], rows)).toEqual([{ at: 'a.tsx:1', needs: '.menu-row.is-danger' }]);
    expect(dangerRowsWritten([['a.tsx', "<Item className=\"menu-row-danger\" />\n<button className={x ? 'menu-row box-danger' : 'menu-row'}>"]], rows)).toEqual([{ at: 'a.tsx:1', needs: '.menu-row-danger' }, { at: 'a.tsx:2', needs: '.box-danger' }]);
    // A name of the code is no class: `item.danger` beside a row writes only what it quotes.
    expect(dangerRowsWritten([['a.tsx', "<button className={item.danger ? 'menu-row menu-row--danger' : 'menu-row'}>"]], rows)).toEqual([{ at: 'a.tsx:1', needs: '.menu-row--danger' }]);
    expect(dangerRowsWritten([['a.tsx', '<button className="btn btn-danger">\n<button className="danger">']], rows)).toEqual([]);
  });

  it('every danger row a component writes is named in the family\'s rule', () => {
    const sources = tsx.map((f) => [rel(f), fs.readFileSync(f, 'utf8')] as [string, string]);
    const written = dangerRowsWritten(sources, familyRows());
    expect(written.length).toBeGreaterThan(5);
    expect(written.filter((w) => !ruleText.includes(w.needs)).map((w) => `${w.at} ${w.needs}`), 'A row that deletes answers in the red tint in every menu: name it in the danger rule of overlay-family.css').toEqual([]);
    // The plain row of the menus built by hand (the notes tree, the file tree, the calendar).
    expect(ruleText).toContain('.wn-menu-row.danger');
  });

  it('finds a tint of its own on a danger row, and passes a key and a row at rest', () => {
    const rows = new Set(['menu-row']);
    const names = new Set(['box-danger']);
    expect(ownDangerFills([['a.css', '.menu-row.danger:hover { background: color-mix(in srgb, var(--error) 12%, transparent); }']], rows, names)).toEqual(['a.css | .menu-row.danger:hover']);
    expect(ownDangerFills([['a.css', '.box-danger:hover:not(:disabled), .box-danger.focused { background: rgba(255, 59, 48, 0.08); }']], rows, names)).toEqual(['a.css | .box-danger:hover:not(:disabled)', 'a.css | .box-danger.focused']);
    expect(ownDangerFills([['a.css', '.btn-danger:hover { background: var(--error-subtle); }\n.menu-row.danger { background: none; }\n.menu-row:hover { background: var(--bg-hover); }']], rows, names)).toEqual([]);
  });

  it('no other stylesheet fills a danger row under the pointer or the keyboard', () => {
    const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [rel(f), fs.readFileSync(f, 'utf8')] as [string, string]);
    const family = familyDanger();
    expect(ownDangerFills(sheets, familyRows(), named).filter((g) => !family.has(g)), 'A row that deletes is filled under the pointer by the family alone (overlay-family.css, --error-subtle): remove the rule').toEqual([]);
  });
});

/** `file | selector` of every rule that draws the bare `button` element of a menu's box (its last compound names the tag alone). */
export function bareButtonRows(sheets: [string, string][]): string[] {
  const out: string[] = [];
  for (const [file, text] of sheets) {
    const seen = new Set<string>();
    for (const d of scanCss(file, text)) {
      for (const sel of d.selectors) {
        if (!/menu/.test(sel) || seen.has(sel)) continue;
        const last = lastCompound(sel).replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '').replace(/\[[^\]]*\]/g, '').replace(/::?[A-Za-z-]+(\((?:[^()]|\([^()]*\))*\))?/g, '');
        if (last === 'button') { seen.add(sel); out.push(`${file} | ${sel}`); }
      }
    }
  }
  return out;
}

describe('a menu built by hand writes the family\'s plain row', () => {
  it('the plain row is a row of the family: its height, corner and keyboard ring come from the lists', () => {
    expect(familyRows().has('wn-menu-row')).toBe(true);
    expect(FAMILY_CSS).toMatch(/\n\.wn-menu-row \{/);
  });

  it('finds a rule on the bare button of a menu, in a state too, and passes a classed row and another box', () => {
    expect(bareButtonRows([['a.css', '.x-menu button { padding: 6px; }\n.x-menu > button:hover:not(:disabled) { background: var(--bg-hover); }']])).toEqual(['a.css | .x-menu button', 'a.css | .x-menu > button:hover:not(:disabled)']);
    expect(bareButtonRows([['a.css', 'html .wn-menu:is(.a-menu, .b-menu) > button[role="menuitem"] { height: 30px; }']])).toEqual(['a.css | html .wn-menu:is(.a-menu, .b-menu) > button[role="menuitem"]']);
    expect(bareButtonRows([['a.css', '.x-menu .wn-menu-row { gap: 12px; }\n.x-menu button.danger { color: red; }\n.x-header button { border: 0; }\nhtml .wn-menu > :is(button, a) { border-radius: 8px; }']])).toEqual([]);
  });

  it('no stylesheet draws a menu\'s rows by the bare button element', () => {
    const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [rel(f), fs.readFileSync(f, 'utf8')] as [string, string]);
    expect(bareButtonRows(sheets), 'A menu\'s row is drawn by its class (`wn-menu-row` for a plain row of a menu built by hand), never by a rule on every `button` in the box').toEqual([]);
  });
});

describe('one corner for every menu row', () => {
  it('the corner rule names the row list class for class, so a row nested in a group is round too', () => {
    const m = FAMILY_CSS.match(/html \.wn-menu :is\(([^)]*)\),\s*html \.wn-menu \[role\^='menuitem'\][^{]*\{\s*border-radius:\s*var\(--overlay-row-radius\)/);
    expect(m, 'overlay-family.css has no corner rule that names the row list').not.toBeNull();
    const corner = [...m![1].matchAll(/\.([\w-]+)/g)].map((x) => x[1]).sort();
    expect(corner).toEqual([...familyRows()].sort());
  });
});
