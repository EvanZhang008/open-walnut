/**
 * Reading JSX opening tags without a parser, for the UI guards (ui-standard-scan.ts, ui-off-key-scan.ts):
 * a tag's attribute values (strings and balanced `{...}`) are skipped whole, so a `>` inside one
 * (`onClick={() => a > b}`) never ends the tag.
 */

/** The end of the JSX value that starts at `i` (a quoted string or a balanced `{...}`), exclusive. */
export function valueEnd(src: string, i: number): number {
  let depth = 0;
  let quote = '';
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) { quote = ''; if (depth === 0) return i + 1; } continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return i;
}

/** The opening tags of every `<name` element in a TSX source (strings and `{...}` values skipped whole). */
export function openingTags(src: string, name: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
    let i = m.index! + name.length + 1;
    while (i < src.length && src[i] !== '>') {
      i = src[i] === '"' || src[i] === "'" || src[i] === '{' ? valueEnd(src, i) : i + 1;
    }
    out.push(src.slice(m.index!, i + 1));
  }
  return out;
}
