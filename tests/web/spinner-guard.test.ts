/**
 * The ring that turns while something is going on is one ring: `wn-spinner`
 * (web/src/styles/spinner.css), drawn by a border. A wait is that ring, whatever drew it before.
 *
 * 2026-12-21: twenty rules drew a turning ring of their own, in ten sizes (8 to 32 px), three line
 * widths and four track colours; the old `.spinner` (32 px) was cut down by an inline `style` in
 * twelve places and drew 32 px beside small words where that was forgotten (the browser
 * extension's "Saving as a task…"); one place named a class no rule drew at all (the session
 * finder's wait), so nothing showed. Four more waits were an arc an SVG drew, each its own
 * (Settings' SpinnerGlyph, the mic's dashed circle, the voice key, the plugin chip), and six
 * were a refresh arrow that turned beside words (the diff toolbars, the notes palette, the
 * session banners).
 *
 * The rule, read from the source:
 *   - a rule that draws a turning ring (a round border and a turn on one element, in one rule or
 *     split over two) lives in spinner.css; a ring the class cannot reach (a pseudo-element, the
 *     sign-in page that may stand without the global stylesheets) is listed with why and takes
 *     the family's sizes by hand;
 *   - an element with `wn-spinner` takes its size from one of the family's words, never from an
 *     inline `style`;
 *   - a place's own class beside it adds where the ring stands (a margin, a position), never its
 *     size, line, colour or turn; where it changes something the family sets (a still form under
 *     Reduce Motion), its rule names the family too (`.wn-spinner.place`), so it wins whatever
 *     order the stylesheets load in;
 *   - nothing wears the old bare `spinner` class;
 *   - whatever else turns (a rule outside spinner.css that starts the turn) is listed with why:
 *     a ring drawn by hand, the icon of a key that turns while its press works, or a glyph of a
 *     set. A new rule that turns fails here until it is the ring or is listed;
 *   - a rule that colours every border in its reach (`* { border-color: … !important }`, as a card
 *     greyed after an Acknowledge does) is answered in spinner.css by a rule of more weight, so
 *     the ring keeps its gap there (2026-12-21: it drew one flat faint circle nobody saw turn);
 *   - whatever turns outside the family says what it does under Reduce Motion, in a rule of its
 *     own selector: it slows to the family's pace (2.4 s), or it stands still and is listed with
 *     the still form that says the same (2026-12-21: three turned on at full pace).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk, type Decl } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { openingTags, topLevelProps } from './jsx-scan';
import { classesOf, subjectOf } from './class-words-scan';
import { stripComments } from './source-text-scan';
import { OWN_TURN } from './turn-keyframes';

const FAMILY = 'wn-spinner';
const HOME = 'styles/spinner.css';
const SIZE_WORDS = ['wn-spinner-sm', 'wn-spinner-md', 'wn-spinner-lg', 'wn-spinner-fill'];
const WORDS = new Set([FAMILY, ...SIZE_WORDS, 'wn-spinner-own']);
/** The family's sizes and lines: what a ring drawn by hand may be. */
const SIZES = new Set(['10px', '12px', '16px', '20px']);
const LINES = new Set(['1.5px', '2px']);
/** The keyframes that turn: `spin` and the listed ones with a start of their own (tests/web/spin-guard.test.ts holds every turn to these). */
const TURNS = new Set(['spin', ...Object.keys(OWN_TURN)]);
/** What makes the ring's look: a place's own class sets none of it. */
const LOOK = /^(?:width|height|(?:min|max)-(?:width|height)|border(?:-.+)?|animation(?:-.+)?)$/;
/** What the family's own rules set: a place's rule that sets one of these names the family too. */
const FAMILY_SETS = /^(?:display|flex(?:-.+)?|vertical-align|width|height|(?:min|max)-(?:width|height)|border(?:-.+)?|animation(?:-.+)?)$/;

