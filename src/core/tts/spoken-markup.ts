/**
 * What of a reply is markup with no words to say, in one place: the server's cleaning
 * (spoken-text.ts) and the web's stream reader (web/src/voice/stream-reader.ts, through
 * `@open-walnut/spoken-markup`) both use it, so one reply is read the same way whether it is
 * read whole or as it streams. Pure, no imports.
 *
 *   - a tag is taken whole, its quoted attributes included: a full stop or a `>` inside
 *     `latest="Fixed. A -> B"` never ends it, so a card line is never read in part;
 *   - at the start of a line (the markdown rule for an HTML block), `<style>`, `<script>` and
 *     `<svg>` run to their closing tag, and a block element (a widget: `<div>`, `<table>`,
 *     `<details>`) runs to its own closing tag, nested ones of the same name counted, or to
 *     the next blank line, whichever comes first (markdown ends an HTML block there, and a
 *     widget is written with none). The same tag in the middle of a line is only taken out:
 *     "use a <pre> block" is a sentence about a tag;
 *   - an inline code span is words, never markup: `<div>` in backticks names a tag;
 *   - any other tag (`<b>`, `<p>`, a list and its items, a heading, a card line) is only taken
 *     out: its words stay, since an answer is sometimes written inside one.
 *
 * The cases every reader must agree on are tests/fixtures/spoken-text/cases.json.
 */

/** Elements whose content is never words, whatever it holds. */
export const RAW_ELEMENTS: ReadonlySet<string> = new Set(['style', 'script', 'svg']);
/** Elements that hold a widget, not a sentence: skipped whole. */
export const BLOCK_ELEMENTS: ReadonlySet<string> = new Set([
  'div', 'table', 'section', 'article', 'aside', 'header', 'footer', 'nav', 'main', 'details', 'figure',
  'form', 'iframe', 'canvas', 'pre',
]);

export interface Tag {
  /** Lower case; `!--` for a comment. */
  name: string;
  closing: boolean;
  selfClosing: boolean;
  /** Index just after its `>`. */
  end: number;
}

const TAG_HEAD = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>]|$)/;
/** A tag longer than this is not one (an unbalanced quote, a stray `<word`). */
const MAX_TAG = 4000;

/**
 * The tag that starts at `text[i]` (a `<`): the tag, `'partial'` when the text ends before
 * it does (more may be on its way), or null when it is no tag ("a < b", "<3").
 */
export function tagAt(text: string, i: number): Tag | 'partial' | null {
  if (text.startsWith('<!--', i)) {
    const close = text.indexOf('-->', i + 4);
    return close < 0 ? 'partial' : { name: '!--', closing: false, selfClosing: true, end: close + 3 };
  }
  // "<", "</" or the start of a comment at the very end: not known yet.
  if (text.length - i < 4 && '<!--'.startsWith(text.slice(i))) return 'partial';
  const head = TAG_HEAD.exec(text.slice(i, i + 80));
  if (!head) return text.length - i < 2 || text.slice(i) === '</' ? 'partial' : null;
  const name = head[2]!.toLowerCase();
  // Only an element written as markup (a widget, a drawing) runs over lines outside its quotes:
  // "if a <b and c" on one line and "d > e" on the next is prose.
  const overLines = RAW_ELEMENTS.has(name) || BLOCK_ELEMENTS.has(name);
  let quote = '';
  const stop = Math.min(text.length, i + MAX_TAG);
  for (let j = i + head[0].length; j < stop; j++) {
    const ch = text[j]!;
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return { name, closing: head[1] === '/', selfClosing: text[j - 1] === '/', end: j + 1 };
    else if (ch === '<' || (ch === '\n' && !overLines)) return null;
    // A sentence ends before any `>`: "if x <y then stop. Otherwise" is prose, and a reader of a
    // stream must not hold its words back waiting for the tag to end.
    else if (ch === '\u3002' || (ch === '.' && /\s/.test(text[j + 1] ?? ''))) return null;
  }
  return stop < i + MAX_TAG ? 'partial' : null;
}

