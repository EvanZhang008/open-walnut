/**
 * The off key (standard.md, "The button family": a key that cannot be pressed), per rule. Counted per
 * file by ui-standard-scan.ts `countAll()`, held by ui-standard-ratchet.test.ts.
 *
 * 2026-11-29, the user, picking the design card's look changes: a key that cannot be pressed is never
 * translucent. It reads at full strength: its words in --fg-muted (`--btn-off-text`), on the plain
 * key's grey fill (`--btn-off-fill`) where it has a fill, about 4.3:1 where half strength read about
 * 2.2:1. Before, 67 rules in 36 files drew the off state with an opacity of their own (0.3 to 0.75).
 *   - fadedKey: a rule that names an off state (`:disabled`, `[aria-disabled='true']`, a disabled class)
 *     on a key, or on a key that holds what it draws, and fades it (opacity under 1, or an opacity
 *     or grayscale filter); and a `<button>` faded by an inline style.
 *   - mutedKey: a key that can be off and whose words REST at --fg-muted, the off key's grey: its off
 *     state would look like its live one (the card's paging arrows, the composer's +, the box's
 *     mic). A quiet key rests at --fg-secondary, as .btn-ghost and .btn-icon do.
 *   - scopedButton: a rule that draws the bare `button` element inside a scope
 *     (`.cal-item-footer button { border; border-radius }`): the calendar's event dialog drew its
 *     own square keys this way, out of sight of every class-based count.
 * A switch and a box to tick have no words to grey: they fade as on macOS (choice-controls.css), so
 * they are not keys here. A field, a row or a card that is off is not a key either.
 */
import type { Decl } from './css-scan';
import { openingTags, valueEnd } from './jsx-scan';

export const OFF_KEY_KINDS = ['fadedKey', 'mutedKey', 'scopedButton'] as const;
export type OffKeyKind = typeof OFF_KEY_KINDS[number];

/** What a `:not()` or `:has()` names is not the element the rule draws. */
const stripNegations = (selector: string) => selector.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '');