const SIGN_IN = 'the sign-in page is drawn even when the global stylesheets did not load (main.tsx renders it alone), so it carries its own ring';
/** Rings the family's class cannot reach, by `file | selector`, each with why. */
const BY_HAND: Record<string, string> = {
  'styles/dictation-wait.css | [data-dictation-wait="true"]::after': 'a pseudo-element over a key whose own content is hidden while a dictation ends: there is no element to put a class on',
  'styles/engine-settings-popover-rows.css | .engine-setting-saving::before': 'a pseudo-element before the word of a setting that is being saved',
  'styles/phone-session.css | .app-shell-navigation .permission-request-btn.is-busy::after': 'a pseudo-element in place of a phone key\'s words while the key is busy',
  'styles/unpaired-notice.css | .unpaired-notice-ring': SIGN_IN,
  'styles/unpaired-notice.css | .unpaired-notice-spinner': SIGN_IN,
};

/**
 * What turns without being the ring, by `file | selector`, each with why: the icon of a key while
 * its press works, or a glyph of a set. A wait beside words, in a key or in a pill is the ring.
 */
const TURNING_ICONS: Record<string, string> = {
  'styles/attachments.css | .chat-image-preview.is-waiting .attachment-ring svg': 'the upload ring shows how much is sent by its fill; while the connection is away the same ring turns slowly in place of filling, then fills on from where it was',
  'styles/globals.css | .model-picker-refresh.model-picker-refresh-refreshing': 'the model picker\'s refresh key keeps its arrow, which turns while it re-reads the models',
  'styles/globals.css | .model-picker-refresh.model-picker-refresh-refreshing:hover': 'the same key under the pointer (its hover rule would otherwise win over the turn)',
  'styles/globals.css | .sfe-refresh-btn.is-refreshing svg': 'the file explorer\'s refresh key keeps its arrow, which turns while it re-lists the folders',
  'styles/globals.css | .sidebar.collapsed .stale-build-pill.is-rail .stale-build-pill-action.is-working .stale-build-pill-icon': 'on the collapsed rail the update pill is its icon alone, which turns while the update installs',
  'styles/thread-stack.css | .thread-status-word-spin': 'one glyph of the thread status word\'s set (a circle, a dashed circle, a dot, a check), in the words\' colour; a ring drawn by a border would lose its gap in a card that stays after an Acknowledge (thread-ack-stay.css sets every border\'s colour there)',
};

/** The family's pace under Reduce Motion: a turn outside it that slows, slows to this. */
const SLOW = '2.4s';
/** The turns that stand still under Reduce Motion, by `file | selector`, each with the still form that says the same. */
const STILL: Record<string, string> = {
  'styles/unpaired-notice.css | .unpaired-notice-ring': 'the sign-in page draws a filled dot in the ring\'s place: its own still form of "working"',
  'styles/unpaired-notice.css | .unpaired-notice-spinner': 'the sign-in page draws a filled dot in the ring\'s place: its own still form of "working"',
  'styles/attachments.css | .chat-image-preview.is-waiting .attachment-ring svg': 'the upload ring keeps its fill where it stood, so how much is sent is still read',
  'styles/globals.css | .model-picker-refresh.model-picker-refresh-refreshing': 'the refresh key takes the accent while it re-reads the models: the colour says it works',
  'styles/globals.css | .model-picker-refresh.model-picker-refresh-refreshing:hover': 'the same key under the pointer',
  'styles/globals.css | .sidebar.collapsed .stale-build-pill.is-rail .stale-build-pill-action.is-working .stale-build-pill-icon': 'the update pill\'s title names what runs (Installing, Restarting); its icon stands still by its own rule',
  'styles/thread-stack.css | .thread-status-word-spin': 'the dashed circle is the word\'s "answering" glyph: it reads the same standing still',
};

/** What a turn does under Reduce Motion: 'slow', 'still', or what its own rule says there (nothing: ''). */
function reducedTurn(decls: Decl[], key: string): string {
  const [file, selector] = key.split(' | ') as [string, string];
  const mine = decls.filter((d) => d.file === file && reduced(d) && d.selectors.includes(selector) && /^animation/.test(d.prop));
  const said = mine.map((d) => `${d.prop}: ${d.value.replace(/\s*!important$/, '')}`).sort().join('; ');
  if (said === `animation-duration: ${SLOW}`) return 'slow';
  if (said === 'animation: none') return 'still';
  return said;
}

/** A selector cut at its top-level spaces: its compounds and combinators, what stands in () or [] kept whole. */
function parts(selector: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ' ' && depth === 0) { if (i > from) out.push(selector.slice(from, i)); from = i + 1; }
  }
  if (from < selector.length) out.push(selector.slice(from));
  return out;
}

