/**
 * No selector makes one inserted element restyle a whole subtree. Five shapes did:
 *
 * 1. `:has()` before a last compound that names no element.
 *    `.a:has(> .b) > .c > :not(.d)` and `.p:has(> .q) .body > :first-child:not(.x)`:
 *    a `:has()` in a compound that is not the last, followed by a last compound with
 *    no tag, class, id or attribute of its own. With one of these in the app's CSS
 *    (alongside the many `:has()` rules whose argument reads a state such as
 *    `[data-menu-open]` or `:focus-visible`), Chrome restyled the WHOLE page for
 *    every element inserted anywhere: a page of "Load earlier turns" on a long
 *    session spent 1 to 4 s in one style recalc (2026-10-30, measured on the built
 *    app: one inserted row cost 850 to 1130 ms with both such rules, 5 ms without
 *    them, 1 ms with no `:has()` at all). Name the element in the last compound,
 *    or move the `:has()` to the subject and pass the change down a custom property.
 *
 * 2. A sibling combinator (`+`, `~`) right after a compound that names no class, id or
 *    attribute: the "lobotomized owl" `.list > * + *`, and a bare tag on the left such as
 *    `.btn > svg + span` or `.markdown-body li + li`. Chrome keys what such a rule makes it
 *    restyle on the element before the combinator; keyed on nothing, or on a tag that hundreds
 *    of elements share, an insertion restyles every element of that kind under the parent.
 *    A message sent into a 620-row chat restyled the chat's 1,750 elements twice, on the bubble
 *    and on the server's answer, 40 to 60 ms each (2026-11-29, send-long-chat-budget.spec.ts;
 *    Chrome's invalidation trace named seven `> * + *` rules, then `svg + span`, `li + li` and
 *    `p + p`, none of them about the chat; with those rewritten a send restyles about 120).
 *    Name a class on the left (`.page-title + .actions`), or say it without a combinator:
 *    `> :where(:not(:first-child))` for the owl (the same zero weight), `li:not(:first-child)`,
 *    `> span:nth-child(2)` for the label after an icon. A rule scoped to a small box is no exception:
 *    such a rule goes into ONE set for the whole document (Blink: a compound left of the combinator
 *    with no id, class or attribute feeds the universal sibling invalidation set, and every insert or
 *    removal under a parent whose children adjacent rules test puts that set on the parent for all its
 *    descendants; read in Chromium main's rule_invalidation_data_visitor.cc, style_engine.cc and
 *    pending_invalidations.cc, not line by line against the tested Chrome). The topic bubbles'
 *    `.topic-msg-bubble .markdown-body p + p` made a review card's click in a 306-row chat restyle
 *    all 389 of the chat's paragraphs (2026-12-22, review-card-click-paragraphs.spec.ts). A paragraph after
 *    a paragraph is `p.md-para + p`, the class from the renderer (AgentText `paragraphClass`);
 *    `p:not(:first-of-type)` is not the same rule, it also spaces a paragraph after a list. The
 *    check reads the selectors inside `:is()`, `:where()`, `:not()` and `:has()` too.
 *
 * 3. A combinator inside an `:is()`, `:where()` or `:not()` inside a `:has()`: `:has(:not(:is(.x) *))`,
 *    `:has(:where(.body > :not(p)))`. WebKit, the Mac app's engine, files such a rule as "scope
 *    breaking" (it can match outside the `:has()` scope), and while the page holds one, every change
 *    anywhere (a text node's new words, a row added) runs a style invalidation walk of the WHOLE
 *    document first (Source/WebCore/style/ChildChangeInvalidation.cpp, invalidateForChangeOutsideHasScope:
 *    "This is a performance footgun. Any mutation will trigger a full document traversal."). Two such
 *    rules (an org card's fold, an ask card's line break) cost every streamed word and every working
 *    clock's tick in the Mac app about 15 ms more, and four in one frame 50 ms more (2026-12-10, the
 *    heavy page in Playwright WebKit; the Mac app's sample showed the walk under each text change).
 *    Chrome has no such set. Put the combinator at the `:has()` argument's own level, each side in its
 *    own `:where()` to keep the weight: `:has(:where(.body) > :where(:not(p)))`.
 *
 * 4. A `:has()` that WebKit answers by walking the whole document. WebKit files a `:has()` rule under
 *    every element its argument names, and when one of those enters or leaves the page it looks for
 *    the elements the rule styles. How far it looks depends on where the `:has()` stands
 *    (Source/WebCore/style/RuleFeature.cpp, the `:has()` case of computeSubSelectorMatchElement;
 *    StyleInvalidator.cpp, invalidateStyleWithMatchElement):
 *      - on the styled element itself: that element's ancestors or siblings, a short way;
 *      - on its parent (`.box:has(...) > .styled`), the argument reaching children or descendants:
 *        the children of the changed element's ancestors;
 *      - on any ancestor, the argument one compound right under it (`.box:has(> .x) .styled`): that
 *        ancestor's subtree;
 *      - anywhere else (`.box:has(.row) .styled`, `.box:has(.row) > .bar > .styled`, a sibling of the
 *        styled element): EVERY element of the document, for each such row, in whatever list it is.
 *    The outline's three rules keyed on a question's rows (the last kind) cost 35 rows put at the end
 *    of a chat 53 to 58 ms and taken out 258 to 336 ms in the DOM writes alone (3 and 6 ms without
 *    them). With a `:not(:has(.row))` in such a rule the walk marks every element that does NOT match,
 *    so the page is styled again: one thread card entering or leaving any list cost a pass over the
 *    page, 550 to 1300 ms (0 to 1 ms without the rule; 2026-12-19, the heavy fixture page in
 *    Playwright WebKit on a busy host). Negated on the styled element (`.box:not(:has(.row))`) it
 *    styles every ancestor of the row again (9 to 14 ms a card; plain there, nothing measurable).
 *    That also took presses from him. A Threads list is a size container: styled again, it is laid out once without
 *    what just came in, and a list read at its end is scrolled up by that height. `.page-search-row > :not(:has(input))`, a rule of
 *    another page, did it as an empty Reply closed on his press: the card went 58 px down between the press and its release, and his
 *    pick counted as none (list-end-keeps-place.spec.ts, words-after-pick.spec.ts, in WebKit). `.top:not(:has(> :not(.x)))` did the
 *    same to the parent of ANY element, its argument naming none. So of the negated ones the app has none: style
 *    everything first and let a plain `:has()` take it back, or ask about a named child (`:not(:has(> .row))`).
 *    When the rows are React's, let React say it with a class (web/src/hooks/useRowPresence.ts);
 *    or an attribute (web/src/components/org/threads-empty-mark.ts); else keep a plain `:has()` on the
 *    styled element and hand the answer down a custom property. The ones the app still has are counted per file
 *    in css-has-walk-ratchet.counts.json: [selectors that walk the document, selectors with a
 *    negated `:has()` reaching descendants on the styled element]. The counts only fall.
 *
 * 5. A `:has()` on a box around the Threads cards, for another element's style: one that looks through
 *    the cards (`.split:has(> .col > .pane .row) > .col`), or any at all on the session panel, its split or
 *    its side column, a question about a child too (`.session-panel:has(> .banner) .body`). From there Chrome
 *    styles again all in the box that any `:has()` rule of the page could reach, for each part of a card
 *    that comes or goes. 17 rules on the panel ("is there a notice under my header") did it, 16 of them for
 *    another element, and two on the split for the EMPTY Threads pane: about 1,720 elements two times at
 *    each press of his, 115 to 293 in all without them (42 long cards, 2026-12-29; the panel's plain rules
 *    alone or its negated ones alone were enough). Ask a sibling (`.banner ~ .split .body`; session-scroll-glass.css), or let
 *    the element that knows mark the box (web/src/components/org/threads-empty-mark.ts).
 *    The check goes by the names of the boxes (AROUND_CARDS, PANEL); a new `:has()` that looks through any
 *    other one is still counted by HAS_LOOKS (css-crowd-tag-subjects.test.ts).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const STYLES_ROOT = path.join(__dirname, '../../web/src');

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...cssFiles(full));
    else if (entry.name.endsWith('.css')) out.push(full);
  }
  return out;
}

/** Split at `sep` characters outside parentheses and brackets. */
function splitTop(text: string, isSep: (c: string) => boolean): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of text) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0 && isSep(c)) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

