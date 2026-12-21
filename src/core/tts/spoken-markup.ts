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
 *     out: its words stay, since an answer is sometimes written inside one;
 *   - what only looks like a tag takes no words with it: a `<` in prose never reaches a `>`
 *     on a later line (only a widget's tag that begins its line, or whose next line is an
 *     indented attribute, runs over lines, and none over a blank line); a name that is no
 *     element of HTML is a word between angle brackets (`<branch>`, `<your-token>`, `<Enter>`,
 *     `<y and z>`) unless it is written like markup: with an attribute, closing itself, alone
 *     on its line (`<thinking>` above the lines it wraps) or right after another tag (the
 *     `<text>` of `<g><text>`); and a type or a comparison written right after a name
 *     (`Option<String>`, `List<int>`, `Box<a>`, `a<b`) is words;
 *   - front matter at the very top (`---`, lines YAML is written in, the first a `key: value`
 *     with a lower case key, `---`) is not the answer; a sentence between two dividers is, and
 *     so is front matter with nothing that can be said below it (spoken-text.ts `spokenPart`).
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

/**
 * The other elements of HTML. A name that is none of them (nor a raw or block element, nor one
 * of Walnut's own, `walnut-...`) is a word someone wrote between angle brackets: `<branch>`,
 * `<your-token>`, `<Enter>`, `<T>`. `object` is left out: it is written with attributes, which
 * make any name markup, and `Array<object>` is a type. The last two lines are the parts of a
 * drawing and of a formula that nobody writes as a placeholder; `text`, `path`, `line`, `use`
 * and `ms` are left out because people do ("wait <ms> milliseconds").
 */
const TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'a', 'abbr', 'address', 'area', 'audio', 'b', 'base', 'bdi', 'bdo', 'big', 'blockquote', 'body', 'br', 'button',
  'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'del', 'dfn', 'dialog', 'dl', 'dt',
  'em', 'embed', 'fieldset', 'figcaption', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hgroup', 'hr', 'html',
  'i', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'map', 'mark', 'math', 'menu', 'meta', 'meter',
  'noscript', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture', 'progress', 'q', 'rp', 'rt', 'ruby', 's',
  'samp', 'search', 'select', 'slot', 'small', 'source', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'tbody',
  'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track', 'tt', 'u', 'ul', 'var', 'video',
  'wbr',
  'defs', 'g', 'tspan',
  'mfrac', 'mi', 'mn', 'mo', 'mover', 'mroot', 'mrow', 'msqrt', 'msub', 'msubsup', 'msup', 'mtext', 'munder',
]);
/** Walnut's own elements (`<walnut-card>`, `<walnut-choice>`): markup wherever they stand. */
const OWN_ELEMENT = 'walnut-';

const TAG_HEAD = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>]|$)/;
/** A tag longer than this is not one (an unbalanced quote, a stray `<word`). */
const MAX_TAG = 4000;

/** Only white space stands before `text[i]` on its line. */
function beginsLine(text: string, i: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    const ch = text[k]!;
    if (ch === '\n') return true;
    if (ch !== ' ' && ch !== '\t') return false;
  }
  return true;
}

/** A line that goes on a tag opened on the line above: an indented attribute (`  class="a"`). */
const INDENTED_ATTRIBUTE = /^[ \t]+[A-Za-z_:][-\w:.]*[ \t]*=/;
/** The start of such a line, its `=` still to come. */
const INDENTED_ATTRIBUTE_START = /^([ \t]*|[ \t]+[A-Za-z_:][-\w:.]*[ \t]*)$/;

/**
 * Whether the line that starts at `text[from]` is an indented attribute; `'partial'` when the
 * text ends before that can be told.
 */
