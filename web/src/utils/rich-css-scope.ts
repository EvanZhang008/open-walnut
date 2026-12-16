/**
 * Confining model-written CSS to the block that wrote it.
 *
 * A reply's `<style>` block arrives as a page author's CSS: `body { background:
 * #111 }`, `input { appearance: none }`. Rendered as-is, ONE chat message restyles
 * the entire console. Rewriting it is a string transform over already-sanitized
 * HTML because that is the only place both halves are known — the sanitizer
 * decides what survives, and the scope id is what the renderer stamps on the
 * message wrapper (see rich-blocks.ts / RichBlocks.tsx).
 *
 * Three rules the parser follows, each learned from what a regex cannot do:
 *  · count braces, never pattern-match nesting. `@media` wraps rules, and rules
 *    can nest; a regex that "finds selectors" mangles the first `content: "}"` or
 *    `url(a{b.png)` it meets. Strings, comments and parens are opaque here.
 *  · fail SAFE, not smart. On any anomaly the block's content is DROPPED, because
 *    an unstyled block is a visible, local, recoverable disappointment while one
 *    mis-parsed rule that escapes the scope restyles the whole app.
 *  · a selector is not the only thing that leaks. `@keyframes NAME`, `@font-face
 *    { font-family: X }` and `@property --x` all bind a DOCUMENT-WIDE identifier,
 *    so scoping the selectors alone still let one reply overwrite another's (or
 *    the app's) animation or font. Keyframes are renamed; the other two are
 *    dropped.
 *
 * Dependency-free for the same reason as rich-blocks.ts: the tests that pin these
 * rules run in a tier that cannot resolve marked/dompurify.
 */
import { renameSelectorNames, renameUrlFragments } from './model-names';



/**
 * At-rules that act on the whole document rather than this reply: an
 * `@font-face { font-family: X }` rebinds the name `X` for the whole document,
 * `@property --x` registers a custom property globally, `@page` sets the print
 * layout and `@counter-style` renumbers every list that names it. None can be
 * scoped, a reply essentially never needs one, so they are dropped, like `@import`.
 */
const DROP_AT = new Set(['import', 'font-face', 'property', 'page', 'counter-style']);

/** `@keyframes spin` / `@-webkit-keyframes spin` — captures the prefix + the name. */
const KEYFRAMES_RE = /^\s*@((?:-[a-z]+-)?keyframes)\s+(-?[_a-zA-Z][\w-]*)\s*$/;

/** Names collected while scoping ONE style block, so the rewrite pass can find them. */
interface ScopeCtx { scopeId: string; keyframes: Set<string> }

/** Where the prelude before a `{` or `;` ends, or null on unparseable CSS. */
function readPrelude(css: string, from: number): { at: number; term: '{' | ';' | 'eof' } | null {
  let parens = 0;
  for (let i = from; i < css.length; i++) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      if (close < 0) return null;
      i = close + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const close = endOfString(css, i);
      if (close < 0) return null;
      i = close;
      continue;
    }
    if (ch === '(') { parens++; continue; }
    if (ch === ')') { parens = Math.max(0, parens - 1); continue; }
    if (parens > 0) continue;
    if (ch === '{') return { at: i, term: '{' };
    if (ch === ';') return { at: i, term: ';' };
    if (ch === '}') return null; // a closer with nothing open — garbage
  }
  return { at: css.length, term: 'eof' };
}

