/**
 * A mail's preview words without what some senders leave in their plain text: tags, picture
 * addresses, drawn lines, and a style sheet before the first word.
 *
 * One rule for the server, which cleans a preview when it stores it (src/integrations/mail/bodies.ts),
 * and the mail list, which cleans what an older version stored (web/src/apps/mail/mail-format.ts).
 * Pure, no imports.
 *
 * The text is a stranger's and the server runs this on its event loop, so every pattern here does
 * work in proportion to the text: no part of a pattern can match the same characters two ways (the
 * first rule block could, and 55 characters of `td{a:a:a:...` held the thread for 15 seconds,
 * 2026-12-09). tests/lib/mail-preview-text.test.ts times the hostile shapes.
 */

const TAG_NAME = '[a-z][a-z0-9:-]*';
/** The names of HTML tags a mail leaves in its text. A name outside the list in brackets is a
    word of the sentence ("Reply <yes> or <no>", "Vec<u8>", "tool <file>"). */
const KNOWN_TAG = '(?:a|abbr|area|aside|b|base|big|blockquote|body|br|button|caption|center|cite|code|col|colgroup|dd|del|div|dl|dt|em|fieldset|font|form|h[1-6]|head|hr|html|i|iframe|img|input|ins|label|li|link|meta|nav|nobr|noscript|ol|p|pre|q|s|script|small|span|strike|strong|style|sub|sup|svg|table|tbody|td|textarea|tfoot|th|thead|title|tr|tt|u|ul|wbr|xml)';
/** `o:p`, `v:shape`: a name with a namespace is a tag of an office program, never a word. */
const NAMESPACED_TAG = '[a-z][a-z0-9-]*:[a-z0-9:-]+';
/**
 * An HTML tag left in a mail's plain text, whole or cut off by the text's end. Each shape needs a
 * sign that it is a tag, so words after a `<` stay ("count<max is true", "ships in <a week, and
 * then", "Reply <yes>"):
 *  - an opening tag of a known or namespaced name (`<b>`, `<o:p>`), any closing tag (`</div>`) and
 *    any self-closing one (`<br/>`);
 *  - a known tag with up to three bare attributes, closed (`<td nowrap>`);
 *  - a tag with an attribute that has a value, closed or cut (`<img alt src="...`, `<o:p class=x>`):
 *    a known tag may carry up to three bare attributes before it;
 *  - a comment or a declaration, closed (`<!--[if mso]>`, `<![endif]-->`, `<!DOCTYPE html>`).
 */
const MARKUP_TAG = new RegExp(
  `<(?:${KNOWN_TAG}|${NAMESPACED_TAG})\\s*>`
  + `|<\\/${TAG_NAME}\\s*>`
  + `|<${TAG_NAME}\\s*\\/>`
  + `|<${KNOWN_TAG}(?:\\s+[a-z-]+){1,3}\\s*\\/?>`
  + `|<${KNOWN_TAG}\\s+(?:[a-z-]+\\s+){0,3}[a-z_:][-\\w:.]*\\s*=[^<>]*(?:>|$)`
  + `|<${TAG_NAME}\\s+[a-z_:][-\\w:.]*\\s*=[^<>]*(?:>|$)`
  + '|<![^<>]*>',
  'gi',
);

/** What a mail program writes where a picture, a link or a rule was: `[cid:logo@01D]`,
    `[https://img.example/a.png]`, `[image: Logo]`, `<https://...>`, a tracking address too long to read
    (40 characters past `https://`), and a drawn line (`--------`, `========`, `~~//~~`, four or more
    long dashes or box lines). None of it is the sender's words; a short address
    (`https://ferry.example/times`) is, and stays. A line is dropped wherever it stands
    (`=====Dial-in details=====` keeps its words); a run with stars in it stays when it is part of a
    masked number: it touches a letter or a digit (`****1234`), or digits follow its groups
    (`**** **** 1234`; at most four groups are looked at, so the look ahead is short). */
const MACHINE_TEXT = /\[(?:cid:|image:|https?:\/\/)[^\]]*(?:\]|$)|<https?:\/\/[^<>\s]*(?:>|$)|\bhttps?:\/\/\S{40,}|[-_=~\u2014\u2015\u2500\u2501\u2550]{4,}|(?<![A-Za-z0-9\-_=~*])[-_=~*]{4,}(?![A-Za-z0-9\-_=~*])(?!(?: \*{2,8}){0,4} \d{2,})|~{2,}\/*~*/gi;

/* A style sheet in front of the words (`#outlook a {padding:0;}body{width:100%}`). A rule opens with a
   real selector: a tag name, `.class`, `#id`, `*`, with attribute and pseudo parts, joined by
   combinators and commas. A sentence with braces ("Totals {draft: 3}", "see table {a:b}") opens with
   words that are not one, so it is never taken for a rule. A tag name is written small or in
   capitals (`td`, `TD`); a single capital letter is a word of a sentence ("A {draft: 3} copy")
   unless a class or a state follows it (`A:link`, `P.note`). */