function attributeBelow(text: string, from: number): boolean | 'partial' {
  const eol = text.indexOf('\n', from);
  const end = Math.min(eol < 0 ? text.length : eol, from + 200);
  const line = text.slice(from, end);
  if (INDENTED_ATTRIBUTE.test(line)) return true;
  return eol < 0 && end === text.length && INDENTED_ATTRIBUTE_START.test(line) ? 'partial' : false;
}

/**
 * The tag that starts at `text[i]` (a `<`): the tag, `'partial'` when the text ends before
 * it does (more may be on its way), or null when it is no tag ("a < b", "<3", "Option<String>").
 * `lineStart`: only white space stands before it on its line, as the caller counts lines.
 * `afterTag`: the character before it is the `>` of a tag the caller took out.
 */
export function tagAt(text: string, i: number, lineStart = beginsLine(text, i), afterTag = false): Tag | 'partial' | null {
  if (text.startsWith('<!--', i)) {
    const close = text.indexOf('-->', i + 4);
    return close < 0 ? 'partial' : { name: '!--', closing: false, selfClosing: true, end: close + 3 };
  }
  // "<", "</" or the start of a comment at the very end: not known yet.
  if (text.length - i < 4 && '<!--'.startsWith(text.slice(i))) return 'partial';
  const head = TAG_HEAD.exec(text.slice(i, i + 80));
  if (!head) return text.length - i < 2 || text.slice(i) === '</' ? 'partial' : null;
  const name = head[2]!.toLowerCase();
  const widget = RAW_ELEMENTS.has(name) || BLOCK_ELEMENTS.has(name);
  // A name that is no element is markup only when it is written like markup: with an attribute
  // (`<x-chart data="1">`, `<path d="M0 0"/>`) or closing itself. `<branch>` and `<y and z>` are words.
  let mustShow = false;
  if (!head[1]) {
    // Its name may still be growing ("<s" of "<sup>" or of "<string>").
    if (i + head[0].length >= text.length) return 'partial';
    const element = widget || TEXT_ELEMENTS.has(name) || name.startsWith(OWN_ELEMENT);
    if (i > 0 && /\w/.test(text[i - 1]!)) {
      // Right after a word, with no space before the `<`, a type or a comparison is more likely
      // than markup: "Option<String>", "List<int>", "Foo<Div>", "Box<a>", "a<b and c>d". An
      // element there has a name of two letters or more, written in one case: "H<sub>2</sub>O".
      if (element) { if (name.length < 2 || (head[2] !== name && head[2] !== head[2]!.toUpperCase())) return null; }
      else if (!name.includes('-')) return null;
      else mustShow = true;
    } else mustShow = !element;
  }
  let attribute = false;
  // Only an element written as markup (a widget, a drawing) runs over lines, and only when it
  // begins its line or its next line is an indented attribute: "if a <b and c" on one line
  // and "d > e" on the next is prose, and so is "wrap it in a <div" with a list below it.
  let overLines = widget && lineStart;
  let quote = '';
  const stop = Math.min(text.length, i + MAX_TAG);
  for (let j = i + head[0].length; j < stop; j++) {
    const ch = text[j]!;
    if (ch === '\n') {
      // A line break ends what is no tag, inside a quote too: the apostrophe of "it's" opens
      // none that runs into the next paragraph. No tag runs over a blank line.
      if (!widget) return null;
      if (!overLines) {
        const below = attributeBelow(text, j + 1);
        if (below !== true) return below ? 'partial' : null;
        overLines = true;
      }
      let k = j + 1;
      while (k < stop && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r')) k++;
      if (text[k] === '\n') return null;
      continue;
    }
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') {
      const selfClosing = text[j - 1] === '/';
      if (mustShow && !attribute && !selfClosing) {
        // A name and nothing else is a word ("git push origin <branch>"), except where only
        // markup is written: right after another tag ("<g><text>Label</text></g>"), or alone on
        // its line ("<thinking>" above the lines it wraps). The end of the text is no line end:
        // a placeholder that ends a reply is still read.
        if (j !== i + head[0].length) return null;
        if (!afterTag) {
          if (!lineStart) return null;
          let k = j + 1;
          while (text[k] === ' ' || text[k] === '\t' || text[k] === '\r') k++;
          if (k >= text.length) return 'partial';
          if (text[k] !== '\n') return null;
        }
      }
      return { name, closing: head[1] === '/', selfClosing, end: j + 1 };
    }
    else if (ch === '<') return null;
    // An attribute is written `name=value` with no space around the `=`: "T = string" and "z == 3" are none.
    else if (ch === '=') { if (/[\w-]/.test(text[j - 1]!) && /["'\w{]/.test(text[j + 1] ?? '')) attribute = true; }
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
 * A line `key: value`, the way front matter begins (`key:` alone, when its value is the lines
 * below). The key begins with a lower case letter, as the keys of front matter do: "Note: the
 * build passed." under a divider is the answer.
 */
const FRONT_KEY = /^[a-z_][a-z0-9_-]*:(\s|$)/;
/** The start of such a line, its colon still to come. */
const FRONT_KEY_START = /^([a-z_][a-z0-9_-]*)?$/;
/** Any line front matter holds: a key line, an indented line that goes on the one above, a `- ` list item, or a blank one. */
const FRONT_LINE = /^(\s*$|[ \t]|-(\s|$)|[a-z_][a-z0-9_-]*:(\s|$))/;
/** The start of a line that may still become one of those, or the closing `---`. */
const FRONT_LINE_START = /^(-{1,3}\s*|[a-z_][a-z0-9_-]*)$/;
/** Front matter ends within this many characters, or it is not one (a reply that opens with a divider). */
const MAX_FRONT_MATTER = 4000;

/**
 * Front matter at the very top of a reply (a first line `---`, then a line `key: value`, then
 * only lines YAML is written in, up to the next line `---`): the index just after it, or 0
 * when the reply does not open with one. The first line that has another shape (a sentence)
 * settles that it is none, at once: a reply that opens with a divider is never held back.
 * With `whole` false the text may still grow: -1 when that cannot be told yet.
 */
export function frontMatterEnd(text: string, whole: boolean): number {
  const undecided = whole ? 0 : -1;
  const first = text.indexOf('\n');
  if (first < 0) return /^(-{0,2}|---[ \t\r]*)$/.test(text) ? undecided : 0;
  if (text.slice(0, first).trimEnd() !== '---') return 0;
  for (let at = first, keyLine = true; ; keyLine = false) {
    const next = text.indexOf('\n', at + 1);
    const end = next < 0 ? text.length : next;
    if (end > MAX_FRONT_MATTER) return 0;
    const line = text.slice(at + 1, end);
    // A last line that has not ended closes it only when nothing more is coming.
    if (!keyLine && (next >= 0 || whole) && line.trim() === '---') return next < 0 ? end : next + 1;
    if (next < 0) {
      // A line that has not ended may still become one ("ti" of "title: Plan"), or stop being
      // one ("title:" of "title:x"): only a whole line settles it.
      const mayBe = keyLine ? FRONT_KEY.test(line) || FRONT_KEY_START.test(line) : FRONT_LINE.test(line) || FRONT_LINE_START.test(line);
      return mayBe ? undecided : 0;
    }
    if (!(keyLine ? FRONT_KEY : FRONT_LINE).test(line)) return 0;
    at = next;
  }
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
  // Just after the last tag that was only taken out.
  let tagEnd = -1;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '`') {
      const close = codeSpanEnd(text, i);
      if (close > 0) { out += text.slice(i, close); i = close; lineStart = false; continue; }
    }
    if (c === '<') {
      const tag = tagAt(text, i, lineStart, i === tagEnd);
      if (tag && tag !== 'partial') {
        const kind = opens(tag, lineStart);
        if (!kind || (kind === 'block' && !widgets)) { out += ' '; i = tagEnd = tag.end; continue; }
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