/**
 * Every style rule's selector list, with its line. One pass over the file: a rule's line is counted
 * on from the rule before it, never from the top of the file again (the largest sheet holds
 * thousands of rules in over 20,000 lines, and counting each one's line from the top took the
 * whole file four seconds on a busy host, 2026-12-20).
 */
function selectorsOf(css: string): Array<{ selector: string; line: number }> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out: Array<{ selector: string; line: number }> = [];
  let start = 0;
  // The line of the character at `counted`: `lineOf` is only ever asked for a place further on.
  let counted = 0;
  let lineAtCounted = 1;
  const lineOf = (at: number): number => {
    for (; counted < at; counted++) if (text[counted] === '\n') lineAtCounted++;
    return lineAtCounted;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') {
      const raw = text.slice(start, i);
      const prelude = raw.trim();
      if (prelude && !prelude.startsWith('@') && !/^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/.test(prelude)) {
        const line = lineOf(start + (raw.length - raw.trimStart().length));
        for (const sel of splitTop(prelude, (ch) => ch === ',')) out.push({ selector: sel.trim(), line });
      }
      start = i + 1;
    } else if (c === '}' || c === ';') start = i + 1;
  }
  return out;
}

/** Every selector of the app CSS with its file and line, read once for every check below. */
let parsed: Array<{ file: string; selector: string; line: number }> | null = null;
function appSelectors(): Array<{ file: string; selector: string; line: number }> {
  parsed ??= cssFiles(STYLES_ROOT).flatMap((file) => selectorsOf(fs.readFileSync(file, 'utf8')).map((s) => ({ file, ...s })));
  return parsed;
}