/** What `:where(...)` holds weighs nothing: the selector without it. */
function withoutWhere(selector: string): string {
  let out = '';
  for (let i = 0; i < selector.length; i++) {
    if (!selector.startsWith(':where(', i)) { out += selector[i]; continue; }
    let depth = 0;
    for (i += 6; i < selector.length; i++) {
      if (selector[i] === '(') depth++;
      else if (selector[i] === ')' && --depth === 0) break;
    }
  }
  return out;
}

/** The classes and attributes a selector counts in the cascade (the arguments of :not() and :is() too). */
const weight = (selector: string) => (withoutWhere(selector).match(/\.[\w-]+|\[[^\]]*\]/g) ?? []).length;

/** The selectors, outside spinner.css, that set the colour of every border in their reach: subject `*`, `!important`. */
function blankets(decls: Decl[]): { file: string; selector: string; reach: string }[] {
  return decls
    .filter((d) => d.file !== HOME && /^border(?:-color)?$/.test(d.prop) && d.value.includes('!important'))
    .flatMap((d) => d.selectors.map((selector) => ({ file: d.file, selector, cut: parts(selector) })))
    .filter((s) => s.cut.at(-1)!.startsWith('*'))
    .map((s) => ({ file: s.file, selector: s.selector, reach: s.cut.slice(0, -1).join(' ') }));
}

/** The family's answer to each of them: the ring, named twice, in that reach. */
const answerTo = (reach: string) => `${reach} .${FAMILY}.${FAMILY}`;

const rel = (f: string) => path.relative(WEB_SRC, f).split(path.sep).join('/');
const reduced = (d: Decl) => d.atRules.some((a) => a.includes('prefers-reduced-motion'));
const turnsBy = (d: Decl) => (d.prop === 'animation' || d.prop === 'animation-name') && d.value.split(/[\s,]+/).some((w) => TURNS.has(w));

/** A radius that makes a small box a circle. */
const ROUND = /50%|100%|9999?px|var\(--radius-full\)/;
const drawsBorder = (d: Decl) => /^border(?:-(?:width|style|color|top|right|bottom|left)(?:-(?:width|style|color))?)?$/.test(d.prop);

/** The element a selector styles: its last compound, the classes of it and its pseudo-element. */
function elementOf(selector: string): { subject: string; classes: string[]; pseudo: string } {
  const subject = subjectOf(selector);
  return { subject, classes: classesOf(subject), pseudo: /::[\w-]+/.exec(subject)?.[0] ?? '' };
}

/**
 * The selectors that draw a turning ring: one that turns, on an element that has a round border
 * in the same file, set by that rule or by another rule of the same element (`.x { border … }`
 * with `.x.is-busy { animation: spin … }`, or the turn in one rule and the size in the next).
 */
