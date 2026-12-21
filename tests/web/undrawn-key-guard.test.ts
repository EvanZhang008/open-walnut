/**
 * Every key is drawn by a rule. A `<button>` outside the button family is drawn by a class of its
 * own or by a rule for the buttons of the part it stands in (`.some-menu button`). One whose class
 * no style sheet draws, or with no class at all where no such rule reaches, shows as bare words:
 * no box, no hover, no focus ring, no off look.
 *
 * 2026-12-21, a survey of the dialogs' insets on fixture data: the Unsubscribe dialog's foot
 * showed "Cancel" and "Unsubscribe from 1" as two plain words. Its four keys wore
 * `mail-group-btn`, a class no style sheet names. Two "Retry" keys inside an error sentence had no
 * class at all (the file picker's nearby search, the Notes tree). The family guards could not see
 * any of them: they read the rules that draw a key, and these had none.
 *
 * Read from the TSX and the CSS:
 *  - a `<button>` with no `btn` among its classes (ui-standard-scan `isBareButton`) whose own class
 *    words can be read: a string, or a template whose `${ }` parts each pick between two strings
 *    or pass the caller's `className` on. A name, a call or a spread may bring any class: such a
 *    key is not read;
 *  - a rule draws it when the classes of the rule's last compound are all among the key's words
 *    (`.a-key`, `.a-list .a-key.is-on:hover`), and are not state words alone: `.a-list .selected`
 *    draws whatever is selected in that list, not this key;
 *  - a key with no class, or with state words alone (a menu's `danger` row), is drawn when a rule
 *    for a bare `button` that sets its look (a colour, a border, a padding, a font), outside any
 *    at-rule, names a class written in the same file: the part it stands in. The file is as near as this reads: a class-less key written outside that
 *    part, in a file that also writes it, passes.
 * A key that draws itself by an inline `style` is listed with why.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk } from './css-scan';
import { WEB_SRC, PLUGIN_SRCS, bareButtonScope, isBareButton, pluginStyles } from './ui-standard-scan';
import { openingTags, topLevelProps, valueEnd } from './jsx-scan';
import { classesOf, subjectOf } from './class-words-scan';
import { stripComments } from './source-text-scan';

/**
 * Files whose keys draw themselves by an inline `style`, each with why. Only these: an inline
 * style elsewhere is not a way to draw a key.
 */
const DRAWN_INLINE: Record<string, string> = {
  'components/common/AppErrorBoundary.tsx': 'the crash screen: it must show its keys when the style sheets did not load or the app\'s own rules are what broke',
};

/** What sets a key's look, as against where it stands or how it answers a touch. */
const LOOK = /^(?:background(?:-color)?|border(?:-[\w-]+)?|padding(?:-[\w-]+)?|color|font(?:-[\w-]+)?)$/;

/** A word for a state, which a rule may name on anything (`.a-list .selected`): alone it draws no key. */
const STATE = /^(?:is-[\w-]+|has-[\w-]+|active|selected|current|open|closed|on|off|disabled|primary|secondary|danger|small|large)$/;

