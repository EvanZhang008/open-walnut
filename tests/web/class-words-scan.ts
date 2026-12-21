/**
 * What a guard reads when one family class holds a look (a dialog's title, the name of a view in
 * its bar): the class words of a tag, the classes written beside the family class, where an
 * element ends, the element a style rule styles and the parts of a value. Used by
 * dialog-title-guard.test.ts, dialog-head-guard.test.ts and split-bar-guard.test.ts.
 */
import { stripComments } from './source-text-scan';

/** The class words written in the first `className` of an open tag, `${on ? ' x' : ''}` words too. */
export function classWords(open: string): string[] {
  const literal = /className=\{?\s*(`[^`]*`|'[^']*'|"[^"]*")/.exec(open)?.[1] ?? '';
  const words = literal.slice(1, -1).replace(/\$\{[^}]*\}/g, (expr) => ` ${[...expr.matchAll(/['"]([^'"]*)['"]/g)].map((q) => q[1]).join(' ')} `);
  return words.split(/\s+/).filter((c) => /^[A-Za-z][\w-]*$/.test(c));
}

/**
 * The classes written beside `family` on the same tag, anywhere in one file: the words of a
 * template too, before, inside and after its `${on ? ' x' : ''}`.
 */
export function besideIn(src: string, family: string, notALook: readonly string[] = []): string[] {
  return [...stripComments(src).matchAll(/className=\{?\s*(?:`[^`]*`|'[^']*'|"[^"]*")/g)]
    .map((c) => classWords(c[0]))
    .filter((words) => words.includes(family))
    .flatMap((words) => words.filter((w) => w !== family && !notALook.includes(w)));
}

/** The last compound of a selector: the element the rule styles. */
export function subjectOf(selector: string): string {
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

/** The class names a selector, or one compound of it, names. */
export const classesOf = (s: string): string[] => [...s.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]!);

/** The properties that make a text's type. */
export const TYPE_PROPS: ReadonlySet<string> = new Set(['font-size', 'font-weight', 'line-height', 'font']);

/**
 * Where the element that opens at `open` ends, by counting the tags of its name (an arrow's `=>`
 * in an attribute is not a tag's end); -1 when its own tag cannot be read that way.
 */
export function elementEnd(code: string, open: number): number {
  const name = /^<([a-z][\w]*)/.exec(code.slice(open, open + 60))?.[1];
  if (!name) return -1;
  const tag = new RegExp(`<${name}\\b(?:=>|[^<>])*?(/?)>|</${name}>`, 'g');
  tag.lastIndex = open;
  let depth = 0;
  for (let m = tag.exec(code); m; m = tag.exec(code)) {
    if (depth === 0 && m.index !== open) return -1;
    if (m[0].startsWith('</')) depth--;
    else if (m[1] !== '/') depth++;
    if (depth === 0) return m.index + m[0].length;
  }
  return -1;
}

/** Split a value on its top-level spaces (not the ones inside `calc( )` or `var( )`). */
export function valueParts(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of value.trim()) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (/\s/.test(c) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}