const OFF_STATE = /:disabled\b|\[disabled\]|\[aria-disabled(?:=["']?true["']?)?\]|\[data-disabled(?:=["']?true["']?)?\]|\.(?:is-)?disabled\b|\.[A-Za-z0-9_-]+-disabled\b/;
/** An off state anywhere in the selector (an off fieldset fades its keys too). */
export const namesOffState = (selector: string) => OFF_STATE.test(stripNegations(selector));

/** A rule for a moment or a state of the key, not its rest: under the pointer, focused, pressed or open,
 *  a part drawn in it, or a state of its own that says something (`.is-past`, `[data-status]`). */
const NOT_REST = /:(?:hover|active|focus|focus-visible|focus-within)\b|::|\[aria-|\[data-|\.(?:is|has)-[\w-]+|\.mic-starting/;

/** The compounds of a selector, split at top-level combinators only (`:is(a, b)` stays whole). */
function compoundsOf(selector: string): string[] {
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

/** Named like a key: the family, a control's suffix, the choice controls a person presses. */
const KEY_NAME = /^btn$|-(btn|button|pill|chip|toggle|tab|seg|key)$/;
/** A switch or a box to tick: no words to grey, it fades (choice-controls.css). */
const SWITCH_OR_BOX = /(^|-)(switch|check|checkbox|radio)$/;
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
  return cls.some((x) => keys.has(x) || KEY_NAME.test(x));
}

/** A declaration that makes what it draws translucent. */
export function fades(d: { prop: string; value: string }): boolean {
  const v = d.value.replace(/\s*!important$/, '').trim();
  if (d.prop === 'opacity') return Number.parseFloat(v) < 1;
  if (d.prop === 'filter') return /\b(opacity|grayscale)\(/.test(v);
  return false;
}

/** `.x-btn:disabled { opacity: .5 }`, or a part of an off key faded (`.x-row.is-disabled .x-icon`). */
export function fadesOffKey(selector: string, decls: { prop: string; value: string }[], keys: Set<string>): boolean {
  if (!namesOffState(selector) || !decls.some(fades)) return false;
  const parts = compoundsOf(selector.trim());
  return parts.some((p, i) => (i === parts.length - 1 || namesOffState(p)) && compoundIsKey(p, keys));
}

/** The off key's grey, and the board's copy of it (board-kanban.css --kb-muted). */
const OFF_GREY = /^var\(--(fg-muted|fg-notice|btn-off-text|kb-muted)\)$/;
/** `.x-btn { color: var(--fg-muted) }` on a key that can be off: at rest it reads as its own off state. */
export function restsMuted(selector: string, decls: { prop: string; value: string }[], keys: Set<string>, canBeOff: Set<string>): boolean {
  if (namesOffState(selector) || NOT_REST.test(selector)) return false;
  if (!decls.some((d) => d.prop === 'color' && OFF_GREY.test(d.value.replace(/\s*!important$/, '').trim()))) return false;
  const parts = compoundsOf(selector.trim());
  const last = parts[parts.length - 1] ?? '';
  return compoundIsKey(last, keys) && classesOf(last).some((c) => canBeOff.has(c));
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

/** A `<button>` tag faded by its inline style (`style={{ opacity: off ? 0.5 : 1 }}`). */
export const fadesInline = (tag: string) => /\bstyle=\{\{[^}]*\bopacity\s*:(?!\s*['"]?1\b)/.test(tag);

const WORD = /[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+|\bbtn\b/g;
const TAG_ROLE = /\brole=["'{`]*(button|tab|option|menuitem|menuitemradio|menuitemcheckbox|radio)\b/;
/** The tag can be off: a `disabled` or an `aria-disabled` that is not a plain false. */
const CAN_BE_OFF = /\s(?:disabled|aria-disabled)(?:\s|\/?>|=(?!\{\s*false\s*\}|["']false["']))/;

/**
 * From TSX sources: the classes written on a key (a `<button>`, or an element with a key's role: a menu
 * row, an option, a tab; a `className={name}` read from the `const name = ...` beside it), and those
 * a key can be off with. A class also written on a plain element (a settings row is an `<article>`,
 * and a `<button>` only now and then) names a row or a box, not a key.
 */
export function keyClasses(sources: string[], pressables: Set<string>): { keys: Set<string>; canBeOff: Set<string>; fieldsets: Set<string> } {
  const keys = new Set<string>(pressables);
  const canBeOff = new Set<string>();
  const fieldsets = new Set<string>();
  const plain = new Set<string>();
  for (const src of sources) {
    for (const tag of openingTags(src, 'fieldset')) for (const m of tag.matchAll(WORD)) fieldsets.add(m[0]);
    for (const name of ['button', 'div', 'span', 'li', 'a', 'label', 'article', 'section']) {
      for (const tag of openingTags(src, name)) {
        const at = tag.search(/\bclassName=/);
        if (at < 0) continue;
        const start = at + 'className='.length;
        let value = tag.slice(start, valueEnd(tag, start));
        const ident = /^\{\s*([A-Za-z_$][\w$]*)\s*\}$/.exec(value)?.[1];
        if (ident) value = new RegExp(`(?:const|let)\\s+${ident}\\s*=\\s*([\`'"][^\`'"]*[\`'"])`).exec(src)?.[1] ?? '';
        const words = [...value.replace(/\$\{/g, ' ').matchAll(WORD)].map((m) => m[0]);
        if (name !== 'button' && !TAG_ROLE.test(tag)) { for (const w of words) plain.add(w); continue; }
        for (const w of words) keys.add(w);
        if (CAN_BE_OFF.test(tag)) for (const w of words) canBeOff.add(w);
      }
    }
  }
  for (const c of plain) if (!KEY_NAME.test(c)) keys.delete(c);
  return { keys, canBeOff, fieldsets };
}

/**
 * From the stylesheets: every class a rule names in an off state can be off; and `.x:disabled` names
 * a form control, so x is a key unless the TSX writes it on a field or a fieldset (a list such as
 * `:is(.a .b, .c)` names more than the element: only a plain compound says what it is).
 */
export function offStateClasses(rules: Decl[][], keys: Set<string>, canBeOff: Set<string>, notKeys: Set<string>): void {
  for (const decls of rules) {
    for (const s of decls[0].selectors) {
      for (const part of compoundsOf(s)) {
        if (!namesOffState(part)) continue;
        const cls = classesOf(part).filter((c) => !STATE_CLASS.test(c));
        for (const c of cls) canBeOff.add(c);
        if (/:disabled\b/.test(stripNegations(part)) && !/:(?:is|where)\(/.test(part) && !FIELD_ELEMENT.test(part)) for (const c of cls) if (!notKeys.has(c)) keys.add(c);
      }
    }
  }
}

/** Which off-key kinds a rule breaks. */
export function offKeyBreaks(decls: Decl[], keys: Set<string>, canBeOff: Set<string>): OffKeyKind[] {
  const sels = decls[0].selectors;
  const out: OffKeyKind[] = [];
  if (sels.some((s) => fadesOffKey(s, decls, keys))) out.push('fadedKey');
  if (sels.some((s) => restsMuted(s, decls, keys, canBeOff))) out.push('mutedKey');
  if (sels.some((s) => drawsScopedButton(s, decls))) out.push('scopedButton');
  return out;
}