/** A tag's own spread (`{...rest}`), which may bring a class: not one inside a prop's value. */
function hasSpread(tag: string): boolean {
  for (let i = 1; i < tag.length;) {
    const c = tag[i]!;
    if (c === '{') {
      if (!/=\s*$/.test(tag.slice(0, i)) && /^\{\s*\.\.\./.test(tag.slice(i))) return true;
      i = valueEnd(tag, i, true);
    } else if (c === '"' || c === "'") i = valueEnd(tag, i, true);
    else i++;
  }
  return false;
}

/** A template's own words and its `${ }` parts (a part may hold a template of its own). */
function templateParts(body: string): { own: string; parts: string[] } {
  let own = '';
  const parts: string[] = [];
  for (let i = 0; i < body.length;) {
    if (body[i] === '$' && body[i + 1] === '{') {
      const end = valueEnd(body, i + 1, true);
      parts.push(body.slice(i + 2, end - 1));
      own += ' ';
      i = end;
    } else own += body[i++];
  }
  return { own, parts };
}

/** `on ? ' is-on' : ''`: a pick between two quoted strings. */
const PICK = /^[^?]+\?\s*(['"])([^'"]*)\1\s*:\s*(['"])([^'"]*)\3\s*$/;
/** `className ? \` ${className}\` : ''`, `className ?? ''`: the caller's classes, passed on. */
const PASSED_ON = /^\s*className\b(?:(?!\b(?!className\b)[A-Za-z_$][\w$]*)[^])*$/;

/**
 * The key's own class words, and whether they could all be read (the file comment says which
 * shapes are).
 */
function classWordsOf(tag: string): { words: string[]; read: boolean } {
  const raw = topLevelProps(tag).get('className');
  if (raw === undefined) return { words: [], read: !hasSpread(tag) };
  const value = raw.startsWith('{') ? raw.slice(1, -1).trim() : raw;
  const words = (s: string) => s.split(/\s+/).filter((w) => /^[A-Za-z][\w-]*$/.test(w));
  if (/^(?:"[^"]*"|'[^']*')$/.test(value)) return { words: words(value.slice(1, -1)), read: !hasSpread(tag) };
  if (!/^`[^]*`$/.test(value)) return { words: [], read: false };
  const { own, parts } = templateParts(value.slice(1, -1));
  const out = words(own);
  let read = !hasSpread(tag);
  for (const part of parts) {
    const pick = PICK.exec(part);
    if (pick) out.push(...words(`${pick[2]} ${pick[4]}`));
    else if (!PASSED_ON.test(part)) read = false;
  }
  return { words: out, read };
}

interface Undrawn { file: string; line: number; classes: string }
interface Drawn { by: Map<string, string[][]>; scopes: Set<string> }

/** Whether a rule draws a key of these words: the classes of some rule's last compound are all among them. */
const drawn = (words: readonly string[], by: Drawn['by']): boolean =>
  words.some((w) => (by.get(w) ?? []).some((set) => set.every((c) => words.includes(c))));

/** The keys of one file that no rule draws. */
function undrawnIn(file: string, src: string, rules: Drawn): Undrawn[] {
  const code = stripComments(src);
  const inScope = [...rules.scopes].some((c) => new RegExp(`(^|[\\s"'\`{])${c}(?![\\w-])`).test(code));
  const out: Undrawn[] = [];
  let at = 0;
  for (const tag of openingTags(code, 'button', true)) {
    at = Math.max(at, code.indexOf(tag, at));
    const line = code.slice(0, at).split('\n').length;
    at += tag.length;
    if (!isBareButton(tag)) continue;
    const { words, read } = classWordsOf(tag);
    if (!read || drawn(words, rules.by)) continue;
    if (inScope && words.every((w) => STATE.test(w))) continue;
    if (topLevelProps(tag).has('style') && file in DRAWN_INLINE) continue;
    out.push({ file, line, classes: words.join(' ') || '(no class)' });
  }
  return out;
}

/** The class sets a selector's last compound asks for: one, or one for each choice of its `:is()`. */
function subjectSets(selector: string): string[][] {
  const subject = subjectOf(selector.trim());
  const choice = /:(?:is|where)\(([^()]*)\)/.exec(subject);
  const bare = subject.replace(/:[\w-]+\((?:[^()]|\([^()]*\))*\)/g, '');
  const own = classesOf(bare);
  const sets = choice ? choice[1]!.split(',').map((alt) => [...own, ...classesOf(alt)]) : [own];
  return sets.filter((set) => set.some((c) => !STATE.test(c)));
}

/** What the style sheets draw: the class sets of every rule's last compound, and the parts whose bare buttons a rule draws. */
function drawnBy(sheets: readonly [string, string][]): Drawn {
  const by = new Map<string, string[][]>();
  const scopes = new Set<string>();
  const seen = new Set<string>();
  for (const [file, text] of sheets) {
    for (const d of scanCss(file, text)) {
      for (const raw of d.selectors) {
        if (LOOK.test(d.prop) && d.atRules.length === 0) for (const c of bareButtonScope(raw.trim()) ?? []) scopes.add(c);
        if (seen.has(raw)) continue;
        seen.add(raw);
        for (const set of subjectSets(raw)) for (const c of set) by.set(c, [...(by.get(c) ?? []), set]);
      }
    }
  }
  return { by, scopes };
}

describe('every key is drawn by a rule', () => {
  const rel = (f: string) => path.relative(WEB_SRC, f).split(path.sep).join('/');
  // The app's style sheets, and the shipped plugins' (a plugin keeps its sheet in a styles.ts).
  const sheets: [string, string][] = [
    ...walk(WEB_SRC, ['.css']).sort().map((f): [string, string] => [rel(f), fs.readFileSync(f, 'utf8')]),
    ...pluginStyles().map(([f, text]): [string, string] => [rel(f), text]),
  ];
  const sources = [WEB_SRC, ...PLUGIN_SRCS].flatMap((r) => walk(r, ['.tsx'])).filter((f) => !/\.test\.tsx$/.test(f)).sort().map((f): [string, string] => [rel(f), fs.readFileSync(f, 'utf8')]);
  const rules = drawnBy(sheets);

  it('reads the keys and the style sheets of the app', () => {
    expect(sheets.length).toBeGreaterThan(40);
    expect(sources.length).toBeGreaterThan(400);
    expect(rules.by.size).toBeGreaterThan(3000);
    expect([...rules.scopes]).toEqual(expect.arrayContaining(['home-board-actions', 'plugin-chat-view-header']));
    // A rule that only says how a button answers a touch draws nothing.
    expect(rules.scopes.has('app-shell-navigation')).toBe(false);
  });

  it('no key outside the family goes without a rule that draws it', () => {
    const off = sources.flatMap(([file, src]) => undrawnIn(file, src, rules)).map((u) => `${u.file}:${u.line} ${u.classes}`);
    expect(off, 'a <button> no style sheet draws shows as bare words. Make it a family key (btn, with btn-ghost, btn-primary, btn-link, btn-icon: standard.md, the button family); inside a sentence it is `btn btn-link btn-link-inline`').toEqual([]);
  });

  it('each listed file still draws a key by an inline style', () => {
    const inline = (src: string) => openingTags(stripComments(src), 'button', true).some((tag) => topLevelProps(tag).has('style'));
    const still = new Set(Object.keys(DRAWN_INLINE).filter((f) => sources.some(([file, src]) => file === f && inline(src))));
    expect(Object.keys(DRAWN_INLINE).filter((f) => !still.has(f)), 'gone, or drawn by a class now: take it out of DRAWN_INLINE').toEqual([]);
  });

  it('finds a key no rule draws, and passes the ones a rule does', () => {
    const sheet = [
      '.known-key { color: red; }',
      '.x-chip.is-on { color: blue; }',
      '.a-list .selected { color: blue; }',
      '.a-menu > button:hover { color: blue; }',
      '.b-row .btn { gap: 2px; }',
      '.c-shell button { -webkit-tap-highlight-color: transparent; }',
      '@media (max-width: 768px) { .d-sheet button { padding: 4px; } }',
      ':is(.e-key, .f-key):not(.is-off) { color: red; }',
    ].join('\n');
    const r = drawnBy([['a.css', sheet]]);
    expect([...r.scopes]).toEqual(['a-menu']);
    const tsx = [
      '<button className="gone-class primary" onClick={() => go(a > b)}>Bare</button>',
      '<button type="button">No class</button>',
      '<button className="known-key">Drawn</button>',
      '<button className={`known-key${on ? \' is-on\' : \'\'}`}>Drawn</button>',
      '<button className={`gone-class${on ? \' is-on\' : \'\'}`}>A state word another rule names draws nothing</button>',
      '<button className={`${TOOL} gone-class`}>A name may bring a class</button>',
      '<button className={cx(\'gone-class\', on)}>A call may bring a class</button>',
      '<button {...rest}>A spread may bring a class</button>',
      '<button className="btn btn-ghost">Family</button>',
      '<button role="tab" className="gone-class">A choice control</button>',
      '{/* <button className="gone-class">in a comment</button> */}',
      '<button style={{ color: \'red\' }}>Inline</button>',
      '<button className="gone-class selected">A state word a rule names on anything draws no key</button>',
      '<button className={`gone-class${className ? ` ${className}` : \'\'}`} aria-label={open ? \'}\' : \'\'}>The caller\'s classes are extras</button>',
      '<button className={`known-key${className ? ` ${className}` : \'\'}`}>Drawn</button>',
      '<button className={`${on ? \'is-on\' : base}`}>A name in a pick may bring a class</button>',
      '<button className="x-chip">Only its on look has a rule</button>',
      '<button className="x-chip is-on">Drawn</button>',
      '<button className="f-key" onClick={() => fill({ ...a })}>One choice of an :is()</button>',
    ].join('\n');
    expect(undrawnIn('x.tsx', tsx, r).map((u) => [u.line, u.classes])).toEqual([
      [1, 'gone-class primary'],
      [2, '(no class)'],
      [5, 'gone-class is-on'],
      [12, '(no class)'],
      [13, 'gone-class selected'],
      [14, 'gone-class'],
      [17, 'x-chip'],
    ]);
    // In a part whose bare buttons a rule draws, a key with no class or a state word alone is drawn; an unnamed class is still not.
    const menu = '<div className="a-menu"><button type="button">Row</button><button className="danger">Its red row</button><button className="gone-class">Bare</button></div>';
    expect(undrawnIn('m.tsx', menu, r).map((u) => u.classes)).toEqual(['gone-class']);
    // A part whose rule sets no look, or only at some width, draws nothing.
    expect(undrawnIn('c.tsx', '<div className="c-shell"><button type="button">Bare</button></div>', r)).toHaveLength(1);
    expect(undrawnIn('d.tsx', '<div className="d-sheet"><button type="button">Bare</button></div>', r)).toHaveLength(1);
    // The listed file's inline keys pass.
    expect(undrawnIn('components/common/AppErrorBoundary.tsx', '<button style={btnStyle}>Reload</button>', r)).toEqual([]);
  });
});
