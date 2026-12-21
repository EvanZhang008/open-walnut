/**
 * Reading JSX opening tags without a parser, for the UI guards (ui-standard-scan.ts, ui-off-key-scan.ts):
 * a tag's attribute values (strings and balanced `{...}`) are skipped whole, so a `>` inside one
 * (`onClick={() => a > b}`) never ends the tag.
 *
 * `comments`: also skip comments between and inside the props, so an apostrophe in
 * `// The task's title` never opens a string (2026-12-19: one did, and the textarea's tag read on
 * to the end of the file). The guards that read props pass it. The UI standard ratchet still reads
 * without it: with it, that ratchet finds field rules in styles/globals.css its baseline does not
 * hold yet (fv-search-input, fmp-breadcrumb-input and cal-event-form-title are fields it misses
 * today; six span and div classes it counts are not fields), which is its own change to make.
 */

/** Just past a `//` or `/* *\/` comment that starts at `i`; `i` itself when none starts there. */
function commentEnd(src: string, i: number): number {
  if (src[i] !== '/') return i;
  if (src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); return e < 0 ? src.length : e + 2; }
  if (src[i + 1] === '/') { const e = src.indexOf('\n', i + 2); return e < 0 ? src.length : e; }
  return i;
}

/** The end of the JSX value that starts at `i` (a quoted string or a balanced `{...}`), exclusive. */
export function valueEnd(src: string, i: number, comments = false): number {
  let depth = 0;
  let quote = '';
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) { quote = ''; if (depth === 0) return i + 1; } continue; }
    // A comment in an expression (`{/* why */ x}`, a `// why` line) may hold a quote of its own. A `//`
    // only after a space or an opening bracket: `https://` in JSX text is no comment.
    if (comments && depth > 0 && c === '/' && (src[i + 1] === '*' || (src[i + 1] === '/' && /[\s{(,]/.test(src[i - 1] ?? ' ')))) {
      i = commentEnd(src, i) - 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return i;
}

/** The index of the `>` that ends the opening tag whose props start at `i`. */
export function openingTagEnd(src: string, i: number, comments = false): number {
  while (i < src.length && src[i] !== '>') {
    const skip = comments ? commentEnd(src, i) : i;
    if (skip !== i) { i = skip; continue; }
    i = src[i] === '"' || src[i] === "'" || src[i] === '{' ? valueEnd(src, i, comments) : i + 1;
  }
  return i;
}

/** The opening tags of every `<name` element in a TSX source (strings and `{...}` values skipped whole). */
export function openingTags(src: string, name: string, comments = false): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
    out.push(src.slice(m.index!, openingTagEnd(src, m.index! + name.length + 1, comments) + 1));
  }
  return out;
}

/** A tag's own spread (`{...rest}`), which may bring a class or a handler: not one inside a prop's value. */
export function hasSpread(tag: string): boolean {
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

/**
 * A tag's own props, name to raw value (`"a"`, `{expr}`, '' for a bare prop), comments skipped. Only
 * the tag's own: a `key={...}` inside its `fallback={<X key={...} />}` is the fallback's, not the tag's.
 */
export function topLevelProps(tag: string): Map<string, string> {
  const props = new Map<string, string>();
  let i = tag.search(/[\s/>]/);
  while (i >= 0 && i < tag.length) {
    const skip = commentEnd(tag, i);
    if (skip !== i) { i = skip; continue; }
    if (tag[i] === '{') { i = valueEnd(tag, i, true); continue; } // a spread, {...rest}
    const name = /^[A-Za-z_][\w:.-]*/.exec(tag.slice(i, i + 80));
    if (!name) { i++; continue; }
    let j = i + name[0].length;
    while (/\s/.test(tag[j] ?? '')) j++;
    if (tag[j] !== '=') { props.set(name[0], ''); i += name[0].length; continue; }
    j++;
    while (/\s/.test(tag[j] ?? '')) j++;
    const end = tag[j] === '"' || tag[j] === "'" || tag[j] === '{' ? valueEnd(tag, j, true) : j;
    props.set(name[0], tag.slice(j, end));
    i = Math.max(end, j + 1);
  }
  return props;
}

/** A `{...}` value that reads something: not a literal such as `{true}`, `{1}`, `{'a'}` or `` {`a`} ``. */
export function boundExpression(value: string | undefined): boolean {
  const m = /^\{([\s\S]*)\}$/.exec(value ?? '');
  const e = m?.[1].trim() ?? '';
  return !!e && !/^(?:true|false|null|undefined|-?\d[\w.]*|(['"])(?:\\.|(?!\1)[^\\])*\1|`[^`$]*`)$/.test(e);
}
