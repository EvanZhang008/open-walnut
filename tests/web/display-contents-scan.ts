/**
 * Where the app says `display: contents`: the style sheets' rules and the styles the modules set
 * themselves, read for tests/web/display-contents-ratchet.test.ts.
 *
 * A rule is named with the at-rules around it (`@media`, `@container`, `@supports`): the same
 * selector declared again inside a query is another rule, and a query is one of the ways a box
 * comes and goes. A style a module sets is named with the whole value it is given, so a value that
 * depends on state (`open ? 'flex' : 'contents'`) is not the same entry as a plain `'contents'`.
 */
import { norm, scanCss } from './css-scan';

/**
 * Every rule of one sheet that declares `display: contents`, as
 * `<file> :: [<at-rule> :: ...]<selectors>`, in the sheet's order. A custom property set to
 * `contents` counts: `display: var(--it)` is the same declaration by another road.
 */
export function contentsRules(file: string, css: string): string[] {
  return scanCss(file, css)
    .filter((d) => (d.prop === 'display' || d.prop.startsWith('--')) && /^contents\b/.test(d.value))
    .map((d) => [file, ...d.atRules, d.selectors.join(', ')].join(' :: '));
}

/**
 * Where a module gives `display` a value: an object style or CSS text (`display: x`), an
 * assignment (`el.style.display = x`), `setProperty('display', x)`. Never a comparison
 * (`cs.display === 'contents'` reads a style, it sets none).
 */
const DISPLAY_SET = /\bdisplay\s*:\s*|\.display\s*=(?!=)\s*|\bsetProperty\(\s*['"`]display['"`]\s*,\s*/g;

/**
 * Every `display` one module sets that can be `contents`, as `<file> :: <the value as written>`,
 * in the module's order: `display: 'contents'`, `display: open ? 'flex' : 'contents'`,
 * `el.style.display = 'contents'`, and CSS text in a string (`display:contents`, named `contents`).
 */
export function contentsInline(file: string, source: string): string[] {
  // Comments blanked, so a style named in a comment never counts.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, lead: string) => lead + ' '.repeat(c.length - lead.length));
  const out: string[] = [];
  for (const m of code.matchAll(DISPLAY_SET)) {
    const from = m.index + m[0].length;
    // CSS text: the bare word.
    if (/^contents(?![\w-])/.test(code.slice(from, from + 9))) { out.push(`${file} :: contents`); continue; }
    // An expression: it runs to the end of its property or statement, the next comma, semicolon
    // or closing bracket outside its own brackets.
    let depth = 0;
    let end = from;
    for (; end < code.length; end++) {
      const ch = code[end]!;
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') { if (depth === 0) break; depth--; }
      else if ((ch === ',' || ch === ';') && depth === 0) break;
    }
    const value = norm(code.slice(from, end));
    if (/['"`]contents['"`]/.test(value)) out.push(`${file} :: ${value}`);
  }
  return out;
}