/** Index of the `}` closing the block that started at `from`, or -1. */
function readBlock(css: string, from: number): number {
  let depth = 1;
  for (let i = from; i < css.length; i++) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      if (close < 0) return -1;
      i = close + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const close = endOfString(css, i);
      if (close < 0) return -1;
      i = close;
      continue;
    }
    // A brace inside parens is not a brace: `url(a{b.png)` is a legal value, and
    // counting its `{` would report the whole stylesheet as unbalanced and drop it.
    if (ch === '(') {
      const close = endOfParen(css, i);
      if (close < 0) return -1;
      i = close;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Index of the `)` closing the group opened at `from`, or -1. */
function endOfParen(css: string, from: number): number {
  let depth = 0;
  for (let i = from; i < css.length; i++) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const close = endOfString(css, i);
      if (close < 0) return -1;
      i = close;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Length of the leading run of whitespace and comments in a prelude, or -1 when a
 * comment never terminates.
 *
 * A prelude does not have to start with its selector: a model annotating its CSS
 * puts a comment line above the rule it explains. Folding that comment into the
 * selector is what killed animations — the prefixed result reads as a QUALIFIED
 * rule whose selector is `[data-rblk="x"] <comment> @keyframes spin`, which is
 * invalid, so the browser dropped the entire @keyframes; and because the comment
 * masked the leading `@`, the keyframes-rename pass never fired either, leaving
 * every `animation: spin` pointing at a name that no longer existed. Comments are
 * whitespace to a CSS tokenizer, so they are skippable here too: they ride through
 * verbatim in place, and the rule-vs-at-rule decision is made on the first token
 * that is neither a comment nor whitespace.
 */
function leadingTrivia(prelude: string): number {
  let i = 0;
  while (i < prelude.length) {
    const ch = prelude[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') { i++; continue; }
    if (ch === '/' && prelude[i + 1] === '*') {
      const close = prelude.indexOf('*/', i + 2);
      if (close < 0) return -1;
      i = close + 2;
      continue;
    }
    break;
  }
  return i;
}

/**
 * `prelude` with comments removed (strings kept as written).
 *
 * An unterminated comment eats the rest, which is harmless: an at-rule with no name
 * left is dropped, and a selector list split from it only loses selectors.
 */
function stripComments(prelude: string): string {
  let out = '';
  let i = 0;
  while (i < prelude.length) {
    // A `/*` inside a string (`[x="/*"]`) is text, not a comment.
    if (prelude[i] === '"' || prelude[i] === "'") {
      const close = endOfString(prelude, i);
      const end = close < 0 ? prelude.length : close + 1;
      out += prelude.slice(i, end);
      i = end;
      continue;
    }
    if (prelude[i] === '/' && prelude[i + 1] === '*') {
      const close = prelude.indexOf('*/', i + 2);
      if (close < 0) break;
      i = close + 2;
      continue;
    }
    out += prelude[i++];
  }
  return out;
}

/** Index of the quote closing the string opened at `from`, or -1. */
function endOfString(css: string, from: number): number {
  const quote = css[from];
  for (let i = from + 1; i < css.length; i++) {
    if (css[i] === '\\') { i++; continue; }
    if (css[i] === quote) return i;
  }
  return -1;
}

/** Top-level comma split of a selector list (strings and parens are opaque). */
function splitSelectors(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' || ch === "'") {
      const close = endOfString(raw, i);
      i = close < 0 ? raw.length : close;
      continue;
    }
    if (ch === '(' || ch === '[') { depth++; continue; }
    if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); continue; }
    if (ch === ',' && depth === 0) { parts.push(raw.slice(start, i)); start = i + 1; }
  }
  parts.push(raw.slice(start));
  return parts;
}

/**
 * Prefix every selector in a list so it can only match inside the message.
 * `:root` / `html` / `body` become the message wrapper ITSELF — a model styling
 * the page background means "this reply's background", and a descendant selector
 * there would simply never match. The wrapper may be restyled (even
 * `position: fixed`): the box that holds the reply's paint in is its parent,
 * `.rich-blocks-box`, which no rule here can match. A selector that opens with a
 * sibling combinator (`~ *`, `+ div`, after any comment) would reach past the
 * wrapper, so it is dropped. Returns '' when there is no selector to scope.
 */
function scopeSelectors(raw: string, scopeSel: string): string {
  const out: string[] = [];
  // Split the comment-free text: a `(` inside a comment would hide the comma after it
  // from the split while the browser, which ignores comments, still sees two selectors.
  for (const part of splitSelectors(stripComments(raw))) {
    const sel = part.trim();
    if (sel === '' || /^(?:[~+]|\|\|)/.test(sel)) continue;
    const low = sel.toLowerCase();
    // The reply's names were renamed in its markup (model-names.ts): its selectors follow.
    out.push(low === ':root' || low === 'html' || low === 'body' ? scopeSel : `${scopeSel} ${renameSelectorNames(sel)}`);
  }
  return out.join(', ');
}