/** Where the search for an element's end has got to; kept between calls on a text that grows. */
export interface ElementScan {
  name: string;
  /** How many elements of this name are open (a block; unused for a raw element). */
  depth: number;
  /** The next index to look at. */
  at: number;
}

/** After an opening tag of `name` that ended at `from`. */
export const scanFrom = (name: string, from: number): ElementScan => ({ name, depth: 1, at: from });

/** How far back from the end of the text an unfinished closing tag or blank line may begin. */
function safeEnd(text: string, scan: ElementScan): number {
  // Only the end is looked at: this runs at every part of a text that grows.
  const from = Math.max(0, text.length - 256);
  const trailing = /\n[ \t]*$/.exec(text.slice(from));
  return Math.max(scan.at, Math.min(text.length - (scan.name.length + 3), trailing ? from + trailing.index : text.length));
}

/** A raw element (`<style>`): the index just after its closing tag, or -1 when `text` does not hold it yet. */
export function rawEnd(text: string, scan: ElementScan): number {
  const close = new RegExp(`</${scan.name}\\s*>`, 'gi');
  close.lastIndex = scan.at;
  const found = close.exec(text);
  if (found) return found.index + found[0].length;
  scan.at = safeEnd(text, scan);
  return -1;
}

/** A block element: the index just after its own closing tag or the blank line that ends it, or -1 when `text` does not hold it yet. */
export function blockEnd(text: string, scan: ElementScan): number {
  const next = new RegExp(`</?${scan.name}(?=[\\s/>])|\\n[ \\t]*\\n`, 'gi');
  next.lastIndex = scan.at;
  for (let found = next.exec(text); found; found = next.exec(text)) {
    if (found[0][0] === '\n') return found.index + found[0].length;
    const tag = tagAt(text, found.index);
    if (tag === 'partial') { scan.at = found.index; return -1; }
    if (!tag) continue;
    if (tag.closing) scan.depth--;
    else if (!tag.selfClosing) scan.depth++;
    if (scan.depth <= 0) return tag.end;
    next.lastIndex = tag.end;
    scan.at = tag.end;
  }
  scan.at = safeEnd(text, scan);
  return -1;
}

/**
 * What `tag` opens: an element skipped whole (`raw` or `block`), or nothing (the tag alone is
 * taken out). `lineStart`: only white space stands before it on its line.
 */
export function opens(tag: Tag, lineStart: boolean): 'raw' | 'block' | null {
  if (!lineStart || tag.closing || tag.selfClosing) return null;
  return RAW_ELEMENTS.has(tag.name) ? 'raw' : BLOCK_ELEMENTS.has(tag.name) ? 'block' : null;
}

/** The index just after the inline code span that opens at `text[i]` (a backtick) and closes on the same line; -1 when it does not. */
export function codeSpanEnd(text: string, i: number): number {
  const close = text.indexOf('`', i + 1);
  if (close < 0) return -1;
  const line = text.indexOf('\n', i);
  return line < 0 || close < line ? close + 1 : -1;
}

/**
 * `text` with its markup taken out: each tag a space, each element skipped whole a line break.
 * An element that never ends runs to the end. `widgets: false` keeps what block elements hold
 * (their tags still go): what a reply made of nothing but a widget has inside.
 */
export function withoutMarkup(text: string, widgets = true): string {
  let out = '';
  let i = 0;
  let lineStart = true;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '`') {
      const close = codeSpanEnd(text, i);
      if (close > 0) { out += text.slice(i, close); i = close; lineStart = false; continue; }
    }
    if (c === '<') {
      const tag = tagAt(text, i);
      if (tag && tag !== 'partial') {
        const kind = opens(tag, lineStart);
        if (!kind || (kind === 'block' && !widgets)) { out += ' '; i = tag.end; continue; }
        const scan = scanFrom(tag.name, tag.end);
        const end = kind === 'raw' ? rawEnd(text, scan) : blockEnd(text, scan);
        out += '\n';
        i = end < 0 ? text.length : end;
        lineStart = true;
        continue;
      }
    }
    if (c === '\n') lineStart = true;
    else if (c !== ' ' && c !== '\t') lineStart = false;
    out += c;
    i++;
  }
  return out;
}