/** The compounds of one complex selector (combinators dropped). */
function compounds(selector: string): string[] {
  const spaced = selector.replace(/\s*([>+~])\s*/g, ' $1 ');
  return splitTop(spaced, (c) => /\s/.test(c)).map((p) => p.trim()).filter((p) => p && !/^[>+~]$/.test(p));
}

/** Does a compound name an element: a tag, class, id or attribute outside its pseudo-classes? */
function namesElement(compound: string): boolean {
  let bare = '';
  let depth = 0;
  for (let i = 0; i < compound.length; i++) {
    const c = compound[i];
    if (c === '(') { depth++; continue; }
    if (c === ')') { depth--; continue; }
    if (depth === 0) bare += c;
  }
  // Drop pseudo-classes and pseudo-elements (their arguments are gone already).
  bare = bare.replace(/::?[a-zA-Z-]+/g, '');
  return /[.#[]|^[a-zA-Z]/.test(bare);
}

/** The compounds of one complex selector and the combinator before each (' ' for a descendant; '' for the first). */
function compoundsWithCombinators(selector: string): Array<{ before: string; compound: string }> {
  const spaced = selector.replace(/\s*([>+~])\s*/g, ' $1 ');
  const out: Array<{ before: string; compound: string }> = [];
  let pending = '';
  for (const token of splitTop(spaced, (c) => /\s/.test(c)).map((p) => p.trim()).filter(Boolean)) {
    if (/^[>+~]$/.test(token)) { pending = token; continue; }
    out.push({ before: out.length === 0 ? '' : pending || ' ', compound: token });
    pending = '';
  }
  return out;
}

/**
 * The selector-list groups of a compound, each with its argument: `:is()`, `:where()`, `:not()`,
 * `:has()`, `:-webkit-any()`, and the `of S` list of `:nth-child()` / `:nth-last-child()`.
 */
function groupsOf(compound: string): Array<{ name: string; arg: string }> {
  const out: Array<{ name: string; arg: string }> = [];
  const open = /:(is|where|not|has|matches|-webkit-any|nth-child|nth-last-child)\(/g;
  for (let m = open.exec(compound); m; m = open.exec(compound)) {
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (; end < compound.length; end++) {
      if (compound[end] === '(') depth++;
      else if (compound[end] === ')' && --depth === 0) break;
    }
    const arg = compound.slice(m.index + m[0].length, end);
    if (m[1]!.startsWith('nth-')) {
      const of = /\bof\s+([\s\S]*)$/.exec(arg);
      if (of) out.push({ name: m[1]!, arg: of[1]! });
    } else out.push({ name: m[1]!, arg });
    open.lastIndex = end + 1;
  }
  return out;
}

/**
 * Does a compound key a sibling rule: a class, id or attribute of its own, or an `:is()` / `:where()`
 * each of whose selectors ends in such a compound? A `:not()` keys nothing (Blink counts its list as
 * holding the universal selector).
 */
function keysSibling(compound: string): boolean {
  let bare = '';
  let depth = 0;
  for (let i = 0; i < compound.length; i++) {
    const c = compound[i];
    if (c === '(') { depth++; continue; }
    if (c === ')') { depth--; continue; }
    if (depth === 0) bare += c;
  }
  if (/[.#[]/.test(bare)) return true;
  return groupsOf(compound).some(({ name, arg }) => (name === 'is' || name === 'where' || name === 'matches' || name === '-webkit-any')
    && splitTop(arg, (ch) => ch === ',').every((sel) => {
      const parts = compoundsWithCombinators(sel.trim());
      return parts.length > 0 && keysSibling(parts[parts.length - 1]!.compound);
    }));
}

/**
 * A `+` or `~` right after a compound that names no class, id or attribute, in the selector or in a
 * selector inside one of its `:is()`, `:where()`, `:not()` or `:has()`. A `:has()` argument's own
 * leading combinator (`:has(+ .x)`) has no compound before it in the argument: that is the `:has()`
 * rule's own case (the second describe).
 */
function unkeyedSibling(selector: string): boolean {
  const parts = compoundsWithCombinators(selector);
  if (parts.some((p, i) => i > 0 && (p.before === '+' || p.before === '~') && !keysSibling(parts[i - 1]!.compound))) return true;
  return parts.some(({ compound }) => groupsOf(compound).some(({ arg }) => splitTop(arg, (ch) => ch === ',')
    .some((sel) => unkeyedSibling(sel.trim().replace(/^[>+~]\s*/, '')))));
}

function unnamedAfterHas(selector: string): boolean {
  const parts = compounds(selector);
  if (parts.length < 2) return false;
  const last = parts[parts.length - 1];
  return parts.slice(0, -1).some((p) => p.includes(':has(')) && !namesElement(last);
}

describe('no sibling combinator after a compound that names no class, id or attribute', () => {
  it('flags the owl, a bare tag on the left, and not their fixed forms', () => {
    expect(unkeyedSibling('.wn-list-box > * + *')).toBe(true);
    expect(unkeyedSibling('.kanban-toasts > * + *::before')).toBe(true);
    expect(unkeyedSibling('.quote-pin-pill-btn > svg + span')).toBe(true);
    expect(unkeyedSibling(':root .session-history .markdown-body li + li')).toBe(true);
    expect(unkeyedSibling('.a > :not(.b) ~ .c')).toBe(true);
    expect(unkeyedSibling('.a\n> * +\t*')).toBe(true);
    expect(unkeyedSibling('.wn-list-box > :where(:not(:first-child))')).toBe(false);
    expect(unkeyedSibling('.markdown-body li:not(:first-child)')).toBe(false);
    expect(unkeyedSibling('.apps-detail-title > .page-title + .apps-detail-actions')).toBe(false);
    expect(unkeyedSibling('.a > .b + *')).toBe(false);
    expect(unkeyedSibling('.x [data-testid="y"] ~ *')).toBe(false);
    expect(unkeyedSibling('.ask-card :is(.ask-card-question, .ask-card-detail) + .ask-card-more')).toBe(false);
    // A `:has()` argument's leading combinator is the `:has()` rule's own case (the second describe).
    expect(unkeyedSibling('.perm-options-stack > button:has(+ .perm-note-toggle)')).toBe(false);
  });

  it('flags a bare paragraph pair in a small box, and its keyed form', () => {
    expect(unkeyedSibling('.topic-msg-bubble .markdown-body p + p')).toBe(true);
    expect(unkeyedSibling('.ext-task-asked p + p')).toBe(true);
    expect(unkeyedSibling('.topic-msg-bubble .markdown-body p.md-para + p')).toBe(false);
    expect(unkeyedSibling('.ext-task-said + .ext-task-said')).toBe(false);
  });

  it('reads the selectors inside :is(), :where(), :not() and :has()', () => {
    expect(unkeyedSibling('.box :is(p + p)')).toBe(true);
    expect(unkeyedSibling('.box :where(.a, li ~ li)')).toBe(true);
    expect(unkeyedSibling('.box > :not(h2 + p)')).toBe(true);
    expect(unkeyedSibling('.box:has(p + p)')).toBe(true);
    expect(unkeyedSibling('.box:has(> :is(p + p))')).toBe(true);
    // An `:is()` keys the left side only when each of its selectors ends in a keyed compound.
    expect(unkeyedSibling('.box :is(.x p) + p')).toBe(true);
    expect(unkeyedSibling('.box :not(.x) + p')).toBe(true);
    expect(unkeyedSibling('.box :is(.x p.md-para, .y) + p')).toBe(false);
    expect(unkeyedSibling('.box :is(p.md-para + p)')).toBe(false);
    expect(unkeyedSibling('.box:has(.a ~ .b)')).toBe(false);
    expect(unkeyedSibling('.box:has(~ .b)')).toBe(false);
    expect(unkeyedSibling('.box :where(.a, .b) ~ .c')).toBe(false);
    expect(unkeyedSibling('.box li:nth-child(2n of li + li)')).toBe(true);
    expect(unkeyedSibling('.box :-webkit-any(p + p)')).toBe(true);
    expect(unkeyedSibling('.box li:nth-child(2n + 1)')).toBe(false);
    expect(unkeyedSibling('.box li:nth-child(2n of .a + .b)')).toBe(false);
  });

  it('the app CSS has none', () => {
    const found: string[] = [];
    for (const { file, selector, line } of appSelectors()) {
      if (unkeyedSibling(selector)) found.push(`${path.relative(STYLES_ROOT, file)}:${line}  ${selector}`);
    }
    expect(found, 'name a class on the left of `+` / `~`, or say it without one (see this file\'s header)').toEqual([]);
  });
});

describe('no :has() before a last compound that names no element', () => {
  it('reads the selectors of the app CSS', () => {
    const all = appSelectors();
    expect(all.length).toBeGreaterThan(1000);
    expect(all.filter((s) => s.selector.includes(':has(')).length).toBeGreaterThan(20);
  });

  it('reads each rule with the line its selector list starts on, comments, at-rules and keyframes passed over', () => {
    const css = '/* a\n comment */\n.a,\n.b { x: y }\n\n@media (x) {\n  .c > .d { }\n}\n@keyframes k { from { } 50% { } }\n\n\n.e { }\n';
    expect(selectorsOf(css)).toEqual([
      { selector: '.a', line: 3 }, { selector: '.b', line: 3 }, { selector: '.c > .d', line: 7 }, { selector: '.e', line: 12 },
    ]);
  });

  it('flags the two shapes that restyled the whole page, and not their fixed forms', () => {
    expect(unnamedAfterHas('.home-navigation-scroll .todo-search-results .todo-item-content:has(> .todo-search-meta-row) > .todo-item-title-row > :not(.todo-item-title, .task-kebab-wrapper)')).toBe(true);
    expect(unnamedAfterHas('.session-panel:not(.pending-session-panel):has(> .session-error-banner, > .session-action-panel) .session-panel-body > :first-child:not(.session-history, :where(.thread-stack[data-thread-bare]))')).toBe(true);
    expect(unnamedAfterHas('.home-navigation-scroll .todo-search-results .todo-item-content[data-search-meta] > .todo-item-title-row > :not(.todo-item-title)')).toBe(false);
    expect(unnamedAfterHas('.session-panel:not(.pending-session-panel):has(> .session-error-banner)')).toBe(false);
    expect(unnamedAfterHas('.session-panel-body > :first-child:not(.session-history)')).toBe(false);
    expect(unnamedAfterHas('.a:has(.b) .c')).toBe(false);
    expect(unnamedAfterHas('.a:has(.b) > div')).toBe(false);
    expect(unnamedAfterHas('.a:has(.b) [data-x]')).toBe(false);
    expect(unnamedAfterHas('.a:has(.b) > *')).toBe(true);
    expect(unnamedAfterHas('.a:has(.b) ::selection')).toBe(true);
    // A descendant combinator written as a newline or a tab is still one.
    expect(unnamedAfterHas('.a:has(.b)\n> :not(.c)')).toBe(true);
    expect(unnamedAfterHas('.a:has(.b)\t:first-child')).toBe(true);
  });

  it('the app CSS has none', () => {
    const found: string[] = [];
    for (const { file, selector, line } of appSelectors()) {
      if (unnamedAfterHas(selector)) found.push(`${path.relative(STYLES_ROOT, file)}:${line}  ${selector}`);
    }
    expect(found, 'name the element in the last compound, or set a custom property on the :has() subject (see this file\'s header)').toEqual([]);
  });
});

/** The text inside the parentheses that open at `open` (the index of a `(`). */
function argAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** A combinator inside a logical pseudo-class inside a `:has()`: WebKit's scope-breaking `:has()`. */
function scopeBreakingHas(selector: string): boolean {
  for (let at = selector.indexOf(':has('); at >= 0; at = selector.indexOf(':has(', at + 5)) {
    const arg = argAt(selector, at + 4);
    for (const m of arg.matchAll(/:(?:is|where|not|matches|any|-webkit-any|nth-child|nth-last-child)\(/g)) {
      let inner = argAt(arg, m.index! + m[0].length - 1);
      // `:nth-child(An+B of S)`: only its selector list S (its `+` is arithmetic).
      if (m[0].startsWith(':nth')) { const of = /\bof\s/.exec(inner); if (!of) continue; inner = inner.slice(of.index + 3); }
      if (splitTop(inner, (ch) => ch === ',').some((complex) => compounds(complex.trim()).length > 1)) return true;
    }
  }
  return false;
}

describe('no combinator inside :is(), :where() or :not() inside :has() (WebKit walks the page on every change)', () => {
  it('flags the shapes WebKit files as scope breaking, and not their fixed forms', () => {
    expect(scopeBreakingHas('.a:has(:is(.btn, .x):not(:is(.y, .z) *)):has(.w)::before')).toBe(true);
    expect(scopeBreakingHas('.t .f:has(:where(.markdown-body > :not(p, h1), img, .rich))')).toBe(true);
    expect(scopeBreakingHas('.a:has(:is(.b .c))')).toBe(true);
    expect(scopeBreakingHas('.a:has(~ :is(.b ~ .c))')).toBe(true);
    expect(scopeBreakingHas('.a:has(:not(.b\n.c))')).toBe(true);
    expect(scopeBreakingHas('.a:has(:nth-child(2 of .b .c))')).toBe(true);
    expect(scopeBreakingHas('.a:has(> li:nth-child(2n+1))')).toBe(false);
    expect(scopeBreakingHas('.t .f:has(:where(.markdown-body) > :where(:not(p, h1)), :where(img, .rich))')).toBe(false);
    expect(scopeBreakingHas('.a:has(> :where(:not(.y)) > :is(.btn, .x):not(.y))')).toBe(false);
    expect(scopeBreakingHas('.a:has(:is(.org-ask-mark, .ask-card-by)) .q')).toBe(false);
    expect(scopeBreakingHas('.a:not(:has(> .b, > .c)) .d')).toBe(false);
    expect(scopeBreakingHas('.mail-row:has(+ .mail-row:is(:hover, .selected))::after')).toBe(false);
    expect(scopeBreakingHas('.a :is(.b .c)')).toBe(false);
  });

  it('the app CSS has none', () => {
    const found: string[] = [];
    for (const { file, selector, line } of appSelectors()) {
      if (scopeBreakingHas(selector)) found.push(`${path.relative(STYLES_ROOT, file)}:${line}  ${selector}`);
    }
    expect(found, 'put the combinator at the :has() argument\'s own level, each side in a :where() (see this file\'s header, shape 3)').toEqual([]);
  });
});

/** Where a compound stands for the element its selector styles, as WebKit sorts it (RuleFeature.cpp). */
type HasPlace = 'styled' | 'parent' | 'ancestor' | 'sibling';
/** What one complex selector of a `:has()` argument reaches: one compound right under the anchor, deeper, or past a sibling. */
type HasReach = 'child' | 'descendant' | 'sibling';
interface HasUse { place: HasPlace; reach: HasReach; negated: boolean; /** What it reaches is named by nothing but a `:not()`: any element. */ any: boolean }

/** Is the text at `at` inside a `:not(...)` of this compound? */
function insideNot(compound: string, at: number): boolean {
  for (let open = compound.indexOf(':not('); open >= 0 && open < at; open = compound.indexOf(':not(', open + 5)) {
    if (open + 5 + argAt(compound, open + 4).length >= at) return true;
  }
  return false;
}

/** What one complex selector of a `:has()` argument reaches (its leading combinator counts: `> .x` is a child). */
function reachOf(complex: string): HasReach {
  const lead = /^\s*([>+~])/.exec(complex)?.[1] ?? ' ';
  const parts = compoundsWithCombinators(complex.replace(/^\s*[>+~]/, ''));
  if (lead === '+' || lead === '~' || parts.some((p) => p.before === '+' || p.before === '~')) return 'sibling';
  return lead === '>' && parts.length === 1 ? 'child' : 'descendant';
}

/** Does the last compound of this argument name no class, id, attribute or tag of its own? */
function namesNone(complex: string): boolean {
  let last = compounds(complex.replace(/^\s*[>+~]/, '')).at(-1) ?? '';
  for (let at = last.indexOf(':not('); at >= 0; at = last.indexOf(':not(')) last = last.slice(0, at) + last.slice(at + 6 + argAt(last, at + 4).length);
  return !/[.#[]|^[a-z]/i.test(last);
}

/** Every `:has()` of a selector: where it stands, what each selector of its argument reaches, and whether a `:not()` holds it. */
function hasUses(selector: string): HasUse[] {
  const parts = compoundsWithCombinators(selector);
  const uses: HasUse[] = [];
  parts.forEach(({ compound }, i) => {
    const after = parts.slice(i + 1).map((p) => p.before);
    const place: HasPlace = i === parts.length - 1 ? 'styled'
      : after.some((c) => c === '+' || c === '~') ? 'sibling'
        : after.length === 1 && after[0] === '>' ? 'parent' : 'ancestor';
    for (let at = compound.indexOf(':has('); at >= 0; at = compound.indexOf(':has(', at + 5)) {
      const negated = insideNot(compound, at);
      for (const complex of splitTop(argAt(compound, at + 4), (ch) => ch === ',')) {
        if (complex.trim()) uses.push({ place, reach: reachOf(complex), negated, any: namesNone(complex) });
      }
    }
    // A `:has()` inside `:is(.box:has(.row) *)` stands where that inner selector puts it.
    for (const m of compound.matchAll(/:(?:is|where|not|matches|any|-webkit-any)\(/g)) {
      for (const inner of splitTop(argAt(compound, m.index! + m[0].length - 1), (ch) => ch === ',')) {
        if (inner.includes(':has(') && compounds(inner.trim()).length > 1) uses.push(...hasUses(inner.trim()).filter((u) => u.place !== 'styled'));
      }
    }
  });
  return uses;
}

/** A `:has()` WebKit files as HasNonSubject: each element its argument names walks the document as it comes or goes. */
function walksDocument(selector: string): boolean {
  return hasUses(selector).some((u) => u.place === 'sibling' || (u.place === 'ancestor' && u.reach !== 'child') || (u.place === 'parent' && u.reach === 'sibling'));
}

/** A negated `:has()` on the styled element that reaches descendants, or a child it does not name: every ancestor (the parent) of the changed element that does not match is styled again. */
function negatedOnStyled(selector: string): boolean {
  return hasUses(selector).some((u) => u.place === 'styled' && u.negated && (u.reach === 'descendant' || (u.reach === 'child' && u.any)));
}

const WALK_PINS = JSON.parse(fs.readFileSync(path.join(__dirname, 'css-has-walk-ratchet.counts.json'), 'utf8')) as Record<string, [number, number]>;

describe('no new :has() that WebKit answers by walking the document, or by styling a row\'s ancestors again', () => {
  it('sorts a :has() by where it stands, as WebKit does', () => {
    // The outline's rail over a question's rows, as it was, and as it is.
    expect(walksDocument('.session-history:has(.session-msg--threaded) .session-toc-rail')).toBe(true);
    expect(walksDocument('.session-history:has(.session-msg--threaded) .session-toc.is-open .session-toc-rail')).toBe(true);
    expect(walksDocument('.session-history .session-toc.is-over-bars.is-open .session-toc-rail')).toBe(false);
    // The empty Threads pane's sub line, as it was; one level up with a `>` chain down; on the pane itself.
    expect(walksDocument('.session-threads-pane:has(.org-threads-empty-row):not(:has(.org-thread)) .session-threads-bar-sub')).toBe(true);
    expect(walksDocument('.session-threads-pane:has(.org-thread) > .session-threads-bar > .session-threads-bar-sub')).toBe(true);
    expect(walksDocument('.session-threads-pane:has(.org-thread)')).toBe(false);
    expect(negatedOnStyled('.session-threads-pane:has(.org-threads-empty-row):not(:has(.org-thread))')).toBe(true);
    expect(negatedOnStyled('.session-threads-pane:has(.org-threads-empty-row)')).toBe(false);
    // On the parent: children and descendants are looked for a short way, a sibling is not.
    expect(walksDocument('.split:has(> .col > .pane .org-thread):not(:has(> .col > .pane .x)) > .col:has(> .pane)')).toBe(false);
    expect(walksDocument('.box:has(.row) > .styled')).toBe(false);
    expect(walksDocument('.box:has(+ .row) > .styled')).toBe(true);
    // On an ancestor: only one compound right under it.
    expect(walksDocument('.box:has(> .banner) .body .styled')).toBe(false);
    expect(walksDocument('.box:has(> .banner, > .panel) .styled')).toBe(false);
    expect(walksDocument('.box:has(> .banner .row) .styled')).toBe(true);
    expect(walksDocument('.box:has(> .banner, .row) .styled')).toBe(true);
    // Beside the styled element.
    expect(walksDocument('.label:has(> input) + .hint')).toBe(true);
    // On the styled element: never a walk, whatever comes after is part of it.
    expect(walksDocument('.mail-row:has(+ .mail-row:is(:hover, .selected))::after')).toBe(false);
    expect(walksDocument(':is(.org-rail-body, .session-threads-body):has(.org-thread.is-popped .org-thread-ack-all)')).toBe(false);
    expect(negatedOnStyled('.mail-row:not(:has(+ .mail-row))::after')).toBe(false);
    expect(negatedOnStyled('.card:not(:has(> .mark))')).toBe(false);
    expect(negatedOnStyled('.card:not(.x, :has(.mark))')).toBe(true);
    expect(negatedOnStyled('.search-row > :not(:has(input))')).toBe(true);
    // A child it names is no one's else; one it does not name is everyone's.
    expect(negatedOnStyled('.top:not(:has(> :not(.is-hidden)))')).toBe(true);
    expect(negatedOnStyled('.top:not(:has(> .part:not(.is-hidden)))')).toBe(false);
    expect(negatedOnStyled('.top:has(> :not(.is-hidden))')).toBe(false);
    // Hidden in a logical pseudo-class: it stands where the inner selector puts it.
    expect(walksDocument('.session-toc-rail:is(.session-history:has(.session-msg--threaded) *)')).toBe(true);
    expect(walksDocument(':where(.session-history:has(.session-msg--threaded) .session-toc-rail)')).toBe(true);
    expect(walksDocument('.styled:is(.a .box:has(.row))')).toBe(false);
    // Written with a newline for the descendant combinator.
    expect(walksDocument('.box:has(.row)\n.styled')).toBe(true);
  });

  it('the app CSS has no more of them in any file than the counts pinned', () => {
    const now: Record<string, [number, number]> = {};
    const where: Record<string, string[]> = {};
    for (const { file, selector, line } of appSelectors()) {
      if (!selector.includes(':has(')) continue;
      const walk = walksDocument(selector);
      const negated = negatedOnStyled(selector);
      if (!walk && !negated) continue;
      const name = path.relative(STYLES_ROOT, file);
      const row = (now[name] ??= [0, 0]);
      if (walk) row[0]++;
      if (negated) row[1]++;
      (where[name] ??= []).push(`    ${name}:${line}  ${selector}`);
    }
    const more: string[] = [];
    const fewer: string[] = [];
    for (const file of new Set([...Object.keys(now), ...Object.keys(WALK_PINS)])) {
      const [walk, negated] = now[file] ?? [0, 0];
      const [pinWalk, pinNegated] = WALK_PINS[file] ?? [0, 0];
      if (walk > pinWalk || negated > pinNegated) more.push(`${file}: [${walk}, ${negated}], pinned [${pinWalk}, ${pinNegated}]\n${(where[file] ?? []).join('\n')}`);
      else if (walk < pinWalk || negated < pinNegated) fewer.push(`"${file}": [${walk}, ${negated}]`);
    }
    expect(more, 'a :has() WebKit walks the document for (or a negated one on the styled element): put a plain :has() on the styled element and hand the answer down a custom property, or let React say it with a class (see this file\'s header, shape 4)').toEqual([]);
    expect(Object.entries(now).filter(([, [, negated]]) => negated).map(([file]) => where[file]!.join('\n')), 'a negated :has() on the styled element moves a list read at its end in WebKit: none, in any file (shape 4)').toEqual([]);
    expect(fewer, 'a file has fewer than its pin: lower it in tests/web/css-has-walk-ratchet.counts.json (drop a row that reached [0, 0])').toEqual([]);
  });
});

/** The boxes a Threads list stands in, from its own body up to the app's page. */
const AROUND_CARDS = /(?:^|[\s>+~(])(?:body|html)(?![\w-])|#root(?![\w-])|\[data-testid=["']?(?:session-threads|org-threads?-?groups?|org-threads)[\w-]*["']?\]|\.(is-changed-open|main-page-[\w-]+|org-thread-groups?|session-panel(-split|-diff-col|-chat-col|-body)?|session-threads-(pane|body)|org-rail-body|threads-only-view|threads-search-(host|layer)|org-threads|org-thread-list|app-[\w-]+)(?![\w-])/;
/** The boxes on which any `:has()` for another element was measured to do it (shape 5). */
const PANEL = /\.session-panel(-split|-diff-col)?(?![\w-])/;
/** Rules that stand though they have the shape, each with why it costs him nothing. */
const AROUND_KNOWN: Record<string, string> = {
  ".app-shell-navigation .session-panel:has([data-session-gone='true']) .session-panel-input": 'a phone\'s sheet and a window of 768 px or less (its @media, phone-fixes-r2.css): a wide desktop page holds no such rule. There a label put in a card still styles about 113 elements (review, 2026-12-29): the next one to rewrite',
};

/** Does the selector ask a box around the cards something the shape forbids, to style something else? */
function looksThroughCards(selector: string): boolean {
  const parts = compoundsWithCombinators(selector);
  return parts.slice(0, -1).some(({ compound }, i) => {
    const own = compound.replace(/:has\(.*$/s, '');
    // This box's own `:has()` alone: the rest of the selector after it only says where the styled element is.
    return compound.includes(':has(') && AROUND_CARDS.test(own) && hasUses(parts.slice(i).map((p, k) => (k ? (p.before === ' ' ? ' ' : ` ${p.before} `) : '') + p.compound).join('')).some((u) => u.place !== 'styled' && (u.reach === 'descendant' || PANEL.test(own)));
  });
}

describe('no :has() that looks through the Threads cards to style a box around them', () => {
  it('knows the shape', () => {
    expect(looksThroughCards('.session-panel-split:has(> .session-panel-diff-col > .session-threads-pane .org-thread) > .session-panel-chat-col')).toBe(true);
    expect(looksThroughCards('.session-panel .session-panel-split.is-changed-open:not(:has(.org-thread)) > .session-panel-diff-col')).toBe(true);
    expect(looksThroughCards('.session-threads-pane:has(.org-thread) .session-threads-bar-sub')).toBe(true);
    expect(looksThroughCards('.org-thread-groups:has(.org-thread) .x')).toBe(true);
    expect(looksThroughCards('body:has(.org-thread) .x')).toBe(true);
    expect(looksThroughCards('[data-testid="session-threads-pane"]:has(.org-thread) .x')).toBe(true);
    expect(looksThroughCards('.is-changed-open:has(.org-thread) > .x')).toBe(true);
    // On the panel, a child or its absence too.
    expect(looksThroughCards('.session-panel:has(> .session-error-banner) .session-panel-body')).toBe(true);
    expect(looksThroughCards('.session-panel.is-glass-chat:not(:has(> .session-error-banner)) > .session-panel-header')).toBe(true);
    // On the styled element, children alone, a box inside a card.
    expect(looksThroughCards('.session-threads-pane:has(.org-thread)')).toBe(false);
    expect(looksThroughCards('.session-panel:has(> .session-error-banner)')).toBe(false);
    expect(looksThroughCards('.session-panel > .session-error-banner ~ .session-panel-split .session-panel-body')).toBe(false);
    expect(looksThroughCards('.session-panel > .session-panel-header:not(:has(~ .session-error-banner))')).toBe(false);
    expect(looksThroughCards('.session-panel-body:has(> .a:first-child + .b) .session-history')).toBe(false);
    expect(looksThroughCards('.org-thread .ask-card-answer:has(.org-thread-ack-all) > .org-answer-words')).toBe(false);
  });

  it('the app CSS has none but the known ones', () => {
    const found = new Map<string, string>();
    for (const { file, selector, line } of appSelectors()) {
      const one = selector.replace(/\s+/g, ' ').trim();
      if (selector.includes(':has(') && looksThroughCards(one)) found.set(one, `${path.relative(STYLES_ROOT, file)}:${line}  ${one}`);
    }
    expect([...found].filter(([one]) => !(one in AROUND_KNOWN)).map(([, where]) => where), 'ask a sibling, or let the element that knows mark the box: see this file\'s header, shape 5').toEqual([]);
    expect(Object.keys(AROUND_KNOWN).filter((one) => !found.has(one)), 'a known one is gone: drop it here').toEqual([]);
  });
});