/**
 * A rule's body without its nested rules (native CSS nesting): their selectors were
 * never prefixed, and a nested `@scope (body) { :scope > * {} }` matches the app's own
 * elements. The rule's own declarations stay. Strings, comments and parens are opaque.
 * Returns null on an unbalanced nested block.
 */
function withoutNestedRules(body: string): string | null {
  let out = '';
  let segStart = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      const close = endOfString(body, i);
      if (close < 0) return null;
      i = close;
      continue;
    }
    if (ch === '/' && body[i + 1] === '*') {
      const close = body.indexOf('*/', i + 2);
      if (close < 0) return null;
      i = close + 1;
      continue;
    }
    if (ch === '(') {
      const close = endOfParen(body, i);
      if (close < 0) return null;
      i = close;
      continue;
    }
    if (ch === ';') { out += body.slice(segStart, i + 1); segStart = i + 1; continue; }
    if (ch === '{') {
      const close = readBlock(body, i + 1);
      if (close < 0) return null;
      i = close;
      segStart = close + 1; // the nested prelude and block go
    }
  }
  return out + body.slice(segStart);
}

/**
 * At-rules that only group rules, so their insides are scoped like any other rule.
 * Anything else is dropped: an unknown name may be a document-wide one, and a name
 * spelled with a CSS escape (`@i\mport`) is still that name to the browser.
 */
const GROUP_AT = new Set(['media', 'supports', 'container', 'layer', 'scope', 'starting-style']);