function rings(decls: Decl[]): { file: string; line: number; selector: string }[] {
  const plain = decls.filter((d) => !reduced(d) && !d.atRules.some((a) => a.includes('keyframes')));
  const byFile = new Map<string, Decl[]>();
  for (const d of plain) byFile.set(d.file, [...(byFile.get(d.file) ?? []), d]);
  const out: { file: string; line: number; selector: string }[] = [];
  const seen = new Set<string>();
  for (const d of plain.filter(turnsBy)) {
    for (const selector of d.selectors) {
      const key = `${d.file} | ${selector}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const me = elementOf(selector);
      // A subject with no class (`svg`, an attribute) is the same element only in the same selector.
      const same = (other: string) => {
        if (other === selector) return true;
        if (!me.classes.length) return false;
        const o = elementOf(other);
        return o.pseudo === me.pseudo && o.classes.length > 0 && o.classes.every((c) => me.classes.includes(c));
      };
      const mine = byFile.get(d.file)!.filter((x) => x.selectors.some(same));
      if (mine.some((x) => x.prop === 'border-radius' && ROUND.test(x.value)) && mine.some(drawsBorder)) out.push({ file: d.file, line: d.line, selector });
    }
  }
  return out;
}

/** Every `file | selector` outside spinner.css that starts a turn, at rest (not under Reduce Motion). */
function turning(decls: Decl[]): Set<string> {
  return new Set(decls
    .filter((d) => d.file !== HOME && !reduced(d) && !d.atRules.some((a) => a.includes('keyframes')) && turnsBy(d))
    .flatMap((d) => d.selectors.map((selector) => `${d.file} | ${selector}`)));
}

/** The class that carries each listed turn, and the one component that wears it: a listed turn is for its place, never a look to borrow. */
const TURNING_WORN: Record<string, string> = {
  'attachment-ring': 'components/chat/ComposerAttachmentStrip.tsx',
  'model-picker-refresh': 'components/sessions/ModelPicker.tsx',
  'sfe-refresh-btn': 'components/sessions/SessionFileExplorer.tsx',
  'stale-build-pill-icon': 'components/common/StaleBuildPill.tsx',
  'thread-status-word-spin': 'components/sessions/ThreadStatusWord.tsx',
};

/** A turn that is neither the ring, a ring drawn by hand, nor a listed icon. */
const strays = (decls: Decl[]) => [...turning(decls)].filter((key) => !(key in BY_HAND) && !(key in TURNING_ICONS)).sort();

/** The class words of every literal in a tag's `className`, the words inside `${on ? ' x' : ''}` too. */
function classWordsOf(tag: string): string[] {
  const value = topLevelProps(tag).get('className') ?? '';
  return [...value.matchAll(/`[^`]*`|'[^']*'|"[^"]*"/g)]
    .flatMap((m) => m[0].slice(1, -1).replace(/\$\{[^}]*\}/g, (expr) => ` ${[...expr.matchAll(/['"]([^'"]*)['"]/g)].map((q) => q[1]).join(' ')} `).split(/\s+/))
    .filter((w) => /^[A-Za-z][\w-]*$/.test(w));
}

interface Tag { file: string; line: number; tag: string; words: string[] }

/** Every tag of a TSX source that has a `className`, with its class words. */
function classedTags(file: string, src: string): Tag[] {
  const code = stripComments(src);
  const names = [...new Set([...code.matchAll(/<([a-z][a-z0-9]*)\b/g)].map((m) => m[1]!))];
  const out: Tag[] = [];
  for (const name of names) {
    let from = 0;
    for (const tag of openingTags(code, name, true)) {
      const at = code.indexOf(tag, from);
      from = at + tag.length;
      if (!tag.includes('className')) continue;
      out.push({ file, line: code.slice(0, at).split('\n').length, tag, words: classWordsOf(tag) });
    }
  }
  return out;
}

function tagBreaks(tags: Tag[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const where = `${t.file}:${t.line} ${t.tag.replace(/\s+/g, ' ').slice(0, 110)}`;
    if (t.words.includes('spinner')) out.push(`${where}: the bare "spinner" class is gone; the ring is ${FAMILY}`);
    if (!t.words.includes(FAMILY)) {
      if (t.words.some((w) => w.startsWith(`${FAMILY}-`))) out.push(`${where}: a word of the family without ${FAMILY} itself`);
      continue;
    }
    const strange = t.words.filter((w) => w.startsWith(`${FAMILY}-`) && !WORDS.has(w));
    if (strange.length) out.push(`${where}: ${strange.join(', ')} is no word of the family (${[...WORDS].join(', ')})`);
    if (t.words.filter((w) => SIZE_WORDS.includes(w)).length > 1) out.push(`${where}: one size word at most`);
    const style = topLevelProps(t.tag).get('style') ?? '';
    if (/\b(?:width|height|minWidth|minHeight|border\w*|animation\w*)\s*:/.test(style)) out.push(`${where}: the ring's size, line and turn come from the family's words, not an inline style`);
  }
  return out;
}

/** The classes written beside the family's on some tag: a place's own. */
const companions = (tags: Tag[]) => new Set(tags.filter((t) => t.words.includes(FAMILY)).flatMap((t) => t.words.filter((w) => w !== FAMILY && !w.startsWith(`${FAMILY}-`))));

function cssBreaks(decls: Decl[], own: Set<string>): string[] {
  const out: string[] = [];
  for (const ring of rings(decls)) {
    if (ring.file === HOME || `${ring.file} | ${ring.selector}` in BY_HAND) continue;
    out.push(`${ring.file}:${ring.line} ${ring.selector} draws a turning ring of its own: use ${FAMILY} (${HOME}), or list it in BY_HAND with why`);
  }
  for (const d of decls) {
    if (d.file === HOME || !FAMILY_SETS.test(d.prop) || d.atRules.some((a) => a.includes('keyframes'))) continue;
    const hit = d.selectors.filter((s) => classesOf(subjectOf(s)).some((c) => WORDS.has(c) || own.has(c)));
    if (!hit.length) continue;
    const where = `${d.file}:${d.line} ${hit.join(', ')} { ${d.prop}: ${d.value} }`;
    // Its look is the family's, except what a place does under Reduce Motion.
    if (!reduced(d) && LOOK.test(d.prop)) out.push(`${where}: a place sets where the ring stands, never its size, line, colour or turn (${HOME})`);
    // One class against the family's one class is decided by the order the stylesheets load in.
    else if (!hit.every((s) => classesOf(subjectOf(s)).includes(FAMILY))) out.push(`${where}: the family sets this too, so name it in the rule (.${FAMILY}.place) and the rule wins whatever order the stylesheets load in`);
  }
  return out;
}

describe('the ring that turns is one ring', () => {
  const decls = walk(WEB_SRC, ['.css']).sort().flatMap((f) => scanCss(rel(f), fs.readFileSync(f, 'utf8')));
  const sources = walk(WEB_SRC, ['.tsx']).filter((f) => !/\.test\.tsx?$/.test(f)).sort()
    .map((f) => ({ file: rel(f), src: fs.readFileSync(f, 'utf8') })).filter((s) => /spinner|busyClassName/.test(s.src));
  const tags = sources.flatMap((s) => classedTags(s.file, s.src));
  // A place's class may reach the ring through a prop too (SearchField's busyClassName).
  const passed = sources.flatMap((s) => [...stripComments(s.src).matchAll(/busyClassName=\{?["'`]([^"'`]+)["'`]/g)].flatMap((m) => m[1]!.split(/\s+/)));
  const own = new Set([...companions(tags), ...passed]);

  it('every element that wears it takes its size from the family, and nothing wears the old class', () => {
    expect(tags.filter((t) => t.words.includes(FAMILY)).length).toBeGreaterThanOrEqual(30);
    expect(tagBreaks(tags)).toEqual([]);
  });

  it('no rule draws a turning ring of its own, and no place sets the ring\'s look', () => {
    expect(decls.length).toBeGreaterThan(20000);
    expect(passed).toContain('todo-search-spinner');
    expect(cssBreaks(decls, own)).toEqual([]);
  });

  it('the family is these words and these sizes, and slows under Reduce Motion', () => {
    const home = decls.filter((d) => d.file === HOME);
    const answers = [...new Set(blankets(decls).map((b) => answerTo(b.reach)))];
    expect([...new Set(home.flatMap((d) => d.selectors))].sort()).toEqual([...[...WORDS].map((w) => `.${w}`), ...answers].sort());
    const of = (word: string, prop: string) => home.find((d) => !reduced(d) && d.selectors.includes(`.${word}`) && d.prop === prop)?.value;
    expect(home.filter(reduced).map((d) => [d.selectors.join(), d.prop, d.value])).toEqual([[`.${FAMILY}`, 'animation-duration', '2.4s']]);
    // The Settings page stops every animation of its own under Reduce Motion (settings-panes.spec.ts C45): the ring too, by a rule that names it.
    const still = decls.filter((d) => reduced(d) && d.file === 'styles/settings-controls.css' && d.prop === 'animation' && d.selectors.includes(`.settings-layout .${FAMILY}`));
    expect(still.map((d) => d.value.replace(/\s*!important$/, ''))).toEqual(['none']);
    expect([of(FAMILY, 'width'), of('wn-spinner-sm', 'width'), of('wn-spinner-md', 'width'), of('wn-spinner-lg', 'width'), of('wn-spinner-fill', 'width')]).toEqual(['12px', '10px', '16px', '20px', '100%']);
    for (const word of [FAMILY, ...SIZE_WORDS]) expect(of(word, 'height'), word).toBe(of(word, 'width'));
    expect([of(FAMILY, 'border'), of('wn-spinner-sm', 'border-width')]).toEqual(['2px solid var(--border-strong)', '1.5px']);
    expect(of(FAMILY, 'animation')).toBe('spin var(--spin-time) linear infinite');
  });

  it('a ring drawn by hand is still there, and is one of the family\'s sizes', () => {
    const seen = new Set(rings(decls).filter((r) => r.file !== HOME).map((r) => `${r.file} | ${r.selector}`));
    expect(Object.keys(BY_HAND).filter((k) => !seen.has(k)), 'gone, or no longer a turning ring: take it out of BY_HAND').toEqual([]);
    for (const [key, why] of Object.entries(BY_HAND)) {
      expect(why.length).toBeGreaterThan(20);
      const [file, selector] = key.split(' | ') as [string, string];
      const mine = decls.filter((d) => d.file === file && !reduced(d) && d.selectors.includes(selector));
      const value = (prop: string) => mine.filter((d) => d.prop === prop).map((d) => d.value);
      const line = [...value('border-width'), ...value('border').map((v) => v.split(' ')[0]!)];
      expect(value('width').every((v) => SIZES.has(v)) && value('width').length > 0, `${key}: width ${value('width').join()}`).toBe(true);
      expect(value('height'), key).toEqual(value('width'));
      expect(line.length > 0 && line.every((v) => LINES.has(v)), `${key}: line ${line.join()}`).toBe(true);
    }
  });

  it('whatever else turns is a ring drawn by hand or a listed icon', () => {
    expect(strays(decls), `a wait is the ring (${FAMILY}, ${HOME}); the icon of a key that turns while its press works, or a glyph of a set, is listed in TURNING_ICONS with why`).toEqual([]);
    const seen = turning(decls);
    expect(Object.keys(TURNING_ICONS).filter((key) => !seen.has(key)), 'gone, or no longer turning: take it out of TURNING_ICONS').toEqual([]);
    for (const why of Object.values(TURNING_ICONS)) expect(why.length).toBeGreaterThan(20);
    // An arc an SVG draws and a turning arrow beside words have no rule left to turn them.
    const css = (text: string) => scanCss('styles/x.css', text);
    expect(strays(css('.x-arc { animation: spin var(--spin-time) linear infinite; }'))).toEqual(['styles/x.css | .x-arc']);
    expect(strays(css('.x-row.is-busy .x-arrow, .x-key svg { animation-name: spin; }'))).toEqual(['styles/x.css | .x-key svg', 'styles/x.css | .x-row.is-busy .x-arrow']);
    expect(strays(css('@media (prefers-reduced-motion: reduce) { .x-arc { animation: none; } }\n.x-dot { animation: x-pulse 1s infinite; }'))).toEqual([]);
    expect(strays(scanCss(HOME, '.wn-spinner { animation: spin var(--spin-time) linear infinite; }'))).toEqual([]);
  });

  it('where a rule colours every border in its reach, the ring keeps its gap', () => {
    const found = blankets(decls);
    // Today one place does: a card, or a box of it, greyed in place after an Acknowledge.
    expect([...new Set(found.map((b) => `${b.file} | ${b.reach}`))].sort()).toEqual(['styles/thread-ack-stay.css | .org-thread[data-ack-stay]', 'styles/thread-ack-stay.css | [data-ack-stay-box]']);
    const home = decls.filter((d) => d.file === HOME);
    for (const b of found) {
      const answer = answerTo(b.reach);
      const mine = home.filter((d) => d.selectors.includes(answer)).map((d) => [d.prop, d.value]);
      expect(mine, `${b.file} ${b.selector.slice(0, 60)} colours every border: ${HOME} answers it with "${answer}"`).toEqual([['border-color', 'transparent var(--ack-stay-words) var(--ack-stay-words) !important']]);
      expect(weight(answer), `${answer} outweighs ${b.selector.slice(0, 60)}`).toBeGreaterThan(weight(b.selector));
    }
    // The scan itself.
    const css = (text: string) => blankets(scanCss('styles/x.css', text));
    expect(css('.x-card[data-off] *:not(.x-key):not(:where(.btn:disabled *)) { border-color: red !important; }')).toEqual([{ file: 'styles/x.css', selector: '.x-card[data-off] *:not(.x-key):not(:where(.btn:disabled *))', reach: '.x-card[data-off]' }]);
    expect(css('.x-card * { border: 0 !important; }').map((b) => b.reach)).toEqual(['.x-card']);
    expect(css('.x-card .x-row { border-color: red !important; }\n.x-card * { border-color: red; }\n.x-card * { color: red !important; }')).toEqual([]);
    expect(weight('.x-card[data-off] *:not(.x-key):not(:where(.btn:disabled *))')).toBe(3);
    expect(weight('.x-card[data-off] .wn-spinner.wn-spinner')).toBe(4);
  });

  it('whatever turns outside the family slows or stands still under Reduce Motion, and says which', () => {
    const keys = [...turning(decls)].sort();
    expect(keys.length).toBeGreaterThanOrEqual(8);
    const said = keys.map((key) => [key, reducedTurn(decls, key)] as const);
    expect(said.filter(([key, does]) => does !== (key in STILL ? 'still' : 'slow')).map(([key, does]) => `${key}: ${does || 'nothing'}`),
      `under Reduce Motion a turn slows to ${SLOW} in a rule of its own selector, or stands still and is listed in STILL with its still form`).toEqual([]);
    expect(Object.keys(STILL).filter((key) => !keys.includes(key)), 'no longer a turn: take it out of STILL').toEqual([]);
    for (const why of Object.values(STILL)) expect(why.length).toBeGreaterThan(20);
    // The scan itself.
    const css = (text: string) => reducedTurn(scanCss('styles/x.css', text), 'styles/x.css | .x-key svg');
    expect(css('.x-key svg { animation: spin var(--spin-time) linear infinite; }')).toBe('');
    expect(css('@media (prefers-reduced-motion: reduce) { .x-key svg { animation-duration: 2.4s; } }')).toBe('slow');
    expect(css('@media (prefers-reduced-motion: reduce) { .x-key svg, .x-other { animation: none !important; } }')).toBe('still');
    expect(css('@media (prefers-reduced-motion: reduce) { .x-key svg { animation-duration: 1s; } }')).toBe('animation-duration: 1s');
    expect(css('@media (prefers-reduced-motion: reduce) { .x-key { animation: none; } }')).toBe('');
  });

  it('a listed turn stays with the one component that wears it', () => {
    const all = walk(WEB_SRC, ['.ts', '.tsx']).filter((f) => !/\.test\.tsx?$/.test(f)).map((f) => ({ file: rel(f), src: fs.readFileSync(f, 'utf8') }));
    for (const [word, owner] of Object.entries(TURNING_WORN)) {
      const at = new RegExp(`(?<![\\w-])${word}(?![\\w-])`);
      expect(all.filter((s) => at.test(s.src)).map((s) => s.file), `${word} turns for one place (TURNING_ICONS); a new wait is ${FAMILY}`).toEqual([owner]);
    }
    const classesIn = (key: string) => [...key.split(' | ')[1]!.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
    expect(Object.keys(TURNING_ICONS).filter((key) => !classesIn(key).some((c) => c in TURNING_WORN)), 'a listed turn names the class that carries it in TURNING_WORN').toEqual([]);
    expect(Object.keys(TURNING_WORN).filter((word) => !Object.keys(TURNING_ICONS).some((key) => classesIn(key).includes(word))), 'no listed turn has this class any more').toEqual([]);
  });

  it('finds a ring that goes its own way', () => {
    const css = (text: string) => scanCss('styles/x.css', text);
    const first = (text: string, own: string[] = []) => cssBreaks(css(text), new Set(own)).map((m) => m.split(' ').slice(0, 2).join(' '));
    // A rule that draws a turning ring.
    expect(first('.x-ring { width: 9px; height: 9px; border: 2px solid red; border-radius: 50%; animation: spin var(--spin-time) linear infinite; }')).toEqual(['styles/x.css:1 .x-ring']);
    // Round by the pill radius, or by a number as good as round.
    expect(first('.x-ring { border: 2px solid red; border-radius: var(--radius-full); animation: spin var(--spin-time) linear infinite; }')).toEqual(['styles/x.css:1 .x-ring']);
    expect(first('.x-ring { border-width: 2px; border-radius: 9999px; animation-name: spin; }')).toEqual(['styles/x.css:1 .x-ring']);
    // The ring in one rule and its turn in another rule of the same element.
    expect(first('.x-ring { border: 2px solid red; border-radius: 50%; }\n.x-ring.is-busy { animation: spin var(--spin-time) linear infinite; }')).toEqual(['styles/x.css:2 .x-ring.is-busy']);
    expect(first('.x-a, .x-b { border-radius: 50%; animation: spin var(--spin-time) linear infinite; }\n.x-a { border: 2px solid red; }')).toEqual(['styles/x.css:1 .x-a']);
    // A turning icon has no round border: not a ring. Another element's round border is not its own.
    expect(first('.x-icon { animation: spin var(--spin-time) linear infinite; }')).toEqual([]);
    expect(first('.x-dot svg { border: 1px solid red; border-radius: 50%; }\n.x-key.on svg { animation: spin var(--spin-time) linear infinite; }')).toEqual([]);
    expect(first('.x-avatar { border: 1px solid red; border-radius: 50%; }\n.x-avatar .x-icon { animation: spin var(--spin-time) linear infinite; }')).toEqual([]);
    // A round dot that pulses is not a ring either.
    expect(first('.x-dot { border-radius: 50%; border: 1px solid red; animation: x-pulse 1s infinite; }')).toEqual([]);
    // A place's class beside the family's: where it stands is its own, its look is not.
    expect(first('.x-place { margin-top: 3px; position: absolute; top: 50%; }', ['x-place'])).toEqual([]);
    expect(first('.x-place { width: 14px; }', ['x-place'])).toEqual(['styles/x.css:1 .x-place']);
    expect(first('.row .x-place { border-width: 3px; }', ['x-place'])).toEqual(['styles/x.css:1 .row']);
    expect(first('.wn-spinner { height: 9px; }')).toEqual(['styles/x.css:1 .wn-spinner']);
    expect(first('.wn-spinner.x-place { height: 9px; }', ['x-place'])).toEqual(['styles/x.css:1 .wn-spinner.x-place']);
    // A slot around the ring may be sized: the rule's subject is the slot.
    expect(first('.x-place .slot { width: 14px; }', ['x-place'])).toEqual([]);
    // What the family sets and a place may change names the family too.
    expect(first('.x-place { vertical-align: -2px; }', ['x-place'])).toEqual(['styles/x.css:1 .x-place']);
    expect(first('.wn-spinner.x-place { vertical-align: -2px; display: block; }', ['x-place'])).toEqual([]);
    // Under Reduce Motion a place still decides, in a rule that names the family.
    expect(first('@media (prefers-reduced-motion: reduce) { .x-place { animation: none; } }', ['x-place'])).toEqual(['styles/x.css:1 .x-place']);
    expect(first('@media (prefers-reduced-motion: reduce) { .wn-spinner.x-place { animation: none; border-color: red; } }', ['x-place'])).toEqual([]);

    const tsx = [
      '<span className="wn-spinner" />',
      '<span className="wn-spinner wn-spinner-sm x-place" aria-hidden="true" />',
      '<span className={on ? `wn-spinner wn-field-busy ${extra}` : \'wn-spinner wn-field-busy\'} />',
      '<span className="wn-spinner" style={{ marginRight: 4 }} />',
      '<span className="wn-spinner" style={{ width: 14, height: 14 }} />',
      '<span className="spinner" />',
      '<span className="wn-spinner wn-spinner-xl" />',
      '<span className="wn-spinner wn-spinner-sm wn-spinner-lg" />',
      '<span className="wn-spinner-sm" />',
      '<span className={`wn-spinner wn-spinner-sm fv-spin${dirty ? \' fv-dot\' : \'\'}`} />',
      '{/* <span className="spinner" /> in a comment */}',
    ].join('\n');
    const found = classedTags('x.tsx', tsx);
    expect(tagBreaks(found).map((m) => Number(m.split(':')[1]!.split(' ')[0]))).toEqual([5, 6, 7, 8, 9]);
    expect([...companions(found)].sort()).toEqual(['fv-dot', 'fv-spin', 'wn-field-busy', 'x-place']);
  });
});
