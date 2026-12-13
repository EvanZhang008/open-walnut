/**
 * The off key (standard.md, "The button family": a key that cannot be pressed), per rule. Counted per
 * file by ui-standard-scan.ts `countAll()`, held by ui-standard-ratchet.test.ts.
 *
 * 2026-11-29, the user, picking the design card's look changes: a key that cannot be pressed is never
 * translucent. It reads at full strength: its words in `--btn-off-text`, on the plain key's grey fill
 * (`--btn-off-fill`) where it has a fill, 4.5:1 or more in both themes. Before, 67 rules in 36 files
 * drew the off state with an opacity of their own (0.3 to 0.75).
 *   - fadedKey: a rule that names an off state (`:disabled`, `[aria-disabled='true']`, `[inert]`, a
 *     disabled or `.is-off` class) on a key, a part of one, or a row or group that holds keys, and
 *     fades it (an opacity under 1 in any unit or a variable, a fading filter, words through a
 *     transparent mix); a rule of a state of its own (`.mic-unconfigured`) that fades a key that can
 *     be off and does not leave the off state out; and a key faded by an inline style.
 *   - mutedKey: a key that can be off (a component writes `disabled` or `aria-disabled` on it) and
 *     whose words REST at the off grey: its off state would look like its live one. A quiet key rests
 *     at --fg-secondary, as .btn-ghost and .btn-icon do. And an off rule that greys a key's words
 *     fainter than the off words (`--fg-muted` and the greys under it), which are 4.5:1 or more.
 *   - scopedButton: a rule that draws the bare `button` element inside a scope
 *     (`.cal-item-footer button { border; border-radius }`): the calendar's event dialog drew its
 *     own square keys this way, out of sight of every class-based count.
 *   - offOverridden: a rule that still applies to a key while it is off and beats its off look: a
 *     hover without `:not(:disabled)` that lights it up, a variant or state drawn after the off rule
 *     (a red confirm's words, a recommended option's blue fill), a fill the off rule leaves set.
 * A switch and a box to tick have no words to grey: they fade as on macOS (choice-controls.css), so
 * they are not keys here. A field or a card that is off is not a key either.
 */
import type { Decl } from './css-scan';
import { splitTopLevel } from './css-scan';
import { openingTags, valueEnd } from './jsx-scan';

export const OFF_KEY_KINDS = ['fadedKey', 'mutedKey', 'scopedButton', 'offOverridden'] as const;
export type OffKeyKind = typeof OFF_KEY_KINDS[number];

/** What a `:not()` or `:has()` names is not the element the rule draws. */
const stripNegations = (selector: string) => selector.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '');

const OFF_STATE = /:disabled\b|\[disabled\]|\[inert\]|\[aria-disabled(?:=["']?true["']?)?\]|\[data-disabled(?:=["']?true["']?)?\]|\[data-off=["']?true["']?\]|\.(?:is-)?disabled\b|\.[A-Za-z0-9_-]+-disabled\b|\.is-off\b/;
/** An off state anywhere in the selector (an off fieldset fades its keys too). */
export const namesOffState = (selector: string) => OFF_STATE.test(stripNegations(selector));
/** The selector leaves the off state out (`:not(:disabled)`, `:enabled`), so it never draws an off key. */
const leavesOffOut = (selector: string) =>
  /:enabled\b/.test(selector) || [...selector.matchAll(/:not\(((?:[^()]|\([^()]*\))*)\)/g)].some((m) => OFF_STATE.test(m[1]));

/** A rule for a moment or a state of the key, not its rest: under the pointer, focused, pressed or open,
 *  a part drawn in it, or a state of its own that says something (`.is-past`, `[data-status]`). */
const NOT_REST = /:(?:hover|active|focus|focus-visible|focus-within)\b|::|\[aria-|\[data-|\.(?:is|has)-[\w-]+|\.mic-starting/;

/** The compounds of a selector, split at top-level combinators only (`:is(a, b)` stays whole). */
export function compoundsOf(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let at = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(c)) { if (i > at) out.push(selector.slice(at, i)); at = i + 1; }
  }
  if (at < selector.length) out.push(selector.slice(at));
  return out.filter((c) => c.trim());
}

/** The classes a compound names, those its `:is()` / `:where()` list included. */
const classesOf = (compound: string) => [...stripNegations(compound).replace(/\[[^\]]*\]/g, '').matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);