/** An at-rule's name, or null when it is not written plainly (an escape, a stray char). */
function atRuleName(prelude: string): string | null {
  const m = /^@(-?[_a-zA-Z][\w-]*)(?=[\s({;"']|$)/.exec(prelude);
  return m ? m[1]!.toLowerCase() : null;
}

/** Rewrite a rule list. Returns null on any anomaly — the caller drops the CSS. */
function scopeRules(css: string, scopeSel: string, nesting: number, ctx: ScopeCtx): string | null {
  if (nesting > 8) return null; // pathological nesting: refuse rather than guess
  let out = '';
  let i = 0;
  while (i < css.length) {
    const tok = readPrelude(css, i);
    if (!tok) return null;
    const raw = css.slice(i, tok.at);
    // Leading comments/whitespace are emitted VERBATIM and then ignored, so a
    // comment can neither become part of a prefixed selector nor mask a leading `@`.
    const lead = leadingTrivia(raw);
    if (lead < 0) return null; // unterminated comment — drop, same fail-safe as elsewhere
    // Only a COMMENT is worth re-emitting; whitespace-only trivia was always
    // trimmed away, and echoing it would just blank-line every rule apart.
    const trivia = raw.slice(0, lead).includes('/*') ? raw.slice(0, lead) : '';
    const prelude = raw.slice(lead);
    const isAt = prelude.startsWith('@');
    const at = isAt ? atRuleName(prelude) : null;

    if (tok.term === 'eof') {
      // Trailing junk with no `{` — a truncated rule mid-stream, or garbage. A
      // trailing COMMENT is not junk, so it survives with nothing after it.
      return prelude.trim() === '' ? out + trivia : null;
    }
    if (tok.term === ';') {
      // No statement at-rule survives: `@import` pulls a whole stylesheet in, unscoped,
      // and is a network fetch we did not ask for; the rest (`@layer a, b;`,
      // `@namespace`) act on the document's own order and names.
      i = tok.at + 1;
      continue;
    }

    const close = readBlock(css, tok.at + 1);
    if (close < 0) return null; // unbalanced braces
    const body = css.slice(tok.at + 1, close);
    i = close + 1;
    if (isAt && (!at || DROP_AT.has(at) || !(GROUP_AT.has(at) || at.endsWith('keyframes')))) continue;
    out += trivia;
    if (at?.endsWith('keyframes')) {
      // The BODY is safe verbatim (`from` / `50%` are not selectors, and
      // prefixing them would break the animation) but the NAME is a document-wide
      // identifier: two replies both defining `spin` overwrite each other, and one
      // can hijack an animation the app itself defines. So the name is suffixed
      // with the scope id and every `animation`/`animation-name` reference to it
      // is rewritten to match (rewriteKeyframeRefs, after this pass).
      // A TRAILING comment (`@keyframes spin /* the loop */ {`) is the mirror of
      // the leading one handled above, and it fails KEYFRAMES_RE just the same —
      // which silently DROPS the animation. Strip comments before matching.
      const named = KEYFRAMES_RE.exec(stripComments(prelude));
      if (!named) continue; // unparseable name (or a quoted one) — drop, don't guess
      ctx.keyframes.add(named[2]);
      out += `@${named[1]} ${named[2]}-${ctx.scopeId} {${renameUrlFragments(body)}}\n`;
      continue;
    }
    if (at) {
      // @media / @supports / @container / @layer / @scope / @starting-style: the
      // rules INSIDE are what could leak, so recurse.
      const inner = scopeRules(body, scopeSel, nesting + 1, ctx);
      if (inner === null) return null;
      // `@scope (.card) to (.foot)` names the reply's own elements, renamed like its selectors.
      const head = at === 'scope' ? renameSelectorNames(stripComments(prelude).trim()) : prelude.trim();
      out += `${head} {\n${inner}}\n`;
      continue;
    }
    const own = withoutNestedRules(body);
    if (own === null) return null;
    const sel = scopeSelectors(prelude, scopeSel);
    // `fill: url(#grad)` points at the reply's own (renamed) id.
    if (sel !== '') out += `${sel} {${renameUrlFragments(own)}}\n`;
  }
  return out;
}

/** KEYFRAMES_RE already limits a name to `[\w-]`, so this is belt-and-braces. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Point every `animation` / `animation-name` value at the renamed keyframes.
 *
 * Runs over the already-scoped output because a rule may USE an animation that a
 * `@keyframes` block further down (or in another `<style>` of the same message)
 * defines — the set of renamed names is only complete once every block has been
 * walked. Only the value side of those two properties is touched, and only whole
 * comma/space-delimited tokens, so a `content: "spin"` or a class called `.spin`
 * is left alone.
 */
function rewriteKeyframeRefs(css: string, ctx: ScopeCtx): string {
  const alt = [...ctx.keyframes].map(escapeRe).join('|');
  const token = new RegExp(`(^|[\\s,])(${alt})(?=$|[\\s,])`, 'g');
  return css.replace(
    /(animation(?:-name)?\s*:)([^;{}]*)/gi,
    (_full, prop: string, value: string) =>
      prop + value.replace(token, (_m, pre: string, name: string) => `${pre}${name}-${ctx.scopeId}`),
  );
}

/**
 * Every `<style>` block in the string, closer OPTIONAL on purpose. A sanitizer
 * that serializes a parsed DOM always emits one, but if a `<style>` ever reached
 * here unclosed, the browser would close it on insert and run the CSS — unscoped.
 * Matching to end-of-text means there is no input shape where a rule escapes.
 */
const STYLE_BLOCK_RE = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>|$)/gi;

/** Confine every rule in every `<style>` block to `[data-rblk="scopeId"]`. */
export function scopeStyleHtml(html: string, scopeId: string): string {
  if (!/<style/i.test(html)) return html;
  // The id lands inside an attribute selector AND is appended to CSS identifiers
  // (keyframe names), so it may only be ident-shaped.
  const safeId = scopeId.replace(/[^A-Za-z0-9_-]/g, '');
  const scopeSel = `[data-rblk="${safeId}"]`;
  const ctx: ScopeCtx = { scopeId: safeId, keyframes: new Set() };
  const scoped = html.replace(
    STYLE_BLOCK_RE,
    (_full, open: string, css: string, closeTag: string) =>
      `${open}${scopeRules(css, scopeSel, 0, ctx) ?? ''}${closeTag}`,
  );
  if (ctx.keyframes.size === 0) return scoped;
  // The rename pass runs over ALL blocks after ALL of them have been walked: one
  // chunk's `<style>` may define the animation another chunk's rule uses, and both
  // share this message's scope. Confined to style bodies, so an `animation:` in a
  // style ATTRIBUTE or in prose text is never touched.
  return scoped.replace(
    STYLE_BLOCK_RE,
    (_full, open: string, css: string, closeTag: string) =>
      `${open}${rewriteKeyframeRefs(css, ctx)}${closeTag}`,
  );
}
