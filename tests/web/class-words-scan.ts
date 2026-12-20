/**
 * What a guard reads when one family class holds a look (a dialog's title, the name of a view in
 * its bar): the class words of a tag, the classes written beside the family class, and the
 * element a style rule styles. Used by dialog-title-guard.test.ts and split-bar-guard.test.ts.
 */
import { stripComments } from './source-text-scan';

/** The class words written in the first `className` of an open tag, `${on ? ' x' : ''}` words too. */
export function classWords(open: string): string[] {
  const literal = /className=\{?\s*(`[^`]*`|'[^']*'|"[^"]*")/.exec(open)?.[1] ?? '';
  const words = literal.slice(1, -1).replace(/\$\{[^}]*\}/g, (expr) => ` ${[...expr.matchAll(/['"]([^'"]*)['"]/g)].map((q) => q[1]).join(' ')} `);
  return words.split(/\s+/).filter((c) => /^[A-Za-z][\w-]*$/.test(c));
}

/** The classes written beside `family` on the same tag, anywhere in one file. */
export function besideIn(src: string, family: string, notALook: readonly string[] = []): string[] {
  return [...stripComments(src).matchAll(/className=\{?\s*[`'"]([^`'"]*)[`'"]/g)]
    .map((c) => c[1]!.replace(/\$\{[^}]*\}?/g, ' ').split(/\s+/)) // a template's value, cut at its first quote or whole
    .filter((words) => words.includes(family))
    .flatMap((words) => words.filter((w) => w !== family && !notALook.includes(w) && /^[A-Za-z][\w-]*$/.test(w)));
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