/** Named like a key: the family, a control's suffix, the choice controls a person presses, a menu's
 *  item or option, a link, a row a person presses. */
const KEY_NAME = /^btn$|-(btn|button|pill|chip|toggle|tab|seg|key|item|link|row|option|opt)$/;
/** A row or a group of rows: off as a whole, it holds keys, and an opacity on it fades them all
 *  (a child cannot undo its container's opacity). */
const HOLDER_NAME = /-(row|rows|group|section)$/;
/** A switch or a box to tick: no words to grey, it fades (choice-controls.css). */
const SWITCH_OR_BOX = /(^|-)(switch|check|checkbox|radio)(-input)?$/;
const FIELD_ELEMENT = /(?:^|[^\w.-])(input|textarea|select|fieldset)(?![\w-])/;
const STATE_CLASS = /^(is-|has-)|^disabled$|-disabled$/;
const KEY_ROLE = /\[role=["']?(?:button|menuitem|menuitemradio|menuitemcheckbox|tab|option)\b/;

/**
 * One compound draws a key: a `<button>`, an element with a key's role, a class written on one
 * (`keys`), or a class named like a key. A switch, a box to tick and a field are not.
 */
export function compoundIsKey(compound: string, keys: Set<string>): boolean {
  const c = stripNegations(compound);
  if (FIELD_ELEMENT.test(c)) return false;
  const cls = classesOf(c).filter((x) => !STATE_CLASS.test(x));
  if (cls.some((x) => SWITCH_OR_BOX.test(x))) return false;
  if (/(?:^|[^\w.-])button(?![\w-])/.test(c) || KEY_ROLE.test(c)) return true;
  return cls.some((x) => keys.has(x) || KEY_NAME.test(x) || HOLDER_NAME.test(x));
}

/** An opacity under 1 in any unit; a variable or a sum could be anything, so it counts. */
function opacityFades(value: string): boolean {
  const v = value.trim();
  if (/^(1|1\.0+|100%|inherit|initial|unset|revert)$/.test(v)) return false;
  const n = /^(-?[\d.]+)(%?)$/.exec(v);
  if (!n) return true;
  return Number.parseFloat(n[1]) / (n[2] ? 100 : 1) < 1;
}
/** A colour that lets what is under it through: a mix toward transparent, an alpha under 1. */
function seeThrough(value: string): boolean {
  if (/color-mix\(.*\btransparent\b/.test(value)) return true;
  const alpha = /(?:rgba|hsla)\([^)]*,\s*([\d.]+%?)\s*\)|\/\s*([\d.]+%?)\s*\)/.exec(value);
  if (alpha) { const a = alpha[1] ?? alpha[2]; return Number.parseFloat(a) / (a.endsWith('%') ? 100 : 1) < 1; }
  const hex = /#[0-9a-f]{6}([0-9a-f]{2})\b/i.exec(value);
  return !!hex && Number.parseInt(hex[1], 16) < 255;
}
/** A declaration that makes what it draws translucent: an opacity, a fading filter, words seen through. */
export function fades(d: { prop: string; value: string }): boolean {
  const v = d.value.replace(/\s*!important$/, '').trim();
  if (d.prop === 'opacity') return opacityFades(v);
  if (d.prop === 'filter') return /\b(opacity|grayscale|saturate|brightness|contrast|sepia|invert)\(/.test(v);
  if (d.prop === 'color') return seeThrough(v);
  return false;
}

/** `.x-btn:disabled { opacity: .5 }`, a part of an off key faded (`.x-row.is-disabled .x-icon`), an off row faded. */
export function fadesOffKey(selector: string, decls: { prop: string; value: string }[], keys: Set<string>): boolean {
  if (!namesOffState(selector) || !decls.some(fades)) return false;
  const parts = compoundsOf(selector.trim());
  // Only switches and boxes to tick inside an off row: their own fade, as on macOS.
  const lastClasses = classesOf(stripNegations(parts[parts.length - 1] ?? '')).filter((c) => !STATE_CLASS.test(c));
  if (lastClasses.length && lastClasses.every((c) => SWITCH_OR_BOX.test(c))) return false;
  return parts.some((p, i) => (i === parts.length - 1 || namesOffState(p)) && compoundIsKey(p, keys));
}

/** The off key's grey, the board's copy of it (board-kanban.css --kb-muted), and the greys quieter still. */
const OFF_GREY = /var\(--(fg-muted|fg-notice|fg-tertiary|btn-off-text|kb-muted)\)/;
/** `.x-btn { color: var(--fg-muted) }` on a key that can be off: at rest it reads as its own off state. */
export function restsMuted(selector: string, decls: { prop: string; value: string }[], keys: Set<string>, canBeOff: Set<string>): boolean {
  if (namesOffState(selector) || NOT_REST.test(selector)) return false;
  if (!decls.some((d) => d.prop === 'color' && OFF_GREY.test(d.value))) return false;
  const parts = compoundsOf(selector.trim());
  const last = parts[parts.length - 1] ?? '';
  return compoundIsKey(last, keys) && classesOf(last).some((c) => canBeOff.has(c));
}

/** The greys under the off words: an off key in one of them reads under 4.5:1. */
const FAINT_GREY = /var\(--(fg-muted|fg-notice|fg-tertiary|kb-muted)\)/;
/** `.x-link:disabled { color: var(--fg-muted) }`: an off key fainter than the off words. */
export function offWordsFaint(selector: string, decls: { prop: string; value: string }[], keys: Set<string>): boolean {
  if (!namesOffState(selector) || leavesOffOut(selector)) return false;
  // `var(--btn-off-text, var(--fg-muted))`: a plugin's fallback for an older Walnut, not its look.
  if (!decls.some((d) => d.prop === 'color' && !/^var\(--btn-off-text\b/.test(d.value) && FAINT_GREY.test(d.value))) return false;
  const parts = compoundsOf(selector.trim());
  return parts.some((p, i) => (i === parts.length - 1 || namesOffState(p)) && compoundIsKey(p, keys));
}

/** What draws a key: its fill, edge, corner, size and words. */
const KEY_LOOK = /^(background|background-color|border|border-color|border-width|border-style|border-radius|padding|padding-inline|padding-block|font-size|font-weight|min-height|height|color|box-shadow)$/;
/** `.scope button { border-radius; background }`: a scope drawing the bare `<button>` element. */
export function drawsScopedButton(selector: string, decls: { prop: string }[]): boolean {
  const parts = compoundsOf(selector.trim());
  if (parts.length < 2) return false; // the bare element everywhere is the reset, not a second look
  if (namesOffState(selector)) return false; // its off state is the off key's look (fadedKey's)
  const last = stripNegations(parts[parts.length - 1]).replace(/\[[^\]]*\]/g, '').replace(/::?[A-Za-z-]+(\((?:[^()]|\([^()]*\))*\))?/g, '');
  return last === 'button' && decls.some((d) => KEY_LOOK.test(d.prop));
}

/** The body of a tag's `style={{ ... }}`, its own braces counted (a `${...}` in a template inside). */
function inlineStyle(tag: string): string | null {
  const at = tag.search(/\bstyle=\{\{/);
  if (at < 0) return null;
  let depth = 0;
  for (let i = at + 'style='.length; i < tag.length; i++) {
    if (tag[i] === '{') depth++;
    else if (tag[i] === '}' && --depth === 0) return tag.slice(at + 'style={{'.length, i - 1);
  }
  return tag.slice(at + 'style={{'.length);
}
/** A key's tag faded by its inline style (`style={{ ...base, opacity: off ? 0.5 : 1 }}`). */
export function fadesInline(tag: string): boolean {
  const body = inlineStyle(tag);
  if (body === null) return false;
  return [...body.matchAll(/\bopacity\s*:\s*([^,}]+)/g)].some((m) => !/^['"]?1['"]?$/.test(m[1].trim()));
}

const WORD = /[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+|\bbtn\b/g;
const TAG_ROLE = /\brole=["'{`]*(button|tab|option|menuitem|menuitemradio|menuitemcheckbox|radio)\b/;
/** The tags a person presses in one TSX source: every `<button>`, and an element with a key's role. */
export function keyTags(src: string): string[] {
  return [
    ...openingTags(src, 'button'),
    ...['div', 'span', 'li', 'a', 'label'].flatMap((name) => openingTags(src, name).filter((tag) => TAG_ROLE.test(tag))),
  ];
}
/** The expression a tag gives an attribute (`disabled={busy}` gives `busy`); `true` for a bare one. */
function attrExpr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}(?=[\\s=/>])(=)?`).exec(tag);
  if (!m) return null;
  if (!m[1]) return 'true';
  const start = m.index + m[0].length;
  return tag.slice(start, valueEnd(tag, start)).replace(/^\{|\}$/g, '').trim();
}
/**
 * The tag can be off: a `disabled` or an `aria-disabled` that is not a plain false. A key turned off
 * only while it works (`disabled={busy}` beside `aria-busy={busy || undefined}`) is busy, not off.
 */
function canBeOffTag(tag: string): boolean {
  const busy = attrExpr(tag, 'aria-busy');
  return ['disabled', 'aria-disabled'].some((name) => {
    const e = attrExpr(tag, name);
    if (e === null || /^(false|["']false["'])$/.test(e)) return false;
    return !(busy && busy.startsWith(e));
  });
}
/** The words of a `className`, a `className={name}` read from the `const name = ...` beside it (a
 *  string, a template, or a list joined with spaces). */
function classWords(tag: string, src: string): string[] {
  const at = tag.search(/\bclassName=/);
  if (at < 0) return [];
  const start = at + 'className='.length;
  let value = tag.slice(start, valueEnd(tag, start));
  const ident = /^\{\s*([A-Za-z_$][\w$]*)\s*\}$/.exec(value)?.[1];
  if (ident) value = new RegExp(`(?:const|let)\\s+${ident}\\s*=\\s*([\`'"][^\`'"]*[\`'"]|\\[[^\\]]*\\])`).exec(src)?.[1] ?? '';
  return [...value.replace(/\$\{/g, ' ').matchAll(WORD)].map((m) => m[0]);
}

/** A key's words while it works: `{saving ? 'Saving…' : 'Save'}`, an -ing word ending in an ellipsis. */
const BUSY_WORDS = /\{\s*((?:[^{}?]|\?\.)+?)\s*\?(?!\.)\s*(['"`])([A-Z][a-z]+ing\b[^'"`]*?(?:…|\.\.\.|\\u2026))\2/;
/**
 * The keys a page builds by hand (the browser extension's pages, no JSX) that are turned off while they
 * wait for their answer (`key.disabled = true`) without saying so to the page (`aria-busy` within the next
 * three lines) or in their words (a `textContent` there too: "Filling…"): off meanwhile, they would read as
 * off, not busy, and say nothing of what they do. A call to busy.ts (`setBusy`, `whileBusy`) beside the line
 * counts: it sets all three. The line numbers.
 */
export function busyKeysUnmarked(src: string): number[] {
  const lines = src.split('\n');
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (!/\.disabled\s*=\s*(?:true|on|busy)\b/.test(line)) return;
    const near = lines.slice(i, i + 4);
    // The extension's one busy helper (busy.ts) sets all three; a call to it beside the line says so.
    if (lines.slice(Math.max(0, i - 3), i + 4).some((l) => /\b(?:setBusy|whileBusy)\(/.test(l))) return;
    if (!near.some((l) => l.includes('aria-busy')) || !near.some((l) => l.includes('textContent'))) out.push(i + 1);
  });
  return out;
}
/**
 * The family keys (`<button className="btn ...">`) whose words say they are at work and that do not say
 * so to the page (no `aria-busy`): off while they work, they read as off, not busy (2026-11-29 review:
 * Build it read "Starting..." in the off grey, Create vault "Creating…"). Each as `line: condition`.
 */
export function busyWordsUnmarked(src: string): { line: number; when: string; words: string }[] {
  const out: { line: number; when: string; words: string }[] = [];
  for (const m of src.matchAll(/<button\b/g)) {
    const tag = openingTags(src.slice(m.index!), 'button')[0] ?? '';
    if (!/\bclassName=(?:"btn[\s"]|\{`btn[\s`$]|\{['"]btn[\s'"])/.test(tag)) continue;
    const end = src.indexOf('</button>', m.index! + tag.length);
    if (end < 0) continue;
    const children = src.slice(m.index! + tag.length, end);
    if (/<button\b/.test(children)) continue;
    const busy = BUSY_WORDS.exec(children);
    if (!busy || /\saria-busy=/.test(tag)) continue;
    out.push({ line: src.slice(0, m.index!).split('\n').length, when: busy[1]!.trim(), words: busy[3]! });
  }
  return out;
}

/**
 * From TSX sources: the classes written on a key (a `<button>`, or an element with a key's role: a menu
 * row, an option, a tab), and those a key can be off with: only a component that really writes
 * `disabled` or `aria-disabled` on it says a key can be off. A class also written on a plain element
 * (a settings row is an `<article>`, and a `<button>` only now and then) names a row or a box, not a
 * key, unless it is named like one.
 */
export function keyClasses(sources: string[], pressables: Set<string>): { keys: Set<string>; canBeOff: Set<string>; fieldsets: Set<string>; together: Map<string, Set<string>> } {
  const keys = new Set<string>(pressables);
  const canBeOff = new Set<string>();
  /** The classes written together on one key (`btn mic-btn mic-unconfigured`): an off rule on one is the off look of all. */
  const together = new Map<string, Set<string>>();
  const fieldsets = new Set<string>();
  const plain = new Set<string>();
  for (const src of sources) {
    for (const tag of openingTags(src, 'fieldset')) for (const m of tag.matchAll(WORD)) fieldsets.add(m[0]);
    for (const name of ['div', 'span', 'li', 'a', 'label', 'article', 'section']) {
      for (const tag of openingTags(src, name)) if (!TAG_ROLE.test(tag)) for (const w of classWords(tag, src)) plain.add(w);
    }
    for (const tag of keyTags(src)) {
      const words = classWords(tag, src);
      for (const w of words) { keys.add(w); together.set(w, new Set([...(together.get(w) ?? []), ...words])); }
      if (canBeOffTag(tag)) for (const w of words) canBeOff.add(w);
    }
  }
  for (const c of plain) if (!KEY_NAME.test(c)) keys.delete(c);
  return { keys, canBeOff, fieldsets, together };
}

/**
 * From the stylesheets: `.x:disabled` or `.x[aria-disabled]` names a control a person presses, so x is
 * a key unless the TSX writes it on a field or a fieldset (a list such as `:is(.a .b, .c)` names more
 * than the element: only a plain compound says what it is). An off rule alone never says a key can be
 * off: a rule nothing uses (a second `.task-group-header:disabled` for a header no code turns off)
 * proves nothing.
 */
export function offStateClasses(rules: Decl[][], keys: Set<string>, notKeys: Set<string>): void {
  for (const decls of rules) {
    for (const s of decls[0].selectors) {
      for (const part of compoundsOf(s)) {
        const p = stripNegations(part);
        if (!/:disabled\b|\[aria-disabled/.test(p) || /:(?:is|where)\(/.test(part) || FIELD_ELEMENT.test(part)) continue;
        for (const c of classesOf(part).filter((x) => !STATE_CLASS.test(x))) if (!notKeys.has(c)) keys.add(c);
      }
    }
  }
}

/** Which off-key kinds a rule breaks on its own. */
export function offKeyBreaks(decls: Decl[], keys: Set<string>, canBeOff: Set<string>): OffKeyKind[] {
  const sels = decls[0].selectors;
  const out: OffKeyKind[] = [];
  if (sels.some((s) => fadesOffKey(s, decls, keys))) out.push('fadedKey');
  if (sels.some((s) => restsMuted(s, decls, keys, canBeOff) || offWordsFaint(s, decls, keys))) out.push('mutedKey');
  if (sels.some((s) => drawsScopedButton(s, decls))) out.push('scopedButton');
  return out;
}

/** CSS specificity of one selector, `:is()` / `:not()` / `:has()` as their heaviest argument, `:where()` as none. */
export function specificity(selector: string): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  let s = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, ' ');
  s = s.replace(/:(?:is|not|has|matches)\(((?:[^()]|\([^()]*\))*)\)/g, (_m, inner: string) => {
    const best = splitTopLevel(inner).map(specificity).sort(compareSpec).pop() ?? [0, 0, 0];
    out[0] += best[0]; out[1] += best[1]; out[2] += best[2];
    return ' ';
  });
  s = s.replace(/:[\w-]+\((?:[^()]|\([^()]*\))*\)/g, () => { out[1]++; return ' '; });
  out[0] += (s.match(/#[\w-]+/g) ?? []).length;
  out[1] += (s.match(/\.[\w-]+/g) ?? []).length + (s.match(/\[[^\]]*\]/g) ?? []).length + (s.match(/(?<!:):(?!:)[\w-]+/g) ?? []).length;
  out[2] += (s.match(/::[\w-]+/g) ?? []).length;
  const bare = s.replace(/\[[^\]]*\]/g, ' ').replace(/[#.][\w-]+/g, ' ').replace(/::?[\w-]+/g, ' ');
  out[2] += (bare.match(/(?:^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length;
  return out;
}
const compareSpec = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

const OVER_LOOK = /^(color|background|background-color|border|border-color|box-shadow|opacity|filter)$/;
const sameLook = (a: string, b: string) => a === b || (/^background/.test(a) && /^background/.test(b)) || (/^border/.test(a) && /^border/.test(b));
/** A fill or an edge in a colour of its own (the accent, the red, a literal), not a grey or a surface. */
const COLOURED = /accent|error|danger|success|warning|primary|--kb-(red|green|amber|violet)|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i;
const SURFACE = /^(transparent|none|inherit|initial|unset|currentcolor|0)$|var\(--(bg|card|btn-fill|btn-off|page|surface|input|choice-track|border)/i;
/** The family's own sheet loads first: a rule elsewhere of the same weight comes after its off rule. */
const FAMILY_SHEET = /(^|\/)styles\/buttons\.css$/;

export interface OffOverride { file: string; line: number; selector: string; why: string }
type Placed = Decl & { selector: string; spec: [number, number, number]; important: boolean; scope: string };

/** `o` wins over `v` for the element both draw: importance, then weight, then order. */
function beats(o: Placed, v: Placed): boolean {
  if (o.important !== v.important) return o.important;
  const c = compareSpec(o.spec, v.spec);
  if (c !== 0) return c > 0;
  if (o.file === v.file) return o.line > v.line;
  return !FAMILY_SHEET.test(o.file);
}

/**
 * The rules that still draw a key while it is off and beat its off look (offOverridden), and those that
 * fade it from a state of their own (fadedKey): across every sheet, per key class a component can turn
 * off. A rule that leaves the off state out (`:not(:disabled)`) or says the key is busy is fine.
 */
export function offOverrides(sheets: Decl[][], keys: Set<string>, canBeOff: Set<string>, together: Map<string, Set<string>> = new Map()): { kind: OffKeyKind; hit: OffOverride }[] {
  const offBy = new Map<string, Placed[]>();
  const live: { own: string[]; names: string[]; d: Placed }[] = [];
  const fadedLive: Placed[] = [];
  for (const decls of sheets) {
    for (const d of decls) {
      if (!OVER_LOOK.test(d.prop)) continue;
      for (const selector of d.selectors) {
        const parts = compoundsOf(selector.trim());
        const last = stripNegations(parts[parts.length - 1] ?? '');
        if (classesOf(last).some((c) => SWITCH_OR_BOX.test(c))) continue; // a switch fades, as on macOS
        if (last.includes('::')) continue; // a part drawn beside the key (a ring, a dot), not the key
        // The element's names: its classes, and `button` when the rule names the element.
        const names = [...classesOf(last), ...(/(?:^|[^\w.-])button(?![\w-])/.test(last) ? ['button'] : [])];
        const scope = parts.slice(0, -1).join(' ').replace(/\s+/g, ' ').trim();
        const placed: Placed = { ...d, selector, spec: specificity(selector), important: /!important$/.test(d.value), scope };
        if (namesOffState(selector)) { for (const n of names) offBy.set(n, [...(offBy.get(n) ?? []), placed]); continue; }
        // A bare `<button>` can be off; a class only when a component turns it off.
        const ks = names.filter((c) => c === 'button' || (canBeOff.has(c) && (keys.has(c) || KEY_NAME.test(c))));
        // Busy (aria-busy) and the keyboard's place (:focus, a menu's .focused row) are not the rest look.
        if (!ks.length || /\[aria-busy|:focus|\.focused\b/.test(selector)) continue;
        if (leavesOffOut(selector)) {
          // A key that takes a click, faded by a state of its own: it reads fainter than its off look
          // (2026-11-29 review: the Calendar's live "set up dictation" mic at 0.55, 2.8:1, beside the off
          // one at 6:1). An opacity of 0 hides it until the pointer comes: not a faded look.
          if (fades(d) && !/:(hover|active)\b/.test(selector) && !/^0(\.0+)?%?$/.test(d.value.replace(/\s*!important$/, '').trim())) fadedLive.push(placed);
          continue;
        }
        // The off rules that draw this key: on its own classes, on a class written beside them, on the element.
        live.push({ own: names, names: [...new Set([...names, ...ks.flatMap((k) => [...(together.get(k) ?? [])])])], d: placed });
      }
    }
  }
  const out: { kind: OffKeyKind; hit: OffOverride }[] = [];
  const seen = new Set<string>();
  const hit = (kind: OffKeyKind, d: Placed, why: string) => {
    const id = `${kind}|${d.file}|${d.selector}`;
    if (!seen.has(id)) { seen.add(id); out.push({ kind, hit: { file: d.file, line: d.line, selector: d.selector, why } }); }
  };
  for (const d of fadedLive) hit('fadedKey', d, 'fades a key that takes a click, so it reads fainter than its off look');
  for (const { own, names, d } of live) {
    // A bare `button`'s off rule draws it only in the same scope (`.session-usage-dialog button:disabled`).
    const offs = [...new Set(names.flatMap((n) => (offBy.get(n) ?? []).filter((o) => n !== 'button' || o.scope === d.scope)))];
    if (!offs.length) continue; // a key with no off look of its own: nothing to beat
    // A state every off rule leaves out on purpose (`:disabled:not(.nfc-picked)`: the answer picked stays readable).
    const keptOut = offs.map((o) => new Set([...o.selector.matchAll(/:not\(\.([\w-]+)\)/g)].map((m) => m[1])));
    if (keptOut.every((k) => own.some((n) => k.has(n)))) continue;
    if (offs.some((o) => sameLook(o.prop, d.prop) && beats(o, d))) continue;
    const pointer = /:(hover|active)\b/.test(d.selector);
    const value = d.value.replace(/\s*!important$/, '');
    // An opacity of 0 hides a key until the pointer reveals it: not a faded look.
    if (d.prop === 'opacity' || d.prop === 'filter') { if (fades(d) && !/^0(\.0+)?%?$/.test(value.trim())) hit('fadedKey', d, 'fades a key that can be off, in its off state too'); continue; }
    if (d.prop === 'color') {
      if (offs.some((o) => o.prop === 'color')) hit('offOverridden', d, 'its colour wins over the off words');
      else if (pointer) hit('offOverridden', d, 'colours an off key under the pointer');
      continue;
    }
    if (pointer && !/^(transparent|none|inherit|initial|unset)$/.test(value.trim())) hit('offOverridden', d, 'lights an off key up under the pointer');
    else if (!pointer && COLOURED.test(value) && !SURFACE.test(value.trim())) hit('offOverridden', d, 'leaves its coloured fill or edge on an off key');
  }
  return out;
}