const STYLE_TAG_NAMES = ['html', 'body', 'table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'div', 'span', 'p', 'a', 'img', 'h[1-6]', 'ul', 'ol', 'li', 'font', 'center', 'blockquote', 'pre', 'code', 'strong', 'em', 'small', 'sup', 'sub', 'hr', 'br'];
const STYLE_TAG = `(?:(?:${[...STYLE_TAG_NAMES, ...STYLE_TAG_NAMES.filter((name) => name.length > 1).map((name) => name.toUpperCase())].join('|')})(?![\\w-])|[AP](?=[.#:[]))`;
const STYLE_PART = '(?:[.#][A-Za-z_-][\\w-]*|\\[[^\\]{}<>]*\\]|::?[A-Za-z-]+(?:\\([^(){}]*\\))?)';
const STYLE_COMPOUND = `(?:(?:${STYLE_TAG}|\\*)${STYLE_PART}*|${STYLE_PART}+)`;
const STYLE_SELECTOR = `${STYLE_COMPOUND}(?:\\s*[>+~]\\s*${STYLE_COMPOUND}|\\s+${STYLE_COMPOUND})*`;
const STYLE_SELECTORS = `${STYLE_SELECTOR}(?:\\s*,\\s*${STYLE_SELECTOR})*`;
/**
 * A rule is read by hand, never by one pattern over the whole sheet: the selectors before the `{`
 * (at most SELECTOR_MAX characters, so a pattern only ever sees a short string), then the block up
 * to its `}`, one declaration at a time. A pattern for the whole rule could read a block many ways
 * and a selector list as deep as the text is long.
 */
const SELECTOR_MAX = 1000;
const SELECTORS_ONLY = new RegExp(`^${STYLE_SELECTORS}\\s*$`);
/** `padding:0`, `mso-line-height-rule:exactly`, or nothing: a property name, never words with spaces (`of the letter: attached`). */
const DECLARATION_OR_NOTHING = /^\s*(?:[*_]?[-A-Za-z]+\s*:[^{}]*)?$/;
/**
 * Selectors with no tag name in them (`.note`, `#top`, `[lang]`, `:root`) are also how a sentence can
 * open: ".env {PORT: 3000} is what the app reads", "[Draft] {status: ready} Please review". Such a
 * rule is a rule only when its first declaration names a property a style sheet has: a vendor's
 * (`-webkit-...`, `mso-...`) or one whose first word is in the list.
 */
const TAGLESS_SELECTORS = new RegExp(`^(?:${STYLE_PART}|[\\s,>+~])+$`);
const STYLE_PROPERTY = /^\s*[*_]?(?:-(?:webkit|moz|ms|o)-[a-z-]+|mso-[a-z-]+|(?:align|animation|appearance|background|border|bottom|box|clear|clip|color|column|columns|content|cursor|direction|display|fill|filter|flex|float|font|gap|grid|height|hyphens|inset|justify|left|letter|line|list|margin|max|min|object|opacity|order|orphans|outline|overflow|padding|page|pointer|position|quotes|resize|right|size|src|stroke|tab|table|text|top|transform|transition|unicode|user|vertical|visibility|white|widows|width|word|z|zoom)(?:-[a-z-]+)?)\s*:/i;

/** Whether a block's declarations (split at `;`) can be those of the rule `selectors` opens. */
function isStyleBlock(selectors: string, declarations: string[]): boolean {
  if (!declarations.every((piece) => DECLARATION_OR_NOTHING.test(piece))) return false;
  if (!TAGLESS_SELECTORS.test(selectors)) return true;
  const first = declarations.find((piece) => piece.trim() !== '');
  return first === undefined || STYLE_PROPERTY.test(first);
}
/** The last declaration of a block the text's end cut: a piece of a property name, or a name and a piece of its value. */
const DECLARATION_CUT = /^\s*[*_]?[-A-Za-z]*\s*(?::[^{}]*)?$/;
/** What may stand before a `{`, or at the end, when the text's end cut the sheet: selectors, then a piece of one. */
const SELECTORS_CUT = new RegExp(`^(?:${STYLE_SELECTORS})?[\\s,>+~]*(?:[.#\\[:*][^\\s{}]*)?\\s*$`);
// Sticky: each is tried where the sheet read so far ends, and the text is never copied.
/** `@media screen {` (its rules follow, then a `}`), `@import url(...);`, and a comment mark. */
const STYLE_AT_RULE = /@(?:media|supports|font-face|page|import|charset|namespace|(?:-[a-z]+-)?keyframes)\b[^{};]*(?:;|\{)\s*/iy;
const STYLE_COMMENT = /(?:<!--|-->|\/\*.*?\*\/)\s*/y;
const STYLE_CLOSE = /\}\s*/y;
const AT_RULE_CUT = /^@[A-Za-z-]+[^{};]*$/;

/**
 * Where `mark` next stands at or after a place, for places asked in rising order. Each stretch of
 * the text is searched once: a sheet of a thousand comments and no brace asked for the next brace
 * a thousand times, each time to the end of the text.
 */
function finder(words: string, mark: string): (from: number) => number {
  let found = -2;
  return (from) => {
    if (found === -1) return -1;
    if (found < from) found = words.indexOf(mark, from);
    return found;
  };
}

/** Where the rule that opens at `at` ends (after its `}` and the space behind it), or -1 when none opens there. */
function ruleEnd(words: string, at: number, nextOpen: (from: number) => number, nextClose: (from: number) => number): number {
  const brace = nextOpen(at);
  if (brace < 0 || brace - at > SELECTOR_MAX) return -1;
  const selectors = words.slice(at, brace);
  if (!SELECTORS_ONLY.test(selectors)) return -1;
  const close = nextClose(brace);
  if (close < 0) return -1;
  const block = words.slice(brace + 1, close);
  if (block.includes('{') || !isStyleBlock(selectors, block.split(';'))) return -1;
  let end = close + 1;
  while (end < words.length && words[end] === ' ') end += 1;
  return end;
}

/**
 * Whether `rest` is only what the text's end left of a sheet: an at-rule, selectors, a piece of one,
 * or a rule whose block never closes. After a sheet (`afterSheet`) any such piece is one; at the
 * very start of a text only an open rule with real selectors and real declarations is, so a short
 * mail that is one tag-like word ("strong") keeps it.
 */
function isCutSheet(rest: string, afterSheet: boolean): boolean {
  if (afterSheet && AT_RULE_CUT.test(rest)) return true;
  const brace = rest.indexOf('{');
  const head = brace < 0 ? rest : rest.slice(0, brace);
  if (head.length > SELECTOR_MAX) return false;
  if (brace < 0) return afterSheet && SELECTORS_CUT.test(head);
  const block = rest.slice(brace + 1);
  if (block.includes('{') || block.includes('}')) return false;
  if (afterSheet) return SELECTORS_CUT.test(head);
  const pieces = block.split(';');
  const last = pieces.pop() ?? '';
  // The cut declaration is the block's first one only when no whole one stands before it.
  const cutIsFirst = last.trim() !== '' && pieces.every((piece) => piece.trim() === '');
  return SELECTORS_ONLY.test(head) && DECLARATION_CUT.test(last) && isStyleBlock(head, cutIsFirst ? [`${last}:`] : pieces);
}

/** `words` (on one line, single spaces) without the style sheet it opens with; itself when it opens with anything else. */
function withoutLeadingStyle(words: string): string {
  let at = 0;
  let open = 0;
  const nextOpen = finder(words, '{');
  const nextClose = finder(words, '}');
  const take = (pattern: RegExp): number => {
    pattern.lastIndex = at;
    return pattern.test(words) ? pattern.lastIndex : -1;
  };
  for (;;) {
    const atRule = take(STYLE_AT_RULE);
    let end = atRule;
    if (end < 0) end = ruleEnd(words, at, nextOpen, nextClose);
    if (end < 0) end = take(STYLE_COMMENT);
    const closes = end < 0 && open > 0 && words[at] === '}';
    if (closes) end = take(STYLE_CLOSE);
    if (end <= at) break;
    if (atRule >= 0 && words.slice(at, end).trimEnd().endsWith('{')) open += 1;
    else if (closes) open -= 1;
    at = end;
  }
  const rest = at === 0 ? words : words.slice(at);
  return isCutSheet(rest, at > 0) ? '' : rest;
}

/** One reading of the text: the tags, then the sheet it opens with, then the machine text. */
function cleanedOnce(text: string): string {
  const words = text.replace(MARKUP_TAG, ' ').replace(/\s+/g, ' ').trim();
  // The brackets a dropped rule or address stood in go with it (`[-----]`, `( )`).
  return withoutLeadingStyle(words).replace(MACHINE_TEXT, ' ').replace(/[[(]\s*[\])]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** What one reading drops can uncover more (`-------- p{margin:0} Hello`: the line goes, and a sheet
    now opens the text; `( [____] )`: the inner brackets go, and the outer ones are empty). The text is
    read again until nothing changes, at most this many times, so the work stays in proportion. */
const READINGS_MAX = 3;

/** A mail's text without what some senders leave in it: tags, picture addresses, drawn lines, and a
    style sheet before the first word. On one line; the same words again when run on its own answer. */
export function withoutMarkup(text: string): string {
  let words = text;
  for (let reading = 0; reading < READINGS_MAX; reading += 1) {
    const cleaned = cleanedOnce(words);
    if (cleaned === words) break;
    words = cleaned;
  }
  return words;
}
