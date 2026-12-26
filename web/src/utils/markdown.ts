import { Lexer, marked, Marked, type MarkedExtension, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { trimTrailingPunctuation, trimUrlCjkTail } from './url-display';
// Relative import on purpose: the markdown test tier runs this file in a bare
// node env where only marked/dompurify are aliased — `@/` may not resolve.
// entity-label-store is dependency-free by contract.
import {
  endLabelCapture,
  isTaskTokenMissing,
  labelReadsHold,
  lookupSessionTitle,
  noteUndecidedTaskRef,
  repeatLabelReads,
  resolveTaskToken,
  startLabelCapture,
  type LabelReads,
} from '../stores/entity-label-store';
import { isTaskLookupToken, isTaskTokenCandidate, TASK_TOKEN_SRC } from './task-id-shape';
import { sourceDisplayName } from './entity-ref-tags';
import { absorbWrittenTitles, pillNames, type WrittenMention } from './task-title-absorb';
// Relative for the same reason. Shared with the server's path resolver and its
// HTTP edges so that "what position does `file.go#L58` name" and "is this a
// traversal" each have exactly one definition; the module is dependency-free by
// contract (no fs, no async, no imports) and is bundled into the browser here.
import { parsePathRef, type ParsedRef } from '../../../src/providers/path-ref-parse';
import { absoluteDestinationPath, DEST_FORBIDDEN_RE, localDestination } from '../../../src/lib/path-destination';
import {
  ABS_FILE_CODE_RE_SRC,
  ABS_FILE_RE_SRC,
  ABS_START,
  ABS_START_CODE,
  POS_SUFFIX_SRC,
} from '../../../src/lib/path-ref-patterns';
import { BoundedCache } from '../../../src/lib/bounded-cache';
import { rangeIndex } from './range-index';
import { anchorRanges, escapedTagAttrRanges, linkBareTaskIds, splitHtml, type BareTaskIdMode, type BareTaskIdRenderer } from './bare-task-ids';
import { idAnchor, idHref, linkAgentIds, type IdLinkKinds } from './id-links';
import { ensureReadableText, withReadableInk } from './html-contrast';
import { asModelMarkup, holdMarkupInBox } from './model-markup-box';
import { PARAGRAPH_CLASS, plainRender } from './plain-render';
import { tableWordsExtension } from './markdown-table-words';
import { taskPath } from './task-path';
import { beginCodeBlockRender, highlightCodeBlocks, renderCodeBlockFrame } from './code-block';
import { projectDisplayName } from './project-display';
import { normalizeTaskAnchorHtml } from './task-anchor-html';
import '@/styles/rich-ink.css';
import '@/styles/code-block.css';

/** The Board's page text: its frame opens letters, not yet threads (utils/id-links.ts). */
const BOARD_ID_KINDS: IdLinkKinds = ['letter'];

/**
 * GFM `del` retuned to require DOUBLE tildes — shared by EVERY renderer here.
 *
 * marked's default del tokenizer treats a SINGLE `~` as a strikethrough opener,
 * so two unrelated approximate numbers in one paragraph ("watching ~550K objects
 * … cache (~20 min rebuild)") pair up and strike out everything between them —
 * including the `<strong>` runs, which is exactly how a real incident write-up
 * rendered in the Files preview (2026-07-28). Agent-written technical prose is
 * full of `~N` approximations, so this is the common case, not an edge case.
 *
 * The notes renderer fixed this locally in 2026-07-19, but `marked.use()` mutates
 * the GLOBAL singleton that the chat / file-preview / diff / context paths all
 * parse through, so the fix has to live at that level too. GitHub itself only
 * strikes on `~~`, so this is GFM-correct, not a local dialect.
 *
 * Returning `undefined` means "no token here" (a leading `~` falls through to
 * inlineText and stays literal). Returning `false` would instead fall back to
 * marked's DEFAULT del tokenizer — resurrecting the single-tilde behavior this
 * removes. Don't "fix" undefined to false.
 */
const doubleTildeDelTokenizer: NonNullable<MarkedExtension['tokenizer']> = {
  del(src: string) {
    const m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(src);
    if (!m) return undefined;
    return { type: 'del', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
  },
};

/**
 * GFM autolink (`url`) retuned to stop at CJK punctuation — shared by EVERY
 * renderer here, same pattern as the del retune above.
 *
 * marked's url rule only stops at whitespace, but Chinese/Japanese prose puts
 * no space around punctuation, so "打开 https://a.com/x,个人账户,enroll CSCA"
 * rendered with half the sentence inside the link — a repeatedly-reported bug
 * (2026-08-12). The cut rules live in url-display.ts (`trimUrlCjkTail`), shared
 * with the plain-text tokenizer so both surfaces agree on where a URL ends.
 *
 * Mechanics: run the DEFAULT url tokenizer first (it owns mailto/www./backpedal
 * semantics), then shrink its match. `this.rules` is set by the lexer before
 * any tokenizing, so calling the prototype method through `this` is safe.
 * Returning a shorter `raw` is how marked resumes lexing at the cut point —
 * the sliced-off prose goes through inlineText as normal text.
 *
 * Explicit `[text](href)` markdown links are untouched: those parse via the
 * `link` tokenizer, not `url`. Returning `undefined` (not `false`) when the
 * default finds nothing — `false` would re-run the default a second time.
 */
const cjkAwareUrlTokenizer: NonNullable<MarkedExtension['tokenizer']> = {
  url(src: string): Tokens.Link | undefined {
    const proto = Object.getPrototypeOf(this) as { url(s: string): Tokens.Link | undefined };
    const token = proto.url.call(this, src);
    if (!token || token.href.startsWith('mailto:')) return token;
    let cut = trimUrlCjkTail(token.raw);
    if (cut === token.raw) return token;
    // Re-run marked's own backpedal on the shortened run — the cut can expose
    // trailing halfwidth punctuation the default pass only handled for the
    // ORIGINAL tail ("https://a.com/x.。下" → cut leaves "…/x.").
    let prev: string;
    do {
      prev = cut;
      cut = this.rules.inline._backpedal.exec(cut)?.[0] ?? '';
    } while (prev !== cut);
    // Degenerate stub after the cut ("https://" from "打开https://。") — let
    // the whole run fall through to plain text instead of a broken anchor.
    // Only requires SOMETHING after the scheme: the cut may legally end in a
    // CJK letter (wiki/机器学习), which `\w` would reject.
    if (!/^(?:https?:\/\/|www\.)./i.test(cut)) return undefined;
    // Default tokenizer prefixes http:// for bare www. matches — keep that.
    const href = token.raw.startsWith('www.') ? `http://${cut}` : cut;
    return { ...token, raw: cut, text: cut, href, tokens: [{ type: 'text', raw: cut, text: cut }] };
  },
};

/**
 * `**bold.**next` in CJK prose — the third CommonMark rule that only misfires
 * because Chinese has no spaces between words.
 *
 * CommonMark closes `**` only on a RIGHT-FLANKING run, and a run preceded by
 * punctuation and followed by a letter is not right-flanking. In English that
 * rule earns its keep (`**a.**b` is genuinely ambiguous). In Chinese a bold
 * sentence ENDS in punctuation and the next sentence starts immediately, with no
 * space anywhere, so `**便签的比喻还成立。**之前我说:` printed four literal
 * asterisks instead of a bold clause (reported 2026-09-01). Measured: this is the
 * ONLY refused shape — `。**` before a space, a newline, or more punctuation all
 * close correctly today.
 *
 * Scoped so CommonMark keeps deciding everything it decides well:
 *   · the run must be one marked would find NO closer for. The first `**` that is
 *     right-flanking hands the whole span back to CommonMark, so this can never
 *     lengthen or reshape emphasis that already works.
 *   · the emphasised text must contain a CJK character. `**a.**b` in English is
 *     untouched, because the no-word-spaces argument does not apply to it.
 *   · `**` inside an inline code span is a code SAMPLE and is skipped, and the
 *     span may not cross a blank line.
 *
 * An inline extension rather than a tokenizer override: marked's flanking rules
 * live in a compiled regex built from its own punctuation classes, and rebuilding
 * that regex here would be Walnut reinterpreting someone else's grammar. This is
 * strictly ADDITIVE — it creates emphasis only where marked produced none.
 */
const CJK_RE = /[　-〿぀-ヿ㐀-䶿一-鿿豈-﫿가-힯＀-￯]/;
/** Unicode punctuation or symbol — the same class marked's flanking rules use. */
const PUNCT_RE = /[\p{P}\p{S}]/u;

/** Inline-code spans in `src`: a run of N backticks closed by the next run of N. */
function inlineCodeSpans(src: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < src.length; i++) {
    if (src[i] !== '`') continue;
    let run = 0;
    while (src[i + run] === '`') run++;
    const marker = '`'.repeat(run);
    let at = i + run;
    let close = -1;
    while (at < src.length) {
      const found = src.indexOf(marker, at);
      if (found < 0) break;
      let after = 0;
      while (src[found + marker.length + after] === '`') after++;
      if (after === 0) { close = found; break; }
      at = found + marker.length + after;
    }
    if (close < 0) { i += run - 1; continue; } // unclosed run is literal
    spans.push([i, close + marker.length]);
    i = close + marker.length - 1;
  }
  return spans;
}

const cjkStrongExtension: NonNullable<MarkedExtension['extensions']>[number] = {
  name: 'cjkStrong',
  level: 'inline',
  tokenizer(src: string) {
    // No `start()`: marked's inline text rule already stops at `*`, so this is
    // called with src beginning at the delimiter. A `start()` here would add an
    // O(n) scan per text token for nothing (see the PERF note below).
    if (!src.startsWith('**') || src.length < 5) return undefined;
    const spans = inlineCodeSpans(src);
    const inCode = (at: number) => spans.some(([s, e]) => at >= s && at < e);

    for (let i = src.indexOf('**', 2); i >= 2; i = src.indexOf('**', i + 1)) {
      if (inCode(i)) continue;
      const before = src[i - 1];
      const after = src[i + 2]; // undefined at end of src
      if (before === '*' || after === '*') return undefined; // nested/uneven runs
      if (/\s/.test(before)) continue;                       // cannot close at all
      // Right-flanking per CommonMark ⇒ marked closes here itself. Hands the
      // whole decision back, so this extension can never override a working span.
      if (!PUNCT_RE.test(before) || after === undefined || /\s/.test(after) || PUNCT_RE.test(after)) {
        return undefined;
      }
      const text = src.slice(2, i);
      if (!text || /\n[ \t]*\n/.test(text) || !CJK_RE.test(text)) return undefined;
      return {
        type: 'strong',
        raw: src.slice(0, i + 2),
        text,
        tokens: this.lexer.inlineTokens(text),
      };
    }
    return undefined;
  },
};

// Applied to the global singleton so chat, the Files/Changed markdown preview,
// the context inspector and copy-as-rich-text all share one del contract.
// The notes instance also escapes raw inline HTML, which would break the chat
// path (it pre-injects task-ref/file-link HTML), so that retune stays local.
marked.use({ tokenizer: doubleTildeDelTokenizer });
marked.use({ tokenizer: cjkAwareUrlTokenizer });
marked.use({ extensions: [cjkStrongExtension] });
marked.use(tableWordsExtension);

// ── Global inline extensions: legacy [id|label] task pills + inline image paths ──
// These mutate the GLOBAL marked singleton, so they apply to EVERY renderer that
// parses through it (chat, session timeline, file preview, context inspector).
// They lived in ChatMessage.tsx historically; they belong here because the
// session renderer depends on them implicitly — removing ChatMessage must not
// change session rendering.

marked.setOptions({
  breaks: true,
  gfm: true,
});

// Task ID pattern with human-readable title: [<id>|<title>]
// e.g. [m1k5q7zr8-a3f1|HomeLab / Fix tax filing] — renders as a clickable pill showing the title
const TASK_ID_TITLED_RE = /\[([a-z0-9]{7,10}-[a-f0-9]{4})\|([^\]]+)\]/;
// ⚠ PERF: marked calls each inline extension's start() once per inline token
// with src = the ENTIRE remaining text. An unbounded scan there is quadratic
// in message size (a 15KB transcript message costs seconds; this froze page
// boot for 10-16s on 2026-07-23). Two rules keep it linear:
//   1. tokenizer() only accepts matches at index 0 → use a ^-anchored twin
//      (O(1) reject instead of scanning the tail).
//   2. start() scans a BOUNDED WINDOW of the tail. When nothing matches in
//      the window, it returns the window boundary as a bogus hint — marked
//      cuts the inlineText token there and calls start() again on the rest,
//      so the lexer advances in ≤window steps (linear total) and a match
//      beyond the window is still found by a later call. Without the bogus
//      hint, inlineText (which does NOT stop at '/') would swallow a
//      special-char-free run past the match and the token would be lost.
const START_SCAN_WINDOW = 2048;
// Slack so a match STARTING inside the window isn't cut mid-path by the slice.
const START_SCAN_SLACK = 1024;
const TASK_ID_TITLED_AT_START_RE = new RegExp(`^${TASK_ID_TITLED_RE.source}`);

/**
 * Bare loopback addresses become links: `localhost:8377`, `127.0.0.1:8000/x`,
 * `0.0.0.0:5173`, `[::1]:3000`. Dev servers print them without a scheme and GFM
 * only autolinks `http(s)://` and `www.`, so the address a session had just
 * started stayed plain text. The result is an ordinary http:// link; the session
 * panel decides at click time whether it opens in the Web view.
 *
 * A port is required (a bare "localhost" is a word), and the address must start
 * a word: `8080:localhost:8080` (an ssh -L spec) and `ws://localhost:1` are left
 * alone, as is `localhost:8080:host:80`. Code spans never reach inline
 * extensions, and nothing links inside a link label (no nested anchors).
 * Registered on BOTH Marked instances.
 */
const BARE_LOOPBACK_AT_START_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?!\d|:\S)(?:[/?#][^\s<>"'`]*)?/i;
const BARE_LOOPBACK_SCAN_RE = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d/i;
/** A char that glues the address to a longer token (scheme, ssh spec, path, word). */
const BARE_LOOPBACK_GLUE_RE = /[\w:/.@\-[]/;
export const bareLoopbackUrlExtension: NonNullable<MarkedExtension['extensions']>[number] = {
  name: 'bareLoopbackUrl',
  level: 'inline',
  start(src: string) {
    // Bounded window (see PERF note above).
    const windowed = src.length > START_SCAN_WINDOW + START_SCAN_SLACK;
    const hay = windowed ? src.slice(0, START_SCAN_WINDOW + START_SCAN_SLACK) : src;
    if (hay.includes(':')) {
      const idx = BARE_LOOPBACK_SCAN_RE.exec(hay)?.index;
      if (idx !== undefined && (!windowed || idx < START_SCAN_WINDOW)) return idx;
    }
    return windowed ? START_SCAN_WINDOW : undefined;
  },
  tokenizer(src, tokens) {
    if (this.lexer.state.inLink) return undefined;
    const m = BARE_LOOPBACK_AT_START_RE.exec(src);
    if (!m) return undefined;
    const last = tokens[tokens.length - 1];
    const prev = last ? last.raw.slice(-1) : '';
    if (prev && BARE_LOOPBACK_GLUE_RE.test(prev)) return undefined;
    // Trailing prose punctuation and emphasis markers (`**localhost:1/x**`)
    // belong to the text around the address, as in marked's own backpedal.
    let raw = trimUrlCjkTail(m[0]);
    for (let prevRaw = ''; prevRaw !== raw;) {
      prevRaw = raw;
      raw = trimTrailingPunctuation(raw.replace(/[*_~'"]+$/, ''));
    }
    // A cut that reached back into the port leaves no address.
    if (!/:\d{2,5}(?:[/?#]|$)/.test(raw)) return undefined;
    return {
      type: 'link',
      raw,
      href: `http://${raw}`,
      title: null,
      text: raw,
      tokens: [{ type: 'text', raw, text: raw, escaped: false }],
    };
  },
};

marked.use({ extensions: [bareLoopbackUrlExtension] });

// Image path patterns that should render as inline <img> tags:
// 1. /api/images/<hash>.ext — uploaded images served by the app
// 2. /api/local-image?path=... — already-proxied local image URLs
// 3. Absolute Unix paths with 2+ segments (/dir/file.png) — local files proxied via /api/local-image
//    Allows spaces in paths (common in macOS screenshots like "Screenshot 2026-02-17 at 11.12.47 PM.png")
const IMAGE_PATH_RE = /(\/api\/(?:images|local-image\?path=)[\w./%?=&-]+\.(?:png|jpe?g|gif|webp)|\/[\w. /-]+\/[\w. -]+\.(?:png|jpe?g|gif|webp))/i;
// Anchored twin for tokenizer() (see PERF note above). The `\/[\w. /-]+\/…`
// alternative backtracks heavily on long path-ish runs (dir listings, file
// dumps); anchoring bounds the scan to the run at src[0] instead of the tail.
const IMAGE_PATH_AT_START_RE = new RegExp(`^${IMAGE_PATH_RE.source}`, 'i');
// Cheap start() precheck: most messages contain no image extension at all —
// a simple alternation test (no backtracking) prunes the expensive scan.
const IMAGE_EXT_HINT_RE = /\.(?:png|jpe?g|gif|webp)/i;
// Global-flag twin for the start() scan loop — lastIndex stepping replaces
// the old slice(offset) loop, which copied the remaining string per step.
const IMAGE_PATH_SCAN_RE = new RegExp(IMAGE_PATH_RE.source, 'ig');

/** Check if a local URL matches an image path that should be rendered inline */
export function isImageHref(href: string): boolean {
  // Only match local paths (starting with /) to avoid hijacking external URLs
  return href.startsWith('/') && IMAGE_PATH_RE.test(href);
}

/** Extract /api/images/... path from a full URL like http://localhost:3456/api/images/xxx.png */
export function extractApiImagePath(href: string): string | null {
  const m = href.match(/\/api\/images\/[\w.%-]+\.(?:png|jpe?g|gif|webp)/i);
  return m ? m[0] : null;
}

/** HTML-escape a string for safe insertion */
export function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Build an inline image tag from an image path. Lazy, like every chat image;
 * one this page already drew is made eager again before its first paint
 * (utils/image-size-hold.ts), so a redrawn reply never shows it blank.
 */
export function renderImageTag(imgPath: string): string {
  const isApiUrl = imgPath.startsWith('/api/');
  const hostParam = fileLinkRenderCtx?.host ? `&host=${encodeURIComponent(fileLinkRenderCtx.host)}` : '';
  const src = isApiUrl ? imgPath : `/api/local-image?path=${encodeURIComponent(imgPath)}${hostParam}`;
  const escapedSrc = escapeHtmlText(src);
  const filename = imgPath.split('/').pop()?.split('?')[0] || imgPath;
  return `<img src="${escapedSrc}" alt="${escapeHtmlText(filename)}" class="inline-image" data-lightbox-src="${escapedSrc}" loading="lazy" />`;
}

/** Build image + caption block: image preview with the path text shown below */
export function renderImageBlock(imgPath: string, captionText: string): string {
  const attrs = fileLinkRenderCtx && !imgPath.startsWith('/api/') ? fileLinkAttrsForDestination(imgPath, fileLinkRenderCtx.cwd) : null;
  const label = escapeHtmlText(captionText).replace(/\//g, '&#47;');
  const caption = attrs
    ? `<a class="inline-image-path file-link" ${attrs} href="#">${label}</a>`
    : imgPath.startsWith('/api/')
      ? `<a class="inline-image-path" href="${escapeHtmlText(imgPath)}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(captionText)}</a>`
      : `<span class="inline-image-path">${escapeHtmlText(captionText)}</span>`;
  return `<span class="inline-image-block">${renderImageTag(imgPath)}${caption}</span>`;
}

/**
 * The in-app render in progress, read by the `link` renderer below to turn a
 * local-path destination into a file-link (and, with a cwd, a relative one).
 *
 * Set by renderMarkdownWithRefs around its marked.parse() call; parsing is
 * synchronous, so one slot is enough. Null on every other path through the
 * shared singleton (copy-as-rich-text, tool results, note previews), which is
 * what keeps in-app anchors out of text that leaves the app.
 */
let fileLinkRenderCtx: { cwd?: string; host?: string; inlineImages?: boolean; idKinds?: IdLinkKinds } | null = null;

export { PARAGRAPH_CLASS };

let paragraphRenders = 0;

/**
 * Run `sanitize` with each <p> it keeps carrying PARAGRAPH_CLASS (RenderMarkdownOptions
 * paragraphClass), added by the sanitizer's own pass over its DOM (the hook below): marked's
 * paragraphs, the ones the model wrote as HTML, and the ones the HTML parser made when a block
 * element inside a paragraph split it. Nothing is parsed again after the sanitizer.
 */
function withParagraphClass<T>(on: boolean, sanitize: () => T): T {
  if (!on) return sanitize();
  paragraphRenders++;
  try {
    return sanitize();
  } finally {
    paragraphRenders--;
  }
}

/** A <p> gets PARAGRAPH_CLASS beside the classes it has; any other element is left as it is. */
export function classParagraph(node: Element): void {
  if (node.nodeName !== 'P') return;
  const was = node.getAttribute('class');
  if (!(was ?? '').split(/\s+/).includes(PARAGRAPH_CLASS)) node.setAttribute('class', was ? `${was} ${PARAGRAPH_CLASS}` : PARAGRAPH_CLASS);
}

marked.use({
  renderer: {
    // Fenced code in the in-app render gets the header (language, Wrap, Copy)
    // and syntax colors (utils/code-block.ts). Every other path through the
    // shared singleton (copy as rich text, tool results) keeps marked's bare
    // <pre><code>: buttons mean nothing outside the app.
    code({ text, lang, escaped, raw }) {
      if (!fileLinkRenderCtx) return false as unknown as string;
      return renderCodeBlockFrame(text, lang, escaped, raw);
    },
    image({ href, text }) {
      if (fileLinkRenderCtx?.inlineImages !== false) return false as unknown as string;
      const attrs = href.startsWith('/api/') ? null : fileLinkAttrsForDestination(href, fileLinkRenderCtx.cwd);
      const label = escapeHtmlText(text || href);
      if (attrs) return `<a class="file-link" ${attrs} href="#">${label}</a>`;
      return `<a href="${escapeHtmlText(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
    // Override codespan renderer: detect image paths inside backtick code spans.
    // Only matches when the entire code span is an image path (avoids false positives
    // on code like `convert /tmp/foo.png to jpg`).
    codespan({ text }) {
      const decoded = text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
      const m = decoded.trim().match(IMAGE_PATH_RE);
      if (fileLinkRenderCtx?.inlineImages !== false && m && m[0] === decoded.trim()) {
        return renderImageBlock(m[1], decoded.trim());
      }
      return false as unknown as string;
    },
    // Override link renderer: an image href renders as image + caption; a LOCAL
    // PATH href renders as the same `a.file-link` a bare path becomes (see
    // fileLinkAttrsForDestination); everything else falls through to marked.
    link({ href, title, tokens }) {
      if (href) {
        if (fileLinkRenderCtx?.inlineImages === false && href.startsWith('/api/')) return false as unknown as string;
        // Check local image paths
        if (fileLinkRenderCtx?.inlineImages !== false && isImageHref(href)) {
          const text = this.parser.parseInline(tokens).replace(/<[^>]*>/g, '');
          const caption = (text && text !== href) ? text : href;
          return renderImageBlock(href, caption);
        }
        // Check full URLs containing /api/images/ (e.g. http://localhost:3456/api/images/xxx.png)
        const apiPath = extractApiImagePath(href);
        if (fileLinkRenderCtx?.inlineImages !== false && apiPath) {
          const text = this.parser.parseInline(tokens).replace(/<[^>]*>/g, '');
          const caption = (text && text !== href) ? text : href;
          return renderImageBlock(apiPath, caption);
        }
        // `[the letter](letter:lt-…)`, `[the card](thread:th-…)`: a link that opens it (utils/id-links.ts).
        const named = fileLinkRenderCtx ? idHref(href, fileLinkRenderCtx.idKinds) : null;
        if (named) {
          let label = this.parser.parseInline(tokens).replace(/<\/?a\b[^>]*>/gi, '');
          if (!label.trim()) label = named.id;
          return idAnchor(named.kind, named.id, label);
        }
        // `href` here is the destination as the author wrote it (marked cleans
        // and percent-encodes only inside its DEFAULT renderer), so the path is
        // compared and stored verbatim.
        const fileAttrs = fileLinkRenderCtx ? fileLinkAttrsForDestination(href, fileLinkRenderCtx.cwd) : null;
        if (fileAttrs) {
          // The label stays markdown (a code-span label renders as <code>), but
          // an anchor already inside it (a task pill injected before marked, or
          // model-written HTML) would nest, and the HTML parser splits nested
          // anchors into an empty file-link plus loose text. Keep its text only.
          let label = this.parser.parseInline(tokens).replace(/<\/?a\b[^>]*>/gi, '');
          if (!label.trim()) label = escapeHtmlText(href);
          const titleAttr = title ? ` title="${escapeHtmlText(title)}"` : '';
          return `<a class="file-link" ${fileAttrs}${titleAttr} href="#">${label}</a>`;
        }
      }
      // marked v15: return false to fall through to the default link renderer
      return false as unknown as string;
    },
  },
  extensions: [
    {
      name: 'taskLink',
      level: 'inline',
      start(src: string) {
        // Bounded window (see PERF note): full-tail scans here are quadratic.
        const windowed = src.length > START_SCAN_WINDOW + START_SCAN_SLACK;
        const hay = windowed ? src.slice(0, START_SCAN_WINDOW + START_SCAN_SLACK) : src;
        // Precheck: no '[' → no possible match in the window; skips the regex.
        if (hay.includes('[')) {
          const idx = hay.match(TASK_ID_TITLED_RE)?.index;
          // Windowed: reject slack-region hits (cut mid-window is unreliable);
          // the boundary hint below re-scans them next round. Unwindowed: hay
          // is the full src, any hit is trustworthy.
          if (idx !== undefined && (!windowed || idx < START_SCAN_WINDOW)) return idx;
        }
        // Nothing in the window: hint the boundary so marked cuts the text
        // token there and re-runs start() on the rest (see PERF note).
        return windowed ? START_SCAN_WINDOW : undefined;
      },
      tokenizer(src: string) {
        // marked v15: start() hints where the token begins, but tokenizer receives
        // src already sliced to that position — match must be at index 0. Use the
        // anchored twin so a non-match rejects in O(1) instead of scanning the tail.
        const match = TASK_ID_TITLED_AT_START_RE.exec(src);
        if (match && match.index === 0) {
          return {
            type: 'taskLink',
            raw: match[0],
            taskId: match[1],
            title: match[2],
          };
        }
      },
      renderer(token) {
        const { taskId, title } = token as unknown as { taskId: string; title: string };
        // Same rule as <task-ref/>: current title from the store first, the
        // bracket's embedded title only as fallback, plain text for no task.
        return taskRefAnchor(taskId, title);
      },
    },
    {
      name: 'imagePath',
      level: 'inline',
      start(src: string) {
        // Bounded window (see PERF note): full-tail scans here are quadratic.
        const windowed = src.length > START_SCAN_WINDOW + START_SCAN_SLACK;
        const hay = windowed ? src.slice(0, START_SCAN_WINDOW + START_SCAN_SLACK) : src;
        // Precheck: no image extension in the window → no possible match. This
        // is the common case; skips the backtracking-prone path regex entirely.
        if (IMAGE_EXT_HINT_RE.test(hay)) {
          // Find first match preceded by whitespace or start-of-text (not
          // mid-URL/code). lastIndex stepping — no per-step slice() copies.
          IMAGE_PATH_SCAN_RE.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = IMAGE_PATH_SCAN_RE.exec(hay)) !== null) {
            // Windowed: slack-region hits defer to the boundary hint (a match
            // cut mid-window is unreliable). Unwindowed: hay is the full src.
            if (windowed && m.index >= START_SCAN_WINDOW) break;
            if (m.index === 0 || /\s/.test(hay[m.index - 1])) return m.index;
            IMAGE_PATH_SCAN_RE.lastIndex = m.index + 1;
          }
        }
        // Nothing in the window: hint the boundary so marked cuts the text
        // token there and re-runs start() on the rest (see PERF note).
        return windowed ? START_SCAN_WINDOW : undefined;
      },
      tokenizer(src: string) {
        // Must match at start of src (marked slices to our start() index) —
        // anchored twin rejects non-matches without scanning the whole tail.
        if (fileLinkRenderCtx?.inlineImages === false) return;
        const match = IMAGE_PATH_AT_START_RE.exec(src);
        if (!match) return;
        return {
          type: 'imagePath',
          raw: match[0],
          path: match[1],
        };
      },
      renderer(token) {
        const { path: imgPath } = token as unknown as { path: string };
        return renderImageBlock(imgPath, imgPath);
      },
    },
  ],
});

/** Task-ref regex: matches <task-ref id="..." label="..."/> or <task-ref id="..."/> */
const TASK_REF_RE = /<task-ref\s+id="([^"]*)"(?:\s+label="([^"]*)")?\s*\/?>/g;
/** Session-ref regex: matches <session-ref id="..." label="..."/> or <session-ref id="..."/> */
const SESSION_REF_RE = /<session-ref\s+id="([^"]*)"(?:\s+label="([^"]*)")?\s*\/?>/g;
/**
 * Project-ref regex — same attribute shape as the two above, but `id` carries the
 * project NAME: a project has no separate identifier (the registry keys on the
 * name), so one shape means one regex per surface instead of a special case.
 */
const PROJECT_REF_RE = /<project-ref\s+id="([^"]*)"(?:\s+label="([^"]*)")?\s*\/?>/g;
/**
 * Source-ref regex: a row picked from an "@" source (Slack, Mail, Notes, ...). `id` is
 * `<source id>:<the source's ref>`; the label is the row's title when it was picked.
 */
const SOURCE_REF_RE = /<source-ref\s+id="([^"]*)"(?:\s+label="([^"]*)")?\s*\/?>/g;

/** `slack:user:U1` → `slack`. */
function sourceIdOf(refId: string): string {
  const i = refId.indexOf(':');
  return i > 0 ? refId.slice(0, i) : refId;
}

function resolveSourceRefDisplay(id: string, label?: string): string {
  return label ? decodeRefAttr(label) : decodeRefAttr(id);
}

/** Legacy bracket ref: [mr9i88ys-87a4|Some Label] → Some Label. */
const LEGACY_REF_RE = /\[([a-z0-9]{7,10}-[a-f0-9]{4})\|([^\]]+)\]/g;

/**
 * Undo the emitter's attribute escaping (taskRefTag escapes `"` → `&quot;`)
 * when a label leaves attribute context. Without this, a title containing a
 * double quote renders as literal `&quot;` in pills and notifications.
 */
function decodeRefAttr(s: string): string {
  return s.replace(/&quot;/g, '"');
}

/**
 * The ONE display-precedence rule for entity refs, shared by every render path
 * so it can't drift: CURRENT title from the entity-label store > the AI's
 * `label` attribute (alias, only a fallback for unresolvable ids) > the id.
 *
 * Escaping split: store titles are raw JSON text and must NOT go through
 * decodeRefAttr (a title legitimately containing the literal `&quot;` would be
 * corrupted); only the label went through taskRefTag's `"` → `&quot;` escaping.
 */
function resolveTaskRefDisplay(id: string, label?: string): string {
  const resolved = resolveTaskToken(id.trim())?.label;
  if (resolved) return resolved.title;
  return label ? decodeRefAttr(label) : id;
}

function resolveSessionRefDisplay(id: string, label?: string): string {
  const resolved = lookupSessionTitle(id);
  if (resolved) return resolved;
  return label ? decodeRefAttr(label) : id;
}

/**
 * A project's display needs no store lookup: `id` already IS the current name, so
 * there is nothing a registry could resolve it to. The optional label is only an
 * alias the emitter chose to show instead.
 */
function resolveProjectRefDisplay(id: string, label?: string): string {
  return projectDisplayName(label ? decodeRefAttr(label) : id);
}

/** Hover text for a task pill: `Project / Title` when resolved, the id when
 *  not (so a stale/fallback pill tells you which id failed to resolve). */
function taskRefHover(id: string): string {
  const resolved = resolveTaskToken(id)?.label;
  if (!resolved) return id;
  return resolved.project ? `${resolved.project} / ${resolved.title}` : resolved.title;
}

/** Pills for bare task ids in rendered output (see bare-task-ids.ts): the same
 *  anchor a `<task-ref/>` becomes, so one click handler and one style serve both.
 *  An in-place link inside code keeps the id text and code styling. */
const bareTaskIdPills: BareTaskIdRenderer = {
  resolve: (token) => {
    const hit = resolveTaskToken(token);
    return hit ? { id: hit.id, title: hit.label.title } : undefined;
  },
  anchor: (id, label, inCode) =>
    `<a href="${taskPath(id)}" class="${inCode ? 'task-link task-link-code' : 'task-link'}" data-task-id="${id}" title="${escapeHtmlText(taskRefHover(id))}">${escapeHtmlText(label)}</a>`,
};

/**
 * Task ids written in already-rendered HTML become pills (bare-task-ids.ts).
 * For a renderer that does not go through renderMarkdownWithRefs (a user bubble
 * kept verbatim, a one-line summary): every chat surface names tasks the same
 * way (tests/web/task-mention-surfaces.test.ts).
 */
export function linkTaskMentions(html: string, mode: BareTaskIdMode = 'pills'): string {
  const normalized = mode === 'pills' ? normalizeTaskAnchorHtml(html, taskRefAnchor) : html;
  return linkBareTaskIds(normalized, bareTaskIdPills, mode);
}

const WHOLE_TASK_TOKEN_RE = new RegExp(`^${TASK_TOKEN_SRC}$`);
const NOT_PILL_RES = [
  /\[[^\[\]\n]*\]\((?:[^()\s]|\([^()\s]*\))*\)/g,
  /https?:\/\/[^\s<>"')\]]+/g,
  /<[^<>\n]+>/g,
];

/**
 * Drop a task title the model wrote beside a mention of the same task, so the
 * pill names it once (task-title-absorb.ts). Runs on the SOURCE, before refs and
 * markdown, for conversation output only (pills); code is left as written,
 * except a code span holding only the id, which is that mention in backticks.
 */
export function absorbWrittenTaskTitles(text: string): string {
  if (text.length < 7 || !/[a-z0-9]{7}/.test(text)) return text;
  const code = codeRegions(text);
  const mentions: WrittenMention[] = [];
  const add = (start: number, end: number, token: string) => {
    const hit = resolveTaskToken(token.trim());
    if (hit) mentions.push({ start, end, titles: pillNames(hit.label.title) });
  };
  // Code, and every ref tag (resolved or not): a bare token inside one is not a mention of its own.
  const blocked: [number, number][] = [...code];
  const taken = (a: number, b: number) => blocked.some(([s, e]) => s < b && a < e);
  for (const [s, e] of code) {
    // An inline code span on one line (a fence holding an id is a block, never a pill).
    if (text.charAt(s) !== '`' || text.slice(s, e).includes('\n')) continue;
    const inner = text.slice(s, e).replace(/^`+|`+$/g, '').trim();
    if (isTaskTokenCandidate(inner) && WHOLE_TASK_TOKEN_RE.test(inner)) add(s, e, inner);
  }
  for (const re of [TASK_REF_RE, LEGACY_REF_RE]) {
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      if (taken(at, at + m[0].length)) continue;
      add(at, at + m[0].length, m[1] ?? '');
      blocked.push([at, at + m[0].length]);
    }
  }
  // Never a pill, so never a mention: a markdown link (its text and destination), a URL, any
  // other tag (its attributes, a session-ref's label).
  for (const re of NOT_PILL_RES) {
    for (const m of text.matchAll(re)) blocked.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  }
  for (const m of text.matchAll(new RegExp(TASK_TOKEN_SRC, 'g'))) {
    const at = m.index ?? 0;
    if (!isTaskTokenCandidate(m[0]) || taken(at, at + m[0].length)) continue;
    add(at, at + m[0].length, m[0]);
  }
  return mentions.length ? absorbWrittenTitles(text, mentions) : text;
}

/**
 * The anchor a written task reference becomes (`<task-ref/>`, `[id|title]`):
 * the task's current title when the id names one; plain text (the written
 * label, else nothing) when the id is empty or the lookup found no task, so a
 * pill never leads nowhere. Undecided (the list has not loaded, the lookup is
 * on its way): the label as a pill, which the lookup's answer re-renders.
 */
function taskRefAnchor(rawId: string, label: string | undefined): string {
  const id = rawId.trim();
  const shown = label ? decodeRefAttr(label) : '';
  if (!id) return escapeHtmlText(shown);
  const hit = resolveTaskToken(id);
  // Not a task in the list, and no lookup will ever name one (not an id shape the server is
  // asked about), or the lookup found nothing.
  if (!hit && (!isTaskLookupToken(id) || isTaskTokenMissing(id))) return escapeHtmlText(shown || id);
  if (!hit) noteUndecidedTaskRef(id);
  const target = hit?.id ?? id;
  const text = hit?.label.title ?? (shown || id);
  return `<a href="${taskPath(target)}" class="task-link" data-task-id="${target}" title="${escapeHtmlText(taskRefHover(target))}">${escapeHtmlText(text)}</a>`;
}

/**
 * Strip entity refs down to plain-text labels (no links) — for plain-text
 * surfaces like the notification feed where anchors can't render. Mirrors the
 * server-side stripEntityRefs (src/utils/entity-refs.ts).
 */
export function stripEntityRefsToText(text: string): string {
  return text
    .replace(TASK_REF_RE, (_m, id: string, label?: string) => resolveTaskRefDisplay(id, label))
    .replace(SESSION_REF_RE, (_m, id: string, label?: string) => resolveSessionRefDisplay(id, label))
    .replace(PROJECT_REF_RE, (_m, id: string, label?: string) => resolveProjectRefDisplay(id, label))
    .replace(SOURCE_REF_RE, (_m, id: string, label?: string) => resolveSourceRefDisplay(id, label))
    .replace(LEGACY_REF_RE, (_m, id: string, label: string) => resolveTaskToken(id)?.label.title ?? label);
}

/**
 * Pull the first session/task id referenced in a text — the deep-link target
 * for a notification whose body is stripped to plain text. Mirrors the
 * server-side extractFirstRefs (src/utils/entity-refs.ts); legacy `[id|label]`
 * refs are skipped on both sides (the bracket form carries no task/session
 * marker, so a link built from one would be a guess). Project refs are skipped
 * too, for the different reason that there is no project route to deep-link to.
 */
export function extractFirstRefIds(text: string): { sessionId?: string; taskId?: string } {
  const out: { sessionId?: string; taskId?: string } = {};
  const sessionMatch = new RegExp(SESSION_REF_RE.source).exec(text);
  if (sessionMatch?.[1]) out.sessionId = sessionMatch[1];
  const taskMatch = new RegExp(TASK_REF_RE.source).exec(text);
  if (taskMatch?.[1]) out.taskId = taskMatch[1];
  return out;
}

/**
 * Convert entity reference XML tags to clickable HTML anchors.
 * Handles both labeled (resolved) and unlabeled (streaming/unresolved) variants.
 */
export function entityRefsToHtml(text: string): string {
  const ranges = codeRegions(text).sort((a, b) => a[0] - b[0]);
  let end = 0;
  const pieces: string[] = [];
  for (const [start, stop] of ranges) {
    pieces.push(entityRefFragment(text.slice(end, start)), text.slice(start, stop));
    end = stop;
  }
  pieces.push(entityRefFragment(text.slice(end)));
  return pieces.join('');
}

function entityRefFragment(text: string): string {
  let result = text;
  // Current title first, decode-then-escape for the label fallback (otherwise
  // `&quot;` double-escapes to a literal `&quot;`); see taskRefAnchor.
  result = result.replace(TASK_REF_RE, (_match, id: string, label?: string) => taskRefAnchor(id, label));
  result = result.replace(SESSION_REF_RE, (_match, id: string, label?: string) => {
    const escaped = escapeHtmlText(resolveSessionRefDisplay(id, label));
    return `<a href="/sessions?id=${id}" class="session-link" data-session-id="${id}" title="${escapeHtmlText(id)}">${escaped}</a>`;
  });
  // A project pill lands on /tasks: there is no per-project route yet, and the
  // name rides `data-project` so the click handler needs no re-parse.
  result = result.replace(PROJECT_REF_RE, (_match, id: string, label?: string) => {
    const escaped = escapeHtmlText(resolveProjectRefDisplay(id, label));
    // `id` IS the project's name and arrives attribute-encoded (`"` → `&quot;`);
    // decode before re-escaping so data-project carries the real name.
    const name = decodeRefAttr(id);
    return `<a href="/tasks" class="project-link" data-project="${escapeHtmlText(name)}" title="${escapeHtmlText(`Project: ${projectDisplayName(name)}`)}">${escaped}</a>`;
  });
  // A source pill is a reference, not a link: the model got its details with the
  // message, and the source (a Slack person, a mail) has no page here to open.
  result = result.replace(SOURCE_REF_RE, (_match, id: string, label?: string) => {
    const source = sourceIdOf(decodeRefAttr(id));
    const escaped = escapeHtmlText(resolveSourceRefDisplay(id, label));
    const name = sourceDisplayName(source);
    return `<span class="source-link" data-source="${escapeHtmlText(source)}" data-source-name="${escapeHtmlText(name)}" aria-label="${escapeHtmlText(`${name}: ${resolveSourceRefDisplay(id, label)}`)}" title="${escapeHtmlText(`${name}: ${resolveSourceRefDisplay(id, label)}`)}">${escaped}</span>`;
  });
  return result;
}

/**
 * Render user message text preserving ALL newlines exactly as typed.
 * Unlike renderMarkdown, this does NOT use the markdown parser — user messages
 * are plain text where every \n must appear as a line break. Multiple consecutive
 * blank lines are preserved (not collapsed into paragraph breaks).
 *
 * Entity refs (<task-ref>, <session-ref>, <project-ref>, <source-ref>) still become pills.
 */
export function renderUserMessage(text: string): string {
  // 1-2. Escape the typed text, and turn each entity ref tag into its pill (or,
  //      for a ref that names nothing, its already-escaped words) on its own, so
  //      neither is escaped twice.
  const escaped = text.split(/(<(?:task|session|project|source)-ref\s(?:[^>"]|"[^"]*")*>)/g).map((part, i) => (
    i % 2 === 1
      ? entityRefsToHtml(part)
      : part
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
  )).join('');

  // 3. Convert every newline to <br> — this is the key: ALL newlines preserved.
  //    Task ids the user typed become pills like everywhere else.
  const withBreaks = linkTaskMentions(escaped.replace(/\n/g, '<br>'));

  // 4. Sanitize
  return DOMPurify.sanitize(withBreaks, {
    ADD_ATTR: ['data-task-id', 'data-session-id'],
    ADD_TAGS: ['br'],
  });
}

/**
 * Convert entity reference XML tags to markdown links.
 * Used by NotesEditor to preprocess pasted/loaded content containing raw XML refs.
 * <task-ref id="X" label="Y"/> → [Y](/tasks/X)
 * <session-ref id="X" label="Y"/> → [Y](/sessions?id=X)
 * <project-ref id="Name"/> → [Name](/tasks)
 */
export function entityRefsToMarkdownLinks(text: string): string {
  let result = text;
  result = result.replace(TASK_REF_RE, (_match, id: string, label?: string) => {
    const display = resolveTaskRefDisplay(id, label).replace(/[\[\]]/g, '\\$&');
    return `[${display}](${taskPath(id)})`;
  });
  result = result.replace(SESSION_REF_RE, (_match, id: string, label?: string) => {
    const display = resolveSessionRefDisplay(id, label).replace(/[\[\]]/g, '\\$&');
    return `[${display}](/sessions?id=${id})`;
  });
  result = result.replace(PROJECT_REF_RE, (_match, id: string, label?: string) => {
    const display = resolveProjectRefDisplay(id, label).replace(/[\[\]]/g, '\\$&');
    return `[${display}](/tasks)`;
  });
  result = result.replace(SOURCE_REF_RE, (_match, id: string, label?: string) => resolveSourceRefDisplay(id, label));
  return result;
}

/** DOMPurify attributes preserved for entity ref, image, and file link rendering */
const SANITIZE_ATTRS = ['data-letter-id', 'data-thread-link', 'data-task-id', 'data-session-id', 'data-project', 'data-source', 'data-source-name', 'data-lightbox-src', 'data-file-path', 'data-file-line', 'data-file-end-line', 'data-rel-path', 'data-cwd', 'loading', 'target', 'rel'];

/**
 * True for an http(s) href that points OUTSIDE the console's own origin.
 * Relative hrefs (`/tasks/…`, `#`), same-origin absolutes, and non-web schemes
 * (mailto:, vscode:) are not external: the first two are in-app navigation, the
 * last is the OS's to route.
 */
export function isExternalHttpHref(href: string): boolean {
  const h = href.trim();
  if (!/^(?:https?:)?\/\//i.test(h)) return false;
  if (typeof window === 'undefined' || !window.location) return true;
  try {
    return new URL(h, window.location.href).origin !== window.location.origin;
  } catch {
    return false;
  }
}

// External links open in a new tab. Neither marked's default link renderer nor
// DOMPurify sets `target`, so a `[docs](https://…)` in a reply navigated the
// console itself away — SPA state, sockets, and the composer draft with it.
// Registered on the shared singleton so every sanitize path in the app (chat,
// tool results, inline summaries, user messages) gets it, not just the one that
// remembered; DOMPurify runs this after its attribute allowlist, so the
// attributes stick even where the caller's ADD_ATTR omits them.
export function markExternalAnchor(node: Element): void {
  if (node.tagName.toUpperCase() !== 'A') return;
  const href = node.getAttribute('href');
  if (!href || !isExternalHttpHref(href)) return;
  node.setAttribute('target', '_blank');
  node.setAttribute('rel', 'noopener noreferrer');
}
// No DOM (a node-env test whose import graph reaches this file): DOMPurify has no hooks to add.
if (DOMPurify.isSupported) DOMPurify.addHook('afterSanitizeAttributes', markExternalAnchor);
// A model-painted background with no text colour inherits Walnut's (light text in
// code blocks and in the dark theme): give it the colour that background needs.
// Inert outside `withReadableInk` (model replies only).
if (DOMPurify.isSupported) DOMPurify.addHook('afterSanitizeAttributes', ensureReadableText);
// Inside withParagraphClass, each <p> the sanitizer keeps carries PARAGRAPH_CLASS (a pipeline
// class: the renaming below keeps it).
if (DOMPurify.isSupported) DOMPurify.addHook('afterSanitizeAttributes', (node) => { if (paragraphRenders > 0) classParagraph(node); });
// Nothing a model writes may open in the top layer or move its host (model-markup-box.ts).
holdMarkupInBox(DOMPurify);

// ── JSON ID pill injection for tool call INPUT/RESULT areas ──

/** Regex for task-ID-bearing keys in JSON: "task_id", "taskId", "parent_task_id" */
const JSON_TASK_ID_RE = /(&quot;(?:task_id|taskId|parent_task_id)&quot;:\s*&quot;)([a-z0-9]{7,10}-[a-f0-9]{4})(&quot;)/g;

/** Regex for session-ID-bearing keys in JSON */
const JSON_SESSION_ID_RE = /(&quot;(?:session_id|sessionId|from_plan|plan_session|exec_session|plan_session_id|exec_session_id)&quot;:\s*&quot;)([^&]+)(&quot;)/g;

/** Regex for bare "id" key when value matches task ID format */
const JSON_BARE_ID_RE = /(&quot;id&quot;:\s*&quot;)([a-z0-9]{7,10}-[a-f0-9]{4})(&quot;)/g;

/**
 * Inject clickable <a> pill tags into HTML-escaped JSON text for task_id and session_id values.
 * Expects the input to be already HTML-escaped (& → &amp;, < → &lt;, " → &quot;).
 */
export function injectJsonIdLinks(escapedText: string): string {
  let result = escapedText;

  // Task ID keys
  result = result.replace(JSON_TASK_ID_RE, (_m, prefix, id, suffix) => {
    return `${prefix}<a class="task-link" data-task-id="${id}" href="${taskPath(id)}">${id}</a>${suffix}`;
  });

  // Session ID keys
  result = result.replace(JSON_SESSION_ID_RE, (_m, prefix, id, suffix) => {
    const display = id.length > 12 ? id.slice(0, 12) + '\u2026' : id;
    return `${prefix}<a class="session-link" data-session-id="${id}" href="/sessions?id=${id}" title="${id}">${display}</a>${suffix}`;
  });

  // Bare "id" key (only task ID format)
  result = result.replace(JSON_BARE_ID_RE, (_m, prefix, id, suffix) => {
    return `${prefix}<a class="task-link" data-task-id="${id}" href="${taskPath(id)}">${id}</a>${suffix}`;
  });

  // file_path / path values — make clickable
  // Matches: "file_path": "/abs/path/to/file.ts", "~/abs/path", or "path": "/abs/path"
  result = result.replace(
    /(&quot;(?:file_path|path)&quot;:\s*&quot;)(~?\/[^&]+?)(&quot;)/g,
    (_m, prefix, filePath, suffix) => {
      return `${prefix}<a class="file-link" data-file-path="${filePath}" href="#">${filePath}</a>${suffix}`;
    },
  );

  return result;
}

/**
 * Render tool result text with both entity-ref XML support AND raw JSON ID pill injection.
 * Pipeline: entityRefsToHtml → injectJsonIdLinks (on the escaped portions) → marked → DOMPurify.
 */
export function renderToolResultWithRefs(text: string): string {
  try {
    // Step 1: Convert <task-ref>/<session-ref> XML to <a> tags
    const withEntityRefs = entityRefsToHtml(text);
    // Step 2: Run marked to get HTML
    const raw = marked.parse(withEntityRefs);
    const html = typeof raw === 'string' ? raw : '';
    // Step 3: Inject JSON ID pills into HTML-escaped JSON values
    // The marked parser will have HTML-escaped the JSON quotes as &quot;
    const withPills = injectJsonIdLinks(html);
    // Step 4: Linkify file paths inside code blocks (tool results are mostly code)
    // Tool output is data: ids keep their text (see BareTaskIdMode).
    const withCodePaths = linkBareTaskIds(linkifyPathsInCode(withPills), bareTaskIdPills, 'links');
    // Step 5: Sanitize. Same posture as renderMarkdownWithRefs' default: no
    // `<form>`/`action`/`formaction` (a submit target navigates the whole app
    // away) and no `<style>` — a tool result is not a place anyone authors CSS
    // for, and one page-author rule in there restyles the console. FORCE_BODY
    // keeps a leading element from being parsed into `<head>` and dropped.
    // A tool's output is markup the app did not write either: its names are renamed (asModelMarkup).
    return asModelMarkup(() => DOMPurify.sanitize(withCodePaths, {
      ADD_ATTR: SANITIZE_ATTRS,
      FORCE_BODY: true,
      // `<dialog>`: the app reads an open one as an overlay that owns the keys (model-names.ts OVERLAY_ROLES).
      FORBID_TAGS: ['form', 'style', 'dialog'],
      FORBID_ATTR: ['action', 'formaction'],
    }));
  } catch {
    // The text as words, as renderMarkdownWithRefs falls back: no posture held half way.
    return DOMPurify.sanitize(escapeHtmlText(text));
  }
}

// ── Code-region detection (shared by every pass that edits markdown SOURCE) ──

/**
 * Byte ranges of `text` that markdown will render as CODE — fenced blocks,
 * indented blocks, and inline spans.
 *
 * Any pass that injects raw HTML into the markdown SOURCE must skip these: HTML
 * placed inside a code region is escaped by marked and surfaces on screen as a
 * literal `<a class="file-link" …>` instead of a link. That was the 2026-07-25
 * bug — the old tracker was a single `/```[\s\S]*?```|`[^`\n]+`/` regex, so a
 * FOUR-backtick fence wrapping inner ``` fences (a very common shape in
 * agent-written docs: "copy this prompt verbatim" blocks) closed at the first
 * inner ```, leaving the rest of the block unprotected.
 *
 * CommonMark rules honored: a fence is 3+ backticks or tildes and is closed only
 * by a fence of the SAME char and at least the same length; an unclosed fence
 * runs to EOF; a backtick fence's info string may not contain a backtick; an
 * indented block needs 4 columns beyond the enclosing list item's content indent.
 */
export function codeRegions(text: string): [number, number][] {
  const ranges = blockCodeRanges(text);
  ranges.push(...inlineCodeRanges(text, ranges));
  return ranges;
}

/** Visual column width of a line's leading whitespace (tab = 4 columns). */
function indentWidth(line: string): number {
  let w = 0;
  for (const ch of line) {
    if (ch === ' ') w += 1;
    else if (ch === '\t') w += 4 - (w % 4);
    else break;
  }
  return w;
}

/** Fenced + indented code blocks, scanned line by line. */
function blockCodeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  let pos = 0;
  let fence: { char: string; len: number; start: number } | null = null;
  // Open indented block: start offset + end of its last non-blank line (trailing
  // blank lines belong to the block only if more code follows).
  let indentStart: number | null = null;
  let indentEnd = 0;
  let prevBlank = true;
  // The previous line is paragraph text that a fence line could continue.
  let prevPara = false;
  // A list item is open (a lazy continuation line keeps it open; marked ends the
  // item at a fence line, so a last-line fence there is a fence).
  let listOpen = false;
  let listBlank = false;
  // Content indent of the innermost open list item — an indented code block
  // inside `- item` starts at 2+4 columns, not 4.
  let listIndent = 0;

  for (const line of text.split('\n')) {
    const lineStart = pos;
    const lineEnd = lineStart + line.length;
    pos = lineEnd + 1; // consumed '\n'
    const blank = line.trim() === '';
    const indent = indentWidth(line);

    if (fence) {
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.len) {
        ranges.push([fence.start, lineEnd]);
        fence = null;
      }
      prevBlank = blank;
      prevPara = false;
      continue;
    }

    // A fence may be indented up to 3 columns past its container's content indent.
    const open = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    // marked lets a fence interrupt a paragraph only when a newline FOLLOWS the
    // fence line, so a closing ``` on the last line, right under prose, stays in
    // the paragraph: there it closes a code span opened mid-line
    // (`did u find it?```go` + `// /abs/x.go:31-34` + "```", the 2026-10-27
    // report). Read as a fence here, the span was unprotected and the path link
    // injected into it came out as escaped `<a class=…>` text.
    const continuesPara = prevPara && !listOpen && lineEnd === text.length;
    if (open && !continuesPara && indent <= listIndent + 3 && !(open[1]![0] === '`' && open[2]!.includes('`'))) {
      if (indentStart !== null) { ranges.push([indentStart, indentEnd]); indentStart = null; }
      fence = { char: open[1]![0]!, len: open[1]!.length, start: lineStart };
      prevBlank = false;
      prevPara = false;
      continue;
    }

    // List bookkeeping: a marker line opens/re-bases the container indent; a
    // non-blank line dedented back to column 0 closes it.
    const li = /^[ \t]*([-*+]|\d{1,9}[.)])([ \t]+)/.exec(line);
    if (li) listIndent = indent + li[1]!.length + li[2]!.length;
    else if (!blank && indent === 0) listIndent = 0;
    if (li) { listOpen = true; listBlank = false; }
    else if (blank) listBlank = listOpen;
    else if (listBlank && indent === 0) listOpen = listBlank = false;

    let codeLine = false;
    if (!blank && indent >= listIndent + 4) {
      if (indentStart !== null) { indentEnd = lineEnd; codeLine = true; }
      else if (prevBlank) { indentStart = lineStart; indentEnd = lineEnd; codeLine = true; }
    } else if (!blank && indentStart !== null) {
      ranges.push([indentStart, indentEnd]);
      indentStart = null;
    }
    // Paragraph text: not a heading, a rule or setext underline, a list marker
    // line (marked ends the item at a fence) or code.
    prevPara = !blank && !codeLine && !li && !/^ {0,3}(?:#{1,6}(?:\s|$)|(?:[-*_][ \t]*){3,}$|(?:=+|-+)[ \t]*$)/.test(line);
    prevBlank = blank;
  }

  if (fence) ranges.push([fence.start, text.length]);
  if (indentStart !== null) ranges.push([indentStart, indentEnd]);
  return ranges;
}

/**
 * Inline code spans outside the block ranges. A run of N backticks is closed by
 * the next run of exactly N; a pair never spans a blank line (an unmatched stray
 * backtick must not swallow the rest of the document).
 */
function inlineCodeRanges(text: string, blocked: [number, number][]): [number, number][] {
  const inBlocked = (i: number) => blocked.some(([s, e]) => i >= s && i < e);
  const runs: { start: number; len: number }[] = [];
  const runRe = /`+/g;
  let m: RegExpExecArray | null;
  while ((m = runRe.exec(text)) !== null) {
    if (!inBlocked(m.index)) runs.push({ start: m.index, len: m[0].length });
  }
  const out: [number, number][] = [];
  let i = 0;
  while (i < runs.length) {
    const open = runs[i]!;
    // Bound the closer search to the current paragraph. Besides matching
    // CommonMark (a span can't cross a blank line), this keeps the scan from
    // going quadratic on a doc full of unmatched backticks — the whole-array
    // rescan-per-run was the same shape as the 2026-07-23 boot freeze.
    const brk = text.indexOf('\n\n', open.start);
    const paraEnd = brk === -1 ? text.length : brk;
    let j = i + 1;
    while (j < runs.length && runs[j]!.start < paraEnd && runs[j]!.len !== open.len) j++;
    const close = j < runs.length && runs[j]!.start < paraEnd ? runs[j] : undefined;
    if (close) {
      out.push([open.start, close.start + close.len]);
      i = j + 1;
    } else {
      i++;
    }
  }
  return out;
}

// ── File path detection & linkification ──

/** Image extensions to exclude from file-path linkification */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'tiff']);

/** Common code/text extensions that indicate a real file path */
const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'yaml', 'yml', 'toml',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'cpp', 'h', 'hpp',
  'css', 'scss', 'less', 'html', 'xml', 'sql', 'graphql', 'proto',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'md', 'mdx', 'txt', 'log', 'csv', 'tsv', 'env', 'conf', 'cfg', 'ini',
  'lock', 'gitignore', 'dockerignore', 'editorconfig',
  'dockerfile', 'makefile',
  // Media — clickable so the FileViewer can play them inline (video/audio player)
  'mp4', 'm4v', 'webm', 'mov', 'mp3', 'wav', 'm4a', 'ogg',
]);
// The absolute path shape (PATH_SEG, ABS_START, POS_SUFFIX_SRC, ABS_FILE_RE_SRC,
// …) lives in src/lib/path-ref-patterns.ts, shared with the server's letter
// body linker; every rule and its reasons are documented there.

/** `data-file-line` (+ `data-file-end-line` for a range) for a parsed position.
 *  A column (`:42:7`, `(42,7)`) lands on its line: the viewer has no column. */
function lineAttrs(ref: Pick<ParsedRef, 'line' | 'endLine'>): string {
  if (!ref.line) return '';
  const end = ref.endLine && ref.endLine > ref.line ? ` data-file-end-line="${ref.endLine}"` : '';
  return ` data-file-line="${ref.line}"${end}`;
}

/** Anchor attributes for a POS_SUFFIX_SRC capture, read with the path parser. */
function positionAttrs(suffix: string | undefined): string {
  return suffix ? lineAttrs(parsePathRef(`x${suffix}`)) : '';
}


// ── Markdown links whose destination is a LOCAL path ──
//
// `[eventprocessor.go:58-75](/repo/pkg/eventprocessor.go#L58)` is how a model
// cites a file when it wants a label of its own: the path is the destination.
// Two things went wrong with that shape (2026-09-15 report, both markdown and
// rich mode). First, the absolute-path pass below saw the path inside the
// parentheses and wrapped it in an anchor, so marked received
// `[label](<a …>/repo/…</a>#L58)`, no longer link syntax, and printed the
// brackets, the parentheses and `#L58` as literal text around a bare path link.
// Second, even had marked parsed it, the result would have been a plain
// `<a href="/repo/…">`, which the click handler does not know; clicking one is a
// real page navigation (the SPA reloads on that URL and drops its panels).
//
// The work is split so that marked keeps owning its own grammar:
//   · filePathsToHtml only FENCES: it finds the spans that marked will read as a
//     link, image or reference definition (markdownLinkSpans) and keeps the path
//     passes out of them, so the destination reaches marked intact. The fence
//     is a shape test, not a grammar: it errs toward fencing too much, which at
//     worst leaves a path un-linkified, never a link broken.
//   · the `link` renderer override (top of file) decides what a parsed
//     destination IS, with fileLinkAttrsForDestination. Nested-bracket labels,
//     angle-bracket destinations, escapes, titles and reference-style links all
//     arrive already parsed, exactly as marked understands them.
// Every other link (http, mailto, `#anchor`, an in-app route such as `/tasks`)
// falls through to marked's default anchor, and a path inside ITS label is left
// alone too: `[/src/x.ts](https://github.com/…/x.ts)` must stay one external
// link, not an anchor nested inside an anchor (the HTML parser splits those apart
// and the label reads as two links).

// A label with one level of nested brackets (`[a [b] c]`); every alternative is
// decided by its first character, so an unclosed run cannot backtrack.
const MD_LINK_LABEL = `!?\\[(?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\])*\\]`;
// CommonMark's destination: `<…>`, or a run without spaces holding one level of
// balanced parentheses. Spaces outside `<…>` make marked reject the link, in
// which case the text stays literal and the paths in it are linkified as before.
const MD_LINK_DEST = `<[^<>\\n]*>|[^\\s()]*(?:\\([^\\s()]*\\)[^\\s()]*)*`;
const MD_LINK_TITLE = `(?:[ \\t]+(?:"[^"\\n]*"|'[^'\\n]*'|\\([^()\\n]*\\)))?`;
const MD_LINK_SPAN_RE_SRC = `${MD_LINK_LABEL}\\([ \\t]*(?:${MD_LINK_DEST})${MD_LINK_TITLE}[ \\t]*\\)`;
// A link still streaming in: its closing parenthesis has not arrived, and until
// it does the half-written destination must not become a link to a prefix of
// the path (a click during that frame would open the wrong directory).
const MD_LINK_TAIL_RE_SRC = `${MD_LINK_LABEL}\\([ \\t]*(?:<[^<>\\n]*|[^\\s()]*)$`;
// `[ref]: /path` definitions, which marked resolves for `[label][ref]`.
const MD_REF_DEF_RE_SRC = `^ {0,3}\\[[^\\]\\n]+\\]:[ \\t]*(?:<[^<>\\n]*>|\\S+)[^\\n]*$`;

/** Byte ranges of `text` that marked will read as a link, image or reference
 *  definition (code regions excluded by the caller). */
function markdownLinkSpans(text: string, skip: (idx: number) => boolean): [number, number][] {
  const spans: [number, number][] = [];
  const add = (re: RegExp) => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (!skip(m.index)) spans.push([m.index, m.index + m[0].length]);
      if (m[0].length === 0) re.lastIndex++;
    }
  };
  add(new RegExp(MD_LINK_SPAN_RE_SRC, 'g'));
  add(new RegExp(MD_REF_DEF_RE_SRC, 'gm'));
  const tail = new RegExp(MD_LINK_TAIL_RE_SRC).exec(text);
  if (tail && !skip(tail.index)) spans.push([tail.index, text.length]);
  return spans;
}

/**
 * The anchor attributes a markdown link DESTINATION maps to, or null when it is
 * not a local path: a URL, an in-page anchor, a query, a traversal, a relative
 * path with no cwd to resolve against, or too little to go on.
 *
 * Floors follow the bare-path passes (a file needs a directory above it, an
 * absolute directory three segments, an extensionless segment only the
 * characters Pass 1b accepts), so `/tasks/<id>` and `/apps/<app>~main/inbox`
 * stay in-app routes. Two deliberate differences, both because the alternative
 * for an EXPLICIT link is a page navigation rather than "not a link": a relative
 * directory needs two segments, not three, and an image marked does not render
 * inline (svg, ico, …) opens in the Files panel instead of nowhere. A single
 * segment (`README.md`) is still declined: the host resolver keeps one directory
 * of context for multi-segment references and would answer a bare name with
 * any same-named file in the tree.
 */
function fileLinkAttrsForDestination(rawDest: string, cwd?: string): string | null {
  // Whether the destination is a local path at all, and the absolute floors, are
  // shared with the server's letter body linker (src/lib/path-destination.ts).
  const d = localDestination(rawDest);
  if (!d) return null;
  const { path: p, segs, leaf, hasExt } = d;
  const lineAttr = lineAttrs(d);
  if (d.absolute) {
    const path = absoluteDestinationPath(d);
    if (!path) return null;
    return `data-file-path="${escapeHtmlText(path)}"${lineAttr}`;
  }
  if (!cwd) return null;
  let rel: string | null = null;
  const ext = hasExt ? leaf.split('.').pop()!.toLowerCase() : '';
  if (hasExt) {
    if (segs.length >= 2 && CODE_EXTENSIONS.has(ext)) rel = p;
  } else if (segs.length >= 2 && segs.every((s) => /^[\w@][\w@.+-]*$/.test(s))) {
    rel = p.replace(/\/+$/, '');
  }
  if (!rel) return null;
  return `data-rel-path="${escapeHtmlText(rel.replace(/^\.\//, ''))}" data-cwd="${escapeHtmlText(cwd)}"${lineAttr}`;
}

/** The rest of a text from an opener when that rest is a tag not closed yet: a name, then
 *  attributes, the last value maybe still open, and nothing after them. */
const UNFINISHED_TAG_RE = /<\/?[A-Za-z][\w-]*(?:\s+[A-Za-z:_][\w.:-]*(?:\s*=\s*(?:"[^"]*"?|'[^']*'?|[^\s"'=<>`]+))?)*\s*\/?$/y;

/** Where a tag still arriving at the end of `text` starts, else -1. Only the last paragraph is
 *  searched: a tag never spans a blank line. A comparison (`n<max then src/a.ts`) is no tag. */
function unfinishedTagStart(text: string, isInCode: (idx: number) => boolean): number {
  const from = text.lastIndexOf('\n\n') + 1;
  for (let at = text.indexOf('<', from); at !== -1; at = text.indexOf('<', at + 1)) {
    if (isInCode(at)) continue;
    if (text.startsWith('<!--', at)) {
      if (text.indexOf('-->', at + 4) < 0) return at;
      continue;
    }
    UNFINISHED_TAG_RE.lastIndex = at;
    if (UNFINISHED_TAG_RE.test(text)) return at;
  }
  return -1;
}

/**
 * Convert file paths in text to clickable <a class="file-link"> elements.
 * Runs as a preprocessing step before marked.parse().
 *
 * Two-pass approach:
 * 1. Absolute paths: /dir/dir/file.ext (with optional :line suffix)
 * 2. Relative paths with extension: dir/file.ext (needs sessionCwd to resolve)
 *
 * Exclusions: URLs, image paths, code fences, already-linked text, and the
 * label and destination of every markdown link (see markdownLinkSpans).
 */
export function filePathsToHtml(text: string, sessionCwd?: string, inlineImages = true): string {
  // Code regions (fenced/indented blocks + inline spans) are off-limits: raw HTML
  // injected there gets escaped by marked and shows as literal tags. linkifyPathsInCode
  // handles those AFTER parsing, where escaping is no longer a hazard.
  const fenceRanges = codeRegions(text);
  // Match marked's tag grammar at each opener without slicing the remaining reply.
  const tagRule = new RegExp(Lexer.rules.inline.normal.tag.source.replace(/(^|\|)\^/g, '$1'), 'y');
  const htmlRanges: [number, number][] = [];
  for (let at = text.indexOf('<'); at !== -1; at = text.indexOf('<', at + 1)) {
    tagRule.lastIndex = at;
    const tag = tagRule.exec(text);
    if (tag?.index !== at) continue;
    htmlRanges.push([at, at + tag[0].length]);
    at += tag[0].length - 1;
  }
  const existingAnchors = anchorRanges(text);
  const sourceRefs: [number, number][] = [];
  for (const part of splitHtml(text)) {
    if (!part.tag || !/^<span\b/i.test(part.s) || !/\bclass="source-link"/.test(part.s)) continue;
    const end = text.indexOf('</span>', part.at + part.s.length);
    if (end !== -1) sourceRefs.push([part.at, end + 7]);
  }

  const isInFence = rangeIndex(fenceRanges).holds;

  // Track full URL ranges so a path SEGMENT inside a URL is never linkified —
  // e.g. https://host/packages/--/x/task.md must stay one URL, not become a
  // clickable "/x/task.md". The old `:// in preceding 3 chars` check only caught
  // the segment right after `://`, missing deeper segments.
  const urlRanges: [number, number][] = [];
  const urlRe = /https?:\/\/[^\s"'`<>)]+/g;
  let um: RegExpExecArray | null;
  while ((um = urlRe.exec(text)) !== null) urlRanges.push([um.index, um.index + um[0].length]);
  const isInUrl = rangeIndex(urlRanges).holds;

  // Spans marked will read as a link, image or reference definition (label and
  // destination). The passes never inject inside one; the `link` renderer
  // decides what each destination is once marked has parsed it.
  const isInLink = rangeIndex(markdownLinkSpans(text, isInFence)).holds;

  // marked's grammar above matches only a finished tag; a reply still streaming can end inside
  // an unfinished one (`<img src="/tmp/a.png`), whose attribute a link would break the same way.
  const unfinishedTag = unfinishedTagStart(text, isInFence);

  // Each check answers in log time: a reply with thousands of paths, tags or links stays linear.
  const inHtml = rangeIndex(htmlRanges);
  const inAnchor = rangeIndex(existingAnchors);
  const inSourceRef = rangeIndex(sourceRefs);
  function shouldSkip(matchIdx: number, matchStr: string): boolean {
    if (isInFence(matchIdx)) return true;
    if (isInUrl(matchIdx)) return true;
    if (isInLink(matchIdx)) return true;
    const matchEnd = matchIdx + matchStr.length;
    if (inHtml.overlaps(matchIdx, matchEnd)) return true;
    if (inAnchor.overlaps(matchIdx, matchEnd)) return true;
    if (inSourceRef.overlaps(matchIdx, matchEnd)) return true;
    if (unfinishedTag >= 0 && matchEnd > unfinishedTag) return true;
    return false;
  }

  const replacements: { start: number; end: number; replacement: string }[] = [];
  let m: RegExpExecArray | null;

  // Pass 1: Absolute paths — /dir/file.ext, ~/dir/file.ext, optional :42 suffix.
  // Negative lookbehind: leading `/` must NOT be preceded by a word char or another `/`.
  // This prevents matching mid-path substrings like `/providers/foo.ts` from `src/providers/foo.ts`.
  // The optional `~/` prefix keeps home-relative paths intact (`~` would otherwise be
  // dropped, both visually and from data-file-path — backend expands `~`).
  // Segments may contain spaces (Title Case chunks) — see ABS_FILE_RE_SRC.
  const absRe = new RegExp(ABS_FILE_RE_SRC, 'g');
  while ((m = absRe.exec(text)) !== null) {
    const fullMatch = m[0];
    const filePath = m[1];

    if (shouldSkip(m.index, fullMatch)) continue;
    if (filePath.startsWith('/api/')) {
      if (!inlineImages) replacements.push({ start: m.index, end: m.index + fullMatch.length, replacement: `<a href="${escapeHtmlText(filePath)}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(fullMatch).replace(/\//g, '&#47;')}</a>` });
      continue;
    }

    if (inlineImages && IMAGE_PATH_RE.test(filePath)) {
      replacements.push({ start: m.index, end: m.index + fullMatch.length, replacement: renderImageBlock(filePath, fullMatch) });
      continue;
    }

    const replacement = `<a class="file-link" data-file-path="${filePath}"${positionAttrs(m[2])} href="#">${fullMatch}</a>`;
    replacements.push({ start: m.index, end: m.index + fullMatch.length, replacement });
  }

  // Pass 1b: Absolute DIRECTORY paths (no file extension) — /dir/sub/leaf.
  // Requires ≥3 segments to avoid matching short prose-y roots like "/usr/bin".
  // Skips anything already linkified by Pass 1 (overlap check) and URLs/fences.
  // A pass's own matches never overlap each other: each checks the passes before it.
  let taken = rangeIndex(replacements.map((r) => [r.start, r.end] as const));
  const absDirRe = new RegExp(`${ABS_START}(~?\\/(?:[\\w@.+-]+\\/){2,}[\\w@.+-]+)\\/?(?=[\\s,;)"'\`\\]<]|$)`, 'g');
  while ((m = absDirRe.exec(text)) !== null) {
    const dirPath = m[1];
    if (shouldSkip(m.index, dirPath)) continue;
    // Skip if it has a file extension (Pass 1 owns those) or overlaps a prior match
    const leaf = dirPath.split('/').pop() ?? '';
    if (leaf.includes('.')) continue;
    const start = m.index;
    const end = m.index + dirPath.length;
    if (taken.overlaps(start, end)) continue;
    const replacement = `<a class="file-link" data-file-path="${dirPath}" href="#">${dirPath}</a>`;
    replacements.push({ start, end, replacement });
  }

  // Pass 2: Relative paths with extension — dir/file.ext or ./file.ext:42
  // Only linkify if sessionCwd is available (needed to resolve absolute path)
  if (sessionCwd) {
    taken = rangeIndex(replacements.map((r) => [r.start, r.end] as const));
    const relRe = new RegExp(`(?:^|[\\s"'\`(>])((\\.\\/|[\\w@][\\w@.+-]*\\/)+[\\w@.+-]+\\.(\\w+))${POS_SUFFIX_SRC}`, 'gm');
    while ((m = relRe.exec(text)) !== null) {
      // m[1] = the path, m[3] = extension, m[4] = position suffix
      const pathPart = m[1];
      const ext = m[3]?.toLowerCase();
      const suffix = m[4] ?? '';

      if (!ext || IMAGE_EXTENSIONS.has(ext)) continue;
      if (!CODE_EXTENSIONS.has(ext)) continue;

      // Calculate the actual match position (m[1] may start after whitespace)
      const pathStart = m.index + m[0].indexOf(pathPart);
      const fullEnd = pathStart + pathPart.length + suffix.length;

      if (shouldSkip(pathStart, pathPart)) continue;

      // Skip if this overlaps with an already-found absolute path
      if (taken.overlaps(pathStart, fullEnd)) continue;

      // Carry rel+cwd instead of pre-joining: the path may live in a sibling
      // package, so resolution (cwd → walk up → repo root) happens on click.
      const relClean = pathPart.replace(/^\.\//, '');
      const replacement = `<a class="file-link" data-rel-path="${relClean}" data-cwd="${sessionCwd}"${positionAttrs(suffix)} href="#">${pathPart}${suffix}</a>`;
      replacements.push({ start: pathStart, end: fullEnd, replacement });
    }

    // Pass 2b: Relative DIRECTORY / extensionless paths below cwd — e.g.
    // packages/services/some-team/SomeService.
    // Claude frequently emits package-relative paths with no leading ./ and no
    // extension. Require ≥3 segments to avoid prose like "and/or/maybe". Resolved
    // against cwd; if it doesn't exist the explorer just shows "not found".
    taken = rangeIndex(replacements.map((r) => [r.start, r.end] as const));
    const relDirRe = /(?:^|[\s"'`(>])((?:[\w@][\w@.+-]*\/){2,}[\w@][\w@.+-]*)\/?(?=[\s,;)"'`\].<]|$)/gm;
    while ((m = relDirRe.exec(text)) !== null) {
      // Trim a trailing sentence period the greedy class may have swallowed
      // (e.g. "…/SomeService." → drop the final ".").
      const pathPart = m[1].replace(/\.+$/, '');
      const leaf = pathPart.split('/').pop() ?? '';
      if (leaf.includes('.')) continue; // files-with-ext belong to Pass 2
      if (pathPart.split('/').length < 3) continue; // trim may have dropped a segment
      const pathStart = m.index + m[0].indexOf(pathPart);
      const fullEnd = pathStart + pathPart.length;
      if (shouldSkip(pathStart, pathPart)) continue;
      if (taken.overlaps(pathStart, fullEnd)) continue;
      const replacement = `<a class="file-link" data-rel-path="${pathPart}" data-cwd="${sessionCwd}" href="#">${pathPart}</a>`;
      replacements.push({ start: pathStart, end: fullEnd, replacement });
    }
  }

  // The replacements never overlap: join the text between them once, in order (slicing the
  // whole reply once per replacement cost the square of its length).
  replacements.sort((a, b) => a.start - b.start);
  const out: string[] = [];
  let pos = 0;
  for (const r of replacements) {
    out.push(text.slice(pos, r.start), r.replacement);
    pos = r.end;
  }
  out.push(text.slice(pos));
  return out.join('');
}

/** Complete `<a …>…</a>` pairs in `html`, in document order. A self-closing
 *  `<a …/>` is not an open (it would pair with some later, unrelated `</a>`). */
function anchorPairRanges(html: string): [number, number][] {
  const ranges: [number, number][] = [];
  const re = /<a(?:>|\s[^>]*[^/>]>)[\s\S]*?<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

/**
 * Linkify file paths that ended up *inside* <code> blocks after marked ran.
 * filePathsToHtml() deliberately skips code fences (injecting <a> before marked
 * would get HTML-escaped), so this post-pass handles inline `code` and fenced
 * blocks. Operates on the already-escaped inner text of each <code> element.
 */
function linkifyPathsInCode(html: string, sessionCwd?: string): string {
  // A code span that IS an anchor's text (`` [`src/x.ts`](…) ``, which marked has
  // already wrapped in <a>) must not grow a second anchor inside the first: the
  // HTML parser splits nested anchors and the visible text ends up in the inner
  // one. Complete `<a>…</a>` pairs only, found once up front and consumed in
  // document order: a running open/close count would latch on a self-closing
  // `<a/>`, an anchor still streaming, or a stray `</a>` in model-written HTML,
  // and silently stop linkifying every code span after it.
  const enclosing = anchorPairRanges(html);
  let nextAnchor = 0;
  return html.replace(/(<code[^>]*>)([\s\S]*?)(<\/code>)/g, (full, open: string, inner: string, close: string, offset: number) => {
    while (nextAnchor < enclosing.length && enclosing[nextAnchor]![1] <= offset) nextAnchor++;
    const a = enclosing[nextAnchor];
    if (a && a[0] < offset && offset < a[1]) return full;
    if (inner.includes('<a ')) return full; // already linkified
    let changed = false;

    // Track URL ranges (http(s)://…) so we never linkify a path SEGMENT inside a
    // URL — e.g. https://host/packages/--/x/task.md must stay a single URL, not a
    // clickable "/x/task.md" file link. Matches against the escaped inner text.
    const urlRanges: [number, number][] = [];
    const urlRe = /https?:\/\/[^\s"'`<>]+/g;
    let um: RegExpExecArray | null;
    while ((um = urlRe.exec(inner)) !== null) urlRanges.push([um.index, um.index + um[0].length]);
    const protectedRanges = [...urlRanges, ...escapedTagAttrRanges(inner)];
    const inUrl = (idx: number) => protectedRanges.some(([s, e]) => idx >= s && idx < e);

    // Absolute paths: /dir/file.ext(:line) — space-in-segment rules per ABS_FILE_RE_SRC
    const absRe = new RegExp(ABS_FILE_CODE_RE_SRC, 'g');
    let out = inner.replace(absRe, (m, filePath: string, suffix: string | undefined, offset: number) => {
      if (inUrl(offset)) return m;
      changed = true;
      return `<a class="file-link" data-file-path="${filePath}"${positionAttrs(suffix)} href="#">${m}</a>`;
    });

    // Anchors created by earlier passes contain the path in BOTH the attr and the
    // display text; spaced paths break mid-anchor for the dir/rel regexes, so any
    // match inside an existing <a>…</a> must be skipped (nested anchors = broken DOM).
    const anchorRanges = (s: string): [number, number][] => {
      const ranges: [number, number][] = [];
      const aRe = /<a\b[^>]*>[\s\S]*?<\/a>/g;
      let am: RegExpExecArray | null;
      while ((am = aRe.exec(s)) !== null) ranges.push([am.index, am.index + am[0].length]);
      return ranges;
    };

    // Absolute DIRECTORY paths (no extension, ≥3 segments) — open the folder.
    {
      const urlR: [number, number][] = [];
      urlRe.lastIndex = 0;
      while ((um = urlRe.exec(out)) !== null) urlR.push([um.index, um.index + um[0].length]);
      const aR = anchorRanges(out);
      const protectedRanges = [...urlR, ...aR, ...escapedTagAttrRanges(out)];
      const inU = (idx: number) => protectedRanges.some(([s, e]) => idx >= s && idx < e);
      const absDirRe = new RegExp(`${ABS_START_CODE}(~?\\/(?:[\\w@.+-]+\\/){2,}[\\w@.+-]+)\\/?(?=[\\s,;)"'\`\\]<]|$)`, 'g');
      out = out.replace(absDirRe, (m, dirPath: string, offset: number) => {
        if (inU(offset)) return m;
        if (m.includes('file-link')) return m;
        const leaf = dirPath.split('/').pop() ?? '';
        if (leaf.includes('.')) return m;
        changed = true;
        return `<a class="file-link" data-file-path="${dirPath}" href="#">${dirPath}</a>`;
      });
    }

    // Relative paths (needs cwd to resolve): dir/file.ext or ./file.ext(:line)
    if (sessionCwd) {
      // URL offsets shift after the abs pass rewrites text; recompute against `out`.
      const urlRanges2: [number, number][] = [];
      urlRe.lastIndex = 0;
      while ((um = urlRe.exec(out)) !== null) urlRanges2.push([um.index, um.index + um[0].length]);
      const aR2 = anchorRanges(out);
      const protectedRanges = [...urlRanges2, ...aR2, ...escapedTagAttrRanges(out)];
      const inUrl2 = (idx: number) => protectedRanges.some(([s, e]) => idx >= s && idx < e);

      const relRe = new RegExp(`(^|[\\s"'\`(>])((?:\\.\\/|[\\w@][\\w@.+-]*\\/)+[\\w@.+-]+\\.(\\w+))${POS_SUFFIX_SRC}`, 'g');
      out = out.replace(relRe, (m, lead: string, pathPart: string, ext: string, suffix: string | undefined, offset: number) => {
        if (inUrl2(offset)) return m;
        const e = ext?.toLowerCase();
        if (!e || IMAGE_EXTENSIONS.has(e) || !CODE_EXTENSIONS.has(e)) return m;
        // Don't re-wrap something already turned into an anchor by the abs pass
        if (m.includes('file-link')) return m;
        changed = true;
        // Carry rel+cwd; resolution (sibling pkg / repo root) happens on click.
        const relClean = pathPart.replace(/^\.\//, '');
        return `${lead}<a class="file-link" data-rel-path="${relClean}" data-cwd="${sessionCwd}"${positionAttrs(suffix)} href="#">${pathPart}${suffix ?? ''}</a>`;
      });
    }

    // Linkify full URLs as external links ("render all", not a partial file link).
    // Runs last; file passes left URL text intact, and our file-link anchors carry
    // no http (data-file-path is a fs path), so this won't touch them. Same CJK
    // cut as the autolink tokenizer — code often quotes URLs inside CJK prose.
    const urlProtectedRanges = [...anchorRanges(out), ...escapedTagAttrRanges(out)];
    out = out.replace(/https?:\/\/[^\s"'`<>]+/g, (url, offset: number) => {
      if (urlProtectedRanges.some(([start, end]) => offset >= start && offset < end)) return url;
      const cut = trimUrlCjkTail(url);
      if (cut.length <= 'https://'.length) return url;
      changed = true;
      const rest = url.slice(cut.length);
      return `<a href="${cut}" target="_blank" rel="noopener noreferrer">${cut}</a>${rest}`;
    });

    return changed ? open + out + close : full;
  });
}

/**
 * Strip tool-call syntax the model occasionally leaks into plain assistant TEXT.
 *
 * The model sometimes emits a literal `<invoke name="X">…<parameter …>…</parameter></invoke>`
 * block as prose right before the real `tool_use` block. Left in, marked passes the
 * unknown tags through and DOMPurify strips `<invoke>`/`<parameter>`, dumping the raw
 * multiline command as flat text and breaking layout. The real tool call still renders
 * from its own block, so the leaked copy is pure noise — remove it.
 *
 * Code fences are protected so a legit sample that *shows* this syntax survives.
 */
export function stripLeakedToolCalls(text: string): string {
  if (!text.includes('invoke')) return text;

  const fenceRanges = codeRegions(text);
  const inFence = (i: number) => fenceRanges.some(([s, e]) => i >= s && i < e);

  const removals: [number, number][] = [];
  const blockRe = /<(?:antml:)?invoke\b[^>]*>[\s\S]*?<\/(?:antml:)?invoke>/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(text)) !== null) {
    if (!inFence(m.index)) removals.push([m.index, m.index + m[0].length]);
  }
  // Streaming mid-leak: an open <invoke …> with no closer yet → drop to end of text.
  if (removals.length === 0) {
    const openRe = /<(?:antml:)?invoke\b[^>]*>[\s\S]*$/;
    const om = openRe.exec(text);
    if (om && !inFence(om.index)) removals.push([om.index, text.length]);
  }
  if (removals.length === 0) return text;

  removals.sort((a, b) => b[0] - a[0]);
  let result = text;
  for (const [s, e] of removals) result = result.slice(0, s) + result.slice(e);
  // Collapse blank-line/whitespace debris left behind by the removed block.
  return result.replace(/\s+$/, '').replace(/\n{3,}/g, '\n\n');
}

/**
 * Render markdown text with entity ref support and file path linkification.
 * Preprocesses <task-ref> and <session-ref> XML tags into clickable HTML anchors,
 * converts file paths to clickable links (including inside code blocks),
 * then runs marked.parse() + DOMPurify.sanitize().
 */
/** The page the rendered HTML lives in: a relative URL in it resolves against this. */
function pageBase(): URL {
  try {
    const href = (globalThis as { location?: { href?: string } }).location?.href;
    if (href && /^https?:/i.test(href)) return new URL(href);
  } catch { /* no page */ }
  return new URL('http://walnut.invalid/');
}

/**
 * A URL one of the server's host-file routes answers, read the way
 * that route reads it: `/api/local-image`, `/api/file-content` and
 * `/api/v1/file-content` take `?path=&host=` (Express 5's simple query parser:
 * a key given twice is an array, which those routes read as no host, i.e. this
 * machine); `/api/v1/media` takes `?path=&session=`; `/api/file-raw/<host>/<path…>`
 * names its host in the first segment (src/web/routes/file-raw.ts). Express
 * routes ignore case and a trailing slash, and the browser normalises dots,
 * backslashes, tabs and newlines before the request, so the check runs on the
 * parsed URL. A written origin cannot pick another server or alias. File metadata
 * routes may become click-to-open paths, never automatic resource loads.
 * `path` is null when the route would refuse the request.
 */
type HostFileRef = { url: URL; route: 'query' | 'media' | 'raw' | 'blocked'; path: string | null; host: string; hostSegment?: number };

function hostFileRef(value: string, base: URL = pageBase()): HostFileRef | null {
  const v = value.replace(/[\t\n\r]/g, '');
  if (!/api/i.test(v)) return null;
  let url: URL;
  try { url = new URL(v.trim(), base); } catch { return null; }
  const p = url.pathname.toLowerCase().replace(/\/+$/, '');
  const one = (name: string) => { const all = url.searchParams.getAll(name); return all.length === 1 ? all[0]! : null; };
  if (p === '/api/local-image' || p === '/api/file-content' || p === '/api/v1/file-content') {
    return { url, route: 'query', path: one('path'), host: one('host') ?? '' };
  }
  if (p === '/api/v1/media') return { url, route: 'media', path: one('path'), host: '' };
  if (/^\/api\/(?:v1\/)?(?:files|file-history)(?:\/|$)/.test(p)) {
    return { url, route: 'blocked', path: one('path') ?? one('ref'), host: one('host') ?? '' };
  }
  const hostSegment = p.startsWith('/api/file-raw/') ? 3 : p.startsWith('/api/v1/file-raw/') ? 4 : null;
  if (hostSegment === null) return null;
  const segs = url.pathname.split('/').slice(hostSegment);
  try {
    const host = decodeURIComponent(segs[0] ?? '');
    const rest = segs.slice(1).map(decodeURIComponent).join('/');
    if (!rest.replace(/\/+/g, '')) return { url, route: 'raw', path: null, host, hostSegment };
    return { url, route: 'raw', path: rest === '~' || rest.startsWith('~/') ? rest : '/' + rest.replace(/^\/+/, ''), host, hostSegment };
  } catch {
    return { url, route: 'raw', path: null, host: '', hostSegment };
  }
}

const isLocalHostName = (h: string | undefined) => !h || h === 'local' || h === '__local__';

/** The same request, asked of the writer's machine; the URL unchanged when it already is. */
function pinnedHostFileUrl(ref: HostFileRef, value: string, host: string | undefined): string | null {
  if (ref.route === 'blocked') return null;
  const same = isLocalHostName(ref.host) ? isLocalHostName(host) : ref.host === host;
  if (ref.route !== 'media' && same && ref.url.origin === pageBase().origin) return value;
  const url = new URL(ref.url.href);
  if (ref.route === 'raw') {
    const segs = url.pathname.split('/');
    segs[ref.hostSegment!] = encodeURIComponent(isLocalHostName(host) ? 'local' : host!);
    url.pathname = segs.join('/');
    return url.pathname + url.search + url.hash;
  }
  if (ref.route === 'media') {
    // The phone's route picks its machine from a session; the console's twin takes a host.
    if (!ref.path) return null;
    url.pathname = '/api/local-image';
    url.searchParams.delete('session');
  }
  if (isLocalHostName(host)) url.searchParams.delete('host');
  else url.searchParams.set('host', host!);
  return url.pathname + url.search + url.hash;
}

// A CSS value as the CSSOM serialises it: `url("…")` (WebKit, Blink, Gecko) or a
// bare `url(…)`, and the strings of `image-set()`. Only the quoting is read here;
// the value itself comes from the engine's own parser (escapes already decoded).
const CSS_URL_RE = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s"']*))\s*\)|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/gi;

/**
 * Whether a CSS value asks a host-file route. A custom property keeps its raw
 * tokens (escapes included) until `var()` substitutes them, so one is treated
 * as asking whenever it names the API or carries an escape.
 */
function cssReadsHostFile(name: string, value: string, base: URL): boolean {
  const v = value.replace(/[\t\n\r]/g, '');
  if (name.startsWith('--')) return /api|\\/i.test(v);
  if (!/api/i.test(v)) return false;
  const urls = Array.from(v.matchAll(CSS_URL_RE), (m) => (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').replace(/\\(.)/g, '$1'));
  if (!urls.length) return /api[\/\\]/i.test(v);
  return urls.some((u) => !!hostFileRef(u, base));
}

type StyleDecl = { length: number; [i: number]: string; getPropertyValue(n: string): string; removeProperty(n: string): string };

/** Drop the declarations that would read a host file; every other declaration stays. */
function dropHostFileDecls(style: StyleDecl, base: URL): boolean {
  let changed = false;
  for (let i = style.length - 1; i >= 0; i--) {
    const name = style[i];
    if (name && cssReadsHostFile(name, style.getPropertyValue(name), base)) {
      style.removeProperty(name);
      changed = true;
    }
  }
  return changed;
}

type CssRuleish = { cssText: string; href?: unknown; style?: StyleDecl; cssRules?: ArrayLike<CssRuleish>; deleteRule?: (i: number) => void };
type CssSheetish = { cssRules: ArrayLike<CssRuleish>; deleteRule(i: number): void };

function dropHostFileRules(rules: ArrayLike<CssRuleish>, owner: { deleteRule?: (i: number) => void }, base: URL): boolean {
  let changed = false;
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i]!;
    if (typeof rule.href === 'string') {
      // @import: the sheet it names is fetched like any other URL.
      if (hostFileRef(rule.href, base)) { owner.deleteRule?.(i); changed = true; }
      continue;
    }
    if (rule.style && dropHostFileDecls(rule.style, base)) changed = true;
    if (rule.cssRules) {
      if (dropHostFileRules(rule.cssRules, rule, base)) changed = true;
    } else if (!rule.style && cssReadsHostFile('', rule.cssText, base)) {
      owner.deleteRule?.(i);
      changed = true;
    }
  }
  return changed;
}

/** A `<style>` block, read by the engine's own stylesheet parser in an inert document. */
function pinStyleSheet(el: Element, base: URL): boolean {
  const text = el.textContent ?? '';
  let sheet: CssSheetish | null = null;
  try {
    const doc = document.implementation?.createHTMLDocument?.('');
    if (doc) {
      const probe = doc.createElement('style');
      probe.textContent = text;
      doc.head.append(probe);
      sheet = probe.sheet as unknown as CssSheetish | null;
    }
  } catch { /* no inert document */ }
  if (!sheet) sheet = ((el as HTMLStyleElement).sheet ?? null) as unknown as CssSheetish | null;
  if (!sheet) {
    // No stylesheet parser to read it with: a block naming the API, or carrying
    // an escape that could spell it, does not render.
    if (!/api|\\/i.test(text)) return false;
    el.remove();
    return true;
  }
  if (!dropHostFileRules(sheet.cssRules, sheet, base)) return false;
  el.textContent = Array.from(sheet.cssRules, (r) => r.cssText).join('\n');
  return true;
}

/** Attributes whose value is one URL the page fetches or opens. */
const URL_ATTRS = new Set(['src', 'href', 'xlink:href', 'poster', 'background', 'data-lightbox-src']);
/** SVG presentation attributes read as CSS, where `url(…)` loads a document. */
const CSS_URL_ATTRS = new Set(['fill', 'stroke', 'filter', 'mask', 'clip-path', 'marker-start', 'marker-mid', 'marker-end', 'cursor']);

/**
 * Post-process sanitized HTML so every picture and file request goes to the
 * machine that wrote the text (`host`; none = this machine), parsed as inert DOM:
 *
 * - A local path in `<img src>` or an SVG `<image>`/`<feImage>` `href` becomes
 *   `/api/local-image` on the writer's host (relative ones only with a `cwd`).
 * - A host-file API URL (see hostFileRef) in any URL attribute is asked of the
 *   writer's host instead of the host it names. Links were already turned into
 *   file links by linkHtmlDestinations; one that could not be is no link.
 *   Without pictures (`inlineImages` false: the writer is unknown or the card is
 *   compact) such a URL is removed.
 * - `srcset` and CSS (style attributes, `<style>` blocks, SVG presentation
 *   attributes) are not rewritten: an attribute or declaration that would read a
 *   host file is removed, every other one stays.
 *
 * Uploads (`/api/images/`), other API routes, web and `data:` URLs are untouched.
 * The input comes back byte for byte when nothing changes.
 */
function proxyImageSrcs(html: string, cwd?: string, host?: string, imageVersion?: string | number, inlineImages = true): string {
  if (!/api|&|\\|<(?:img|image|feimage|style)\b|\sstyle\s*=/i.test(html.replace(/[\t\n\r]/g, ''))) return html;
  // `imageVersion` rides along as `&r=`: a byte-identical <img src> is served
  // from the browser's per-document memory cache with no request (WebKit never
  // re-asks for a URL it already loaded in this document), so a regenerated
  // diagram kept its old pixels through Refresh. The pane's reload token makes
  // each Refresh a new URL. Absent for chat surfaces, whose images don't change.
  const versionParam = imageVersion != null && imageVersion !== '' && imageVersion !== 0
    ? `&r=${encodeURIComponent(String(imageVersion))}`
    : '';
  const proxied = (src: string): string | null => {
    const s = src.trim();
    if (!s || s.startsWith('#') || /^[\/\\]{2}/.test(s) || /^[a-z][a-z0-9+.-]*:/i.test(s) || /^\/api\//i.test(s)) return null;
    let absPath: string;
    if (s.startsWith('/')) absPath = s;
    else if (cwd) absPath = `${cwd.replace(/\/$/, '')}/${s.replace(/^\.\//, '')}`;
    else return null;
    return `/api/local-image?path=${encodeURIComponent(absPath)}${host ? `&host=${encodeURIComponent(host)}` : ''}${versionParam}`;
  };
  const base = pageBase();
  const template = document.createElement('template');
  template.innerHTML = html;
  let changed = false;
  for (const el of Array.from(template.content.querySelectorAll('*'))) {
    const tag = (el.localName || el.tagName).toLowerCase();
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name === 'style') {
        const style = (el as HTMLElement).style as unknown as StyleDecl | undefined;
        if (style && typeof style.getPropertyValue === 'function' && typeof style.length === 'number') {
          if (!dropHostFileDecls(style, base)) continue;
          if (!style.length) el.removeAttribute('style');
        } else if (/api|\\/i.test(value)) {
          el.removeAttribute('style');
        } else continue;
        changed = true;
        continue;
      }
      if (name === 'srcset') {
        if (!value.split(/[\s,]+/).some((part) => !!hostFileRef(part, base))) continue;
        el.removeAttributeNode(attr);
        changed = true;
        continue;
      }
      if (CSS_URL_ATTRS.has(name)) {
        if (!/\\/.test(value) && !cssReadsHostFile('', value, base)) continue;
        el.removeAttributeNode(attr);
        changed = true;
        continue;
      }
      if (!URL_ATTRS.has(name)) continue;
      const ref = hostFileRef(value, base);
      if (ref) {
        const next = inlineImages && tag !== 'a' && tag !== 'area' ? pinnedHostFileUrl(ref, value, host) : null;
        if (next === value) continue;
        if (next === null) el.removeAttributeNode(attr);
        else attr.value = next;
        changed = true;
        continue;
      }
      const picture = (tag === 'img' && name === 'src') || ((tag === 'image' || tag === 'feimage') && (name === 'href' || name === 'xlink:href'));
      const next = picture && inlineImages ? proxied(value) : null;
      if (!next) continue;
      attr.value = next;
      if (tag === 'img') {
        el.setAttribute('data-lightbox-src', next);
        el.setAttribute('loading', 'lazy');
      }
      changed = true;
    }
    if (tag === 'style' && pinStyleSheet(el, base)) changed = true;
  }
  if (!changed) return html;
  const container = template.content.ownerDocument.createElement('div');
  container.append(template.content);
  return container.innerHTML;
}

const MD_CACHE_MAX = 200;
/** A render kept with what it read from the entity-label store. A pill's text
 *  depends on the store, so an entry holds only while nothing it read has
 *  changed (an OBSERVED task/session title, a thread id's lookup): the rename of
 *  one task ends the renders that name it and leaves the rest. Pull-checked on
 *  the hit rather than pushed via subscribe: a push callback races React
 *  subscribers (whichever runs first), while the check makes any render after
 *  the change coherent regardless of order. */
const mdCache = new BoundedCache<{ html: string; reads: LabelReads }>(MD_CACHE_MAX);
const MD_CACHE_SKIP_LENGTH = 10_000; // skip caching very long texts to avoid memory bloat

/** Per-call sanitizer posture. Today just the one opt-in; see `allowStyle`. */
export interface RenderMarkdownOptions {
  /**
   * Let a model-written `<style>` block through.
   *
   * OFF by default, and that default is the important half. Almost every caller
   * of this function renders text into a SHARED surface — a plan popup, a thinking
   * block, a tool result, a suggest card body, the triage summary, a diff row —
   * where a `<style>` cannot be confined to anything, so one `body{display:none}`
   * blanks the console for as long as that message is on screen. Only the rich
   * CHUNK path (RichBlocks.tsx) opts in, because it is the one caller that stamps
   * a `data-rblk` scope on its wrapper and rewrites every rule under it first.
   */
  allowStyle?: boolean;
  /**
   * Reload generation for embedded images (Files panel only). Folded into every
   * proxied `<img src>` as `&r=` and into the render cache key, so a Refresh
   * produces new image URLs — see proxyImageSrcs for why that is necessary.
   */
  imageVersion?: string | number;
  /**
   * What bare task ids the task store knows become (bare-task-ids.ts). `pills`
   * (default) is for conversation output: a citation shows the task's title.
   * `links` is for DATA (tool input/results, injected context, the context
   * inspector): each id keeps its own text and only becomes clickable. `off` is
   * for file surfaces (the Files preview, a file diff): a file's bytes are the
   * user's document, not a reply to decorate.
   */
  taskIds?: BareTaskIdMode | 'off';
  inlineImages?: boolean;
  inline?: boolean;
  boardText?: boolean;
  /**
   * Every <p> of the render gets `class="md-para"` (PARAGRAPH_CLASS), for a box that spaces a
   * paragraph after a paragraph: its rule is `p.md-para + p`, never a bare `p + p`. Chrome files
   * a sibling rule whose left side names no class, id or attribute in one set for the whole
   * document, and then every element put in or taken out under a parent restyles every <p>
   * below that parent (tests/web/css-has-invalidation-ratchet.test.ts, shape 2). The sanitizer
   * adds the class in its own pass over its DOM (withParagraphClass), so a <p> the model wrote as
   * HTML and one the parser split off around a block element have it too: in the sanitizer's DOM,
   * `p.md-para + p` matches what `p + p` matched. The page parses the render again, and a <p>
   * that only that parse makes has no class, so the paragraph after it is not spaced: the
   * sanitizer parses with no doctype (quirks mode), where a <table> stays inside an open <p>; the
   * page (standards mode) closes the <p> at the table and makes an empty <p> of the stray </p>.
   * `intro <table><tr><td>x</td></tr></table> after\n\n<p>next</p>`: "next" had 8px from `p + p`
   * and has 0 (broken markup only; paragraph-pair-spacing.spec.ts holds it as a known
   * exception). Without the option the render is what it was, byte for
   * byte. Where the sanitizer does not run (the unit tests' DOM: DOMPurify.isSupported is false
   * there), no paragraph gets the class. The boxes that read the class:
   * tests/web/markdown/paragraph-class.test.ts; the page's own render of them:
   * tests/e2e/browser/paragraph-pair-spacing.spec.ts.
   */
  paragraphClass?: boolean;
}

function linkHtmlDestinations(html: string, cwd: string | undefined, inlineImages: boolean, idKinds?: IdLinkKinds): string {
  if (!/<a\b/i.test(html) && (inlineImages || !/<(?:img|image|feimage)\b/i.test(html))) return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  let changed = false;
  for (const anchor of template.content.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') ?? '';
    // A host-file API URL opens its file through the file handler, on the
    // text's own source: the host the URL names is never asked.
    const hostFile = hostFileRef(href);
    let destination = href;
    if (!hostFile) {
      try { destination = decodeURI(href); } catch { continue; }
    }
    const attrs = hostFile
      ? hostFile.path && !DEST_FORBIDDEN_RE.test(hostFile.path) ? fileLinkAttrsForDestination(hostFile.path) : null
      : href.startsWith('/api/') || DEST_FORBIDDEN_RE.test(destination) ? null : fileLinkAttrsForDestination(href, cwd);
    const named = attrs ? null : idHref(href, idKinds);
    if (!attrs && !named) continue;
    if (attrs) {
      const ref = document.createElement('template');
      ref.innerHTML = `<a ${attrs}></a>`;
      for (const attr of ref.content.firstElementChild!.attributes) anchor.setAttribute(attr.name, attr.value);
      anchor.classList.add('file-link');
    } else {
      // The one maker's attributes (utils/id-links.ts), the author's words kept.
      const ref = document.createElement('template');
      ref.innerHTML = idAnchor(named!.kind, named!.id, '');
      for (const attr of ref.content.firstElementChild!.attributes) {
        if (attr.name === 'class') for (const c of attr.value.split(/\s+/)) anchor.classList.add(c);
        // The author's own title is kept, and a letter's anchor gets none of the maker's (as before it was shared).
        else if (attr.name === 'title' && (anchor.hasAttribute('title') || named!.kind === 'letter')) continue;
        else anchor.setAttribute(attr.name, attr.value);
      }
    }
    anchor.setAttribute('href', '#');
    changed = true;
  }
  const after = new Map<Element, Element>();
  for (const img of inlineImages ? [] : template.content.querySelectorAll('img, image, feImage, feimage')) {
    changed = true;
    const src = img.getAttribute('src') || img.getAttribute('href') || img.getAttribute('xlink:href') || '';
    const hostFile = hostFileRef(src);
    const dest = hostFile ? (hostFile.path && /^~?\//.test(hostFile.path) ? hostFile.path : '') : src;
    const d = dest.startsWith('/api/') ? null : localDestination(dest);
    const imagePath = d && /\.(?:png|jpe?g|gif|webp|heic|svg|ico|bmp|tiff?)$/i.test(d.path);
    const attrs = !d ? null : fileLinkAttrsForDestination(dest, cwd)
      ?? (imagePath ? d.absolute || !cwd
        ? `data-file-path="${escapeHtmlText(d.path)}"${lineAttrs(d)}`
        : `data-rel-path="${escapeHtmlText(d.path.replace(/^\.\//, ''))}" data-cwd="${escapeHtmlText(cwd)}"${lineAttrs(d)}` : null);
    const label = img.getAttribute('alt') || dest;
    const link = document.createElement('span');
    if (attrs) link.innerHTML = `<a class="file-link" ${attrs} href="#">${escapeHtmlText(label)}</a>`;
    else if (/^(?:https?:\/\/|\/api\/images\/)/i.test(dest)) link.innerHTML = `<a href="${escapeHtmlText(dest)}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(label)}</a>`;
    else link.textContent = img.getAttribute('alt') || (d ? dest : '');
    const svg = img.closest('svg');
    const outer = svg ? svg.closest('a') ?? svg : img.closest('a');
    if (outer && (svg || link.querySelector('a'))) {
      img.replaceWith(document.createTextNode(img.getAttribute('alt') ?? ''));
      (after.get(outer) ?? outer).after(link);
      after.set(outer, link);
    } else img.replaceWith(link);
  }
  if (!changed) return html;
  const container = template.content.ownerDocument.createElement('div');
  container.append(template.content);
  return container.innerHTML;
}

/**
 * Classes the render pipeline itself writes on links, pills and pictures. Where
 * model markup cannot be boxed in (Board text, an inline render), every other
 * class goes: a model that writes one of the app's own classes (`wn-scrim` is
 * `position: fixed; inset: 0`) would otherwise draw the app's overlay over the
 * whole window. Guard: tests/web/markdown/model-markup-contained.test.ts.
 */
export const PIPELINE_CLASSES: ReadonlySet<string> = new Set([
  'file-link', 'letter-link', 'thread-link', 'thread-link-missing', 'task-link', 'task-link-code', 'session-link', 'project-link', 'source-link',
  'inline-image', 'inline-image-path', 'inline-image-block',
]);

/**
 * What an inline render keeps: the phrasing elements a line of words and the pipeline's
 * links and pictures use. Anything else is unwrapped to its words; an `<svg>` or `<math>`
 * goes whole, since it paints past its own size with no style at all (`overflow="visible"`,
 * a shape at x=-5000).
 */
const INLINE_TAGS: ReadonlySet<string> = new Set(['a', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'code', 'kbd', 'mark', 'sub', 'sup', 'small', 'abbr', 'br', 'wbr', 'img', 'ruby', 'rt', 'rp', 'bdi', 'bdo', 'q', 'cite', 'dfn', 'var', 'samp', 'time']);
const DROPPED_WHOLE: ReadonlySet<string> = new Set(['svg', 'math']);

/**
 * Markup for a place no box confines: no `style`, only PIPELINE_CLASSES, and with
 * `inline`, only INLINE_TAGS.
 */
export function unboxedModelMarkup(html: string, inline = false): string {
  // No DOM (a node-env test): nothing draws this html into a page either.
  if (typeof document === 'undefined') return html;
  if (inline ? !html.includes('<') : !html.includes('class=') && !html.includes('style=')) return html;
  // Through the DOM, not a pattern over the string: words that read `class="…"` are text.
  // A template's content is inert (no picture loads).
  const template = document.createElement('template');
  template.innerHTML = html;
  const body = template.content;
  let changed = false;
  for (const el of Array.from(body.querySelectorAll('*'))) {
    const tag = (el.localName || el.tagName).toLowerCase();
    if (inline && !INLINE_TAGS.has(tag)) {
      changed = true;
      if (DROPPED_WHOLE.has(tag)) el.remove();
      else el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    if (el.hasAttribute('style')) {
      el.removeAttribute('style');
      changed = true;
    }
    if (!el.hasAttribute('class')) continue;
    const names = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
    const keep = names.filter((name) => PIPELINE_CLASSES.has(name));
    if (keep.length === names.length) continue;
    changed = true;
    if (keep.length) el.setAttribute('class', keep.join(' '));
    else el.removeAttribute('class');
  }
  if (!changed) return html;
  const container = template.content.ownerDocument.createElement('div');
  container.append(template.content);
  return container.innerHTML;
}

export function renderMarkdownWithRefs(
  text: string,
  sessionCwd?: string,
  host?: string,
  opts?: RenderMarkdownOptions,
): string {
  const allowStyle = opts?.allowStyle === true;
  // The posture is part of the identity: the same text renders differently with
  // and without style, so it must not share a cache slot.
  const imageVersion = opts?.imageVersion;
  const taskIds = opts?.taskIds ?? 'pills';
  const inlineImages = opts?.inlineImages !== false;
  const flags = (opts?.boardText ? 'B\0' : '') + (opts?.inline ? 'N\0' : '') + (inlineImages ? '' : 'I\0') + (allowStyle ? 'S\0' : '') + (imageVersion != null ? `V${imageVersion}\0` : '') + (taskIds === 'pills' ? '' : `T${taskIds}\0`) + (opts?.paragraphClass ? 'P\0' : '');
  const key = host
    ? `${flags}${text}\0${sessionCwd ?? ''}\0${host}`
    : sessionCwd ? `${flags}${text}\0${sessionCwd}` : `${flags}${text}`;
  const cached = text.length <= MD_CACHE_SKIP_LENGTH ? mdCache.get(key) : undefined;
  if (cached !== undefined && labelReadsHold(cached.reads)) {
    // The component that asked reads what this render read, though nothing was read just now.
    repeatLabelReads(cached.reads);
    return cached.html;
  }
  // What the render reads from the label store is kept with it: it holds until one of those changes.
  const capture = startLabelCapture();

  let html: string;
  let reads: LabelReads;
  try {
    let preprocessed = stripLeakedToolCalls(text);
    if (taskIds === 'pills') preprocessed = absorbWrittenTaskTitles(preprocessed);
    preprocessed = entityRefsToHtml(preprocessed);
    // In-app render: the `link` renderer may turn a local-path destination into
    // a file-link (see fileLinkRenderCtx). parse() is synchronous.
    fileLinkRenderCtx = { cwd: sessionCwd, host, inlineImages, ...(opts?.boardText ? { idKinds: BOARD_ID_KINDS } : {}) };
    beginCodeBlockRender();
    let raw: string | Promise<string>;
    try {
      preprocessed = filePathsToHtml(preprocessed, sessionCwd, inlineImages);
      raw = opts?.inline ? marked.parseInline(preprocessed) : marked.parse(preprocessed);
    } finally {
      fileLinkRenderCtx = null;
    }
    let parsed = typeof raw === 'string' ? raw : '';
    parsed = linkifyPathsInCode(parsed, sessionCwd);
    if (taskIds !== 'off') parsed = linkTaskMentions(parsed, taskIds);
    // A letter or thread id opens what it names (utils/id-links.ts); a file's own bytes stay as written.
    if (taskIds !== 'off') parsed = linkAgentIds(parsed, opts?.boardText ? BOARD_ID_KINDS : undefined);
    parsed = linkHtmlDestinations(parsed, sessionCwd, inlineImages, opts?.boardText ? BOARD_ID_KINDS : undefined);
    // Models write raw HTML in replies now and we render it natively, so this
    // sanitize call is the boundary for model-authored markup. A `<form>` is the
    // one interactive element that can leave the page: submitting navigates the
    // whole app away (or POSTs somewhere), and there is no legitimate reason for
    // a chat answer to own a submit target — the interactive widgets that matter
    // (radio/checkbox/details) work without one. `formaction` is the same escape
    // hatch spelled on a button.
    //
    // FORCE_BODY is what makes a LEADING `<style>` survive at all. Without it
    // DOMPurify parses through `DOMParser.parseFromString(html, 'text/html')`,
    // whose "before head" insertion mode puts a leading `<style>` into `<head>`;
    // DOMPurify then returns `body` only, so the element vanished — content
    // included, since `style` is in its DEFAULT_FORBID_CONTENTS. Measured with
    // dompurify 3.3.1 in a real DOM: `<style>…</style><div>x</div>` → `<div>x</div>`
    // without the flag, both elements with it, and `<script>`/`<form>`/`action`/
    // `formaction` are still stripped either way. "Here is the CSS, here is the
    // markup" is the order a model writes most naturally, so this was the common
    // shape, not the exotic one.
    // asModelMarkup: every class, id, name and data attribute the model wrote is renamed
    // into its own namespace, so no app selector matches it (utils/model-names.ts).
    // Words alone need no sanitizer: plainRender hands back the bytes it would (plain-render.ts).
    html = (DOMPurify.isSupported ? plainRender(parsed, opts?.paragraphClass === true) : null) ?? withReadableInk(() => asModelMarkup(() => withParagraphClass(opts?.paragraphClass === true, () => DOMPurify.sanitize(parsed, {
      ADD_ATTR: SANITIZE_ATTRS,
      ...(opts?.boardText ? {
        ALLOWED_TAGS: ['p', 'br', 'ul', 'ol', 'li', 'pre', 'code', 'blockquote', 'strong', 'em', 'del', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
        ALLOWED_ATTR: ['href', 'title', 'class', 'target', 'rel', 'data-task-id', 'data-session-id', 'data-file-path', 'data-file-line', 'data-file-end-line', 'data-letter-id', 'data-thread-link', 'aria-disabled'],
        ALLOW_DATA_ATTR: false,
      } : {}),
      FORCE_BODY: true,
      // `<dialog>`: the app reads an open one as an overlay that owns the keys (model-names.ts OVERLAY_ROLES).
      FORBID_TAGS: ['dialog', ...(allowStyle && inlineImages ? ['form'] : ['form', 'style']), ...(inlineImages ? [] : ['img', 'image', 'feimage'])],
      FORBID_ATTR: ['action', 'formaction', ...(inlineImages ? [] : ['src', 'srcset', 'poster', 'background', 'style'])],
    }))));
    // Syntax colors go on AFTER the sanitizer, which then only ever reads the
    // plain code: colored markup is ~5x the bytes, and sanitizing it again on
    // every delta of a streaming reply was most of that reply's render time.
    // Safe by construction: the colored markup is the sanitized text escaped
    // again, the sanitized tags put back as they were, and spans whose class
    // comes from a fixed list (utils/code-block.ts). Last of the string passes,
    // so it keeps the links the passes above put in code.
    html = highlightCodeBlocks(html);
  } catch {
    // The text as words: the posture above (no `<style>`, no `<form>`, the inline
    // tags) cannot be assumed to have held for a render that failed half way.
    html = DOMPurify.sanitize(escapeHtmlText(text));
  } finally {
    // Whatever the render did: the passes below read no label, and a capture left open would
    // take every later read for its own.
    reads = endLabelCapture(capture);
  }

  // An inline render lands in a line of the app's own text, where no box can
  // confine it (a clip on an inline box does not hold in WebKit), and Board text
  // has no box of its own either: there the model's markup keeps no `style` and
  // only the pipeline's classes.
  if (opts?.boardText || opts?.inline) html = unboxedModelMarkup(html, opts?.inline === true && !opts?.boardText);
  html = proxyImageSrcs(html, sessionCwd, host, imageVersion, inlineImages);

  if (text.length <= MD_CACHE_SKIP_LENGTH) mdCache.set(key, { html, reads });
  return html;
}

/**
 * Render markdown to clean, self-contained HTML suitable for copying as RICH TEXT
 * into external editors (Docs / Word / email / Slack).
 *
 * Unlike renderMarkdownWithRefs, this deliberately does NOT inject walnut-internal
 * links (file-link / task-ref / session-ref / image proxy). Those are meaningless
 * — and can leak internal filesystem paths — once pasted outside the app. Output is
 * standard semantic HTML only (h/ul/ol/table/pre/code/strong/a…), so the paste
 * target applies its own styling. Uses the same marked config as the on-screen
 * render so the copied rich text matches what the user sees.
 */
export function markdownToRichHtml(text: string): string {
  try {
    const raw = marked.parse(text);
    const html = typeof raw === 'string' ? raw : '';
    return DOMPurify.sanitize(html);
  } catch {
    return DOMPurify.sanitize(text);
  }
}

// ── Shared constants for tool call markdown field expansion (Phase 2) ──

/** Input field keys that should never get markdown expansion (IDs, paths, etc.) */
export const MARKDOWN_EXCLUDED_INPUT_KEYS = new Set([
  'task_id', 'taskId', 'session_id', 'sessionId', 'from_plan',
  'id', 'cwd', 'file_path', 'working_directory',
]);

/** Minimum string length to qualify for markdown expansion */
export const MARKDOWN_FIELD_MIN_LENGTH = 200;

/**
 * Extract long multiline string fields from tool input and render as markdown.
 * Used by ToolCallSection (ChatMessage) and GenericToolCall (SessionMessage).
 */
export function extractMarkdownFields(
  input: Record<string, unknown>,
  /** The machine the fields' image paths are on; `inlineImages: false` while it is unknown. */
  source?: { host?: string; inlineImages?: boolean },
): { key: string; html: string }[] {
  const opts: RenderMarkdownOptions = source?.inlineImages === false ? { taskIds: 'links', inlineImages: false } : { taskIds: 'links' };
  return Object.entries(input)
    .filter(([k, v]) =>
      typeof v === 'string' &&
      (v as string).includes('\n') &&
      (v as string).length > MARKDOWN_FIELD_MIN_LENGTH &&
      !MARKDOWN_EXCLUDED_INPUT_KEYS.has(k),
    )
    .map(([k, v]) => ({ key: k, html: renderMarkdownWithRefs(v as string, undefined, source?.host, opts) }));
}

// ── Tool result image detection & rendering ──

/** Image file extension pattern */
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp)$/i;

/** Match absolute image file paths in text (allows spaces/hyphens in path segments).
 *  The lookbehind stops the leading `\/` from matching a slash INSIDE a longer
 *  token, which used to read a relative path as an absolute one starting at its
 *  first slash: a `git status --short` line `M repo/team/docs/images/x.png` became
 *  the invented `/team/docs/images/x.png`, rendered as an <img> that 404s on every
 *  paint. Same guard as UNQUOTED_IMAGE_RE server-side (src/providers/session-io.ts)
 *  — the relative matcher below is what handles those references. */
const IMAGE_PATH_IN_TEXT_RE = /(?<![\w.\-/])(\/(?:[\w. -]+\/)+[\w. -]+\.(?:png|jpe?g|gif|webp))/gi;

/** Match relative image file paths like "screenshot.png" or "subdir/file.png".
 *  Boundaries include backtick — Claude Code commonly wraps filenames in backticks. */
const RELATIVE_IMAGE_PATH_RE = /(?:^|[\s"'`=:(])(([\w][\w.-]*\/)*[\w][\w.-]*\.(?:png|jpe?g|gif|webp))(?=[\s"'`),;\]}]|$)/gi;

/**
 * Extract base64 images from Anthropic content-block JSON format.
 * Handles both array and single-object forms:
 *   [{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBOR..."}}]
 *   {"type":"image","source":{"type":"base64","data":"..."}}
 */
export function extractContentBlockImages(result: string): { imageSrcs: string[]; textParts: string[] } | null {
  const trimmed = result.trimStart();
  if ((trimmed[0] !== '[' && trimmed[0] !== '{') || !result.includes('"base64"')) return null;

  try {
    const parsed = JSON.parse(result);
    const blocks = Array.isArray(parsed) ? parsed : [parsed];
    const imageSrcs: string[] = [];
    const textParts: string[] = [];

    for (const block of blocks) {
      if (typeof block !== 'object' || block === null) continue;
      const b = block as Record<string, unknown>;
      if (b.type === 'image') {
        const source = b.source as Record<string, unknown> | undefined;
        if (source?.type === 'base64' && typeof source.data === 'string') {
          const mt = typeof source.media_type === 'string' ? source.media_type : 'image/png';
          imageSrcs.push(`data:${mt};base64,${source.data}`);
        }
      } else if (b.type === 'text' && typeof b.text === 'string') {
        textParts.push(b.text);
      }
    }

    return imageSrcs.length > 0 ? { imageSrcs, textParts } : null;
  } catch {
    return null;
  }
}

/** Find image file paths in text — both absolute (/path/to/img.png) and relative (img.png) */
export function findImagePaths(text: string): string[] {
  const paths: string[] = [];
  // Pass 1: absolute paths
  let re = new RegExp(IMAGE_PATH_IN_TEXT_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) paths.push(m[1]);
  // Pass 2: relative paths (skip any already captured as absolute)
  const absSet = new Set(paths);
  re = new RegExp(RELATIVE_IMAGE_PATH_RE.source, 'gi');
  while ((m = re.exec(text)) !== null) {
    const p = m[1];
    if (!p.startsWith('/') && !absSet.has(p)) paths.push(p);
  }
  return [...new Set(paths)];
}

/** Check if a file path looks like an image file */
export function isImageFilePath(p: string): boolean {
  return IMAGE_EXT_RE.test(p);
}

/** Resolve an image path: absolute paths pass through, relative paths get cwd prepended.
 *  Returns null if a relative path can't be resolved (no cwd available). */
export function resolveImagePath(path: string, cwd?: string): string | null {
  if (path.startsWith('/')) return path;
  if (cwd) return `${cwd.replace(/\/$/, '')}/${path}`;
  return null;
}

/**
 * Isolated marked instance for note rendering. Task NOTEs are agent-written
 * technical prose full of literal `~`, `<tag>`, and URL fragments, so two GFM
 * behaviors are retuned (matching how GitHub itself renders):
 * - del (strikethrough) requires DOUBLE tildes: a lone `~100 commits … ~25 CRs`
 *   pair otherwise strikes everything between them across the whole paragraph.
 * - raw inline HTML is escaped to visible text instead of parsed: an example
 *   `<a href="…">` in prose otherwise swallows the rest of the line as a live
 *   link (DOMPurify keeps anchors, so sanitizing doesn't neutralize it).
 *
 * ⚠️ Do NOT adopt this instance for the chat path (renderMarkdownWithRefs): chat
 * pre-injects raw HTML (entityRefsToHtml task-ref anchors, filePathsToHtml links)
 * that the html-escaping renderer here would turn into visible escaped text.
 */
/**
 * Is this html token ONE markdown comment and nothing else?
 *
 * A comment is invisible in every other reader of the same bytes: the global
 * Marked instance passes raw HTML through and DOMPurify drops comment nodes, and
 * Obsidian — the other editor of this vault — hides them. Escaping one printed
 * `<!-- … -->` as prose, which is how a project tracking note's format examples
 * showed up as visible text in the project detail pane.
 *
 * Deliberately NOT a regex: `^\s*<!--[\s\S]*?-->\s*$` backtracks once per `-->`
 * in the token, so a pathological note could make it quadratic. This is one
 * linear scan, and it is strict — a token holding a comment PLUS anything else
 * (`<!-- a --> <div>`) fails the last-occurrence test and is escaped as before.
 */
function isLoneHtmlComment(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith('<!--')
    && trimmed.endsWith('-->')
    && trimmed.indexOf('-->') === trimmed.length - 3;
}

const noteMarked = new Marked({ breaks: true, gfm: true });
noteMarked.use(tableWordsExtension);
noteMarked.use({
  // Same double-tilde + CJK-autolink + CJK-strong contracts as the global
  // singleton (single source above) — this is a separate Marked instance, so it
  // needs its own registration.
  tokenizer: { ...doubleTildeDelTokenizer, ...cjkAwareUrlTokenizer },
  extensions: [cjkStrongExtension, bareLoopbackUrlExtension],
  renderer: {
    html({ text }: { text: string }) {
      // Dropping a comment is not a hole in the escape below: a comment carries
      // no tag, attribute or URL, so there is nothing to neutralize. Everything
      // else still becomes visible text.
      if (isLoneHtmlComment(text)) return '';
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    },
  },
});

/**
 * Isolated DOMPurify instance for note rendering.
 * Hooks are added once at module init — no global mutations, no race conditions.
 */
const notePurify = DOMPurify();
holdMarkupInBox(notePurify);
if (notePurify.isSupported) notePurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src');
    if (src && !src.startsWith('/api/') && !src.startsWith('http') && !src.startsWith('data:')) {
      if (src.startsWith('/')) {
        const proxied = `/api/local-image?path=${encodeURIComponent(src)}`;
        node.setAttribute('src', proxied);
        node.setAttribute('data-lightbox-src', proxied);
      }
    } else if (src?.startsWith('/api/')) {
      node.setAttribute('data-lightbox-src', src);
    }
    node.setAttribute('loading', 'lazy');
  }
});

/**
 * Preprocess text to convert bare image file paths into markdown image syntax.
 * Handles:
 * 1. Backtick-wrapped paths: `path/to/img.png` → ![img.png](path/to/img.png)
 * 2. Bare absolute paths: /tmp/screenshot.png → ![screenshot.png](/tmp/screenshot.png)
 * Skips paths inside triple-backtick fences or markdown image/link syntax.
 */
function bareImagePathsToMarkdown(text: string): string {
  // Block-level code only here — the backtick passes below own inline spans
  // (pass 1 deliberately rewrites `path.png` INTO an image).
  const tripleFenceRanges = blockCodeRanges(text);
  const inTripleFence = (i: number) => tripleFenceRanges.some(([s, e]) => i >= s && i < e);

  const replacements: { start: number; end: number; replacement: string }[] = [];

  // Pass 1: backtick-wrapped image paths — `path.png` → ![name](path)
  const backtickImgRe = /`((?:\/(?:[\w. @+-]+\/)*)?[\w. @+-]+\.(?:png|jpe?g|gif|webp))`/gi;
  let m: RegExpExecArray | null;
  while ((m = backtickImgRe.exec(text)) !== null) {
    if (inTripleFence(m.index)) continue;
    const before = text.slice(Math.max(0, m.index - 2), m.index);
    if (before.includes('!') || before.includes('](')) continue;
    const imgPath = m[1];
    const filename = imgPath.split('/').pop() ?? imgPath;
    replacements.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: `![${filename}](${imgPath})`,
    });
  }

  // Pass 2: bare absolute image paths (not in backticks, not in triple fences)
  const singleBacktickRanges: [number, number][] = [];
  const singleBtRe = /`[^`\n]+`/g;
  let fm: RegExpExecArray | null;
  while ((fm = singleBtRe.exec(text)) !== null) {
    singleBacktickRanges.push([fm.index, fm.index + fm[0].length]);
  }
  const inAnyBacktick = (i: number) =>
    inTripleFence(i) || singleBacktickRanges.some(([s, e]) => i >= s && i < e);

  const imgPathRe = /(\/(?:[\w. @+-]+\/)+[\w. @+-]+\.(?:png|jpe?g|gif|webp))/gi;
  while ((m = imgPathRe.exec(text)) !== null) {
    if (inAnyBacktick(m.index)) continue;
    const before = text.slice(Math.max(0, m.index - 4), m.index);
    if (before.includes('](') || before.includes('src=') || before.includes('![')) continue;
    const overlaps = replacements.some(r => m!.index < r.end && m!.index + m![0].length > r.start);
    if (overlaps) continue;
    const filename = m[1].split('/').pop() ?? m[1];
    replacements.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: `![${filename}](${m[1]})`,
    });
  }

  if (replacements.length === 0) return text;
  replacements.sort((a, b) => b.start - a.start);
  let result = text;
  for (const r of replacements) {
    result = result.slice(0, r.start) + r.replacement + result.slice(r.end);
  }
  return result;
}

/**
 * Render a note string as sanitized HTML with markdown support.
 * All <a> links open in a new tab with noopener/noreferrer.
 * Bare image paths are detected and rendered as inline images via local-image proxy.
 */
export function renderNoteMarkdown(text: string): string {
  let html: string;
  try {
    const preprocessed = bareImagePathsToMarkdown(text);
    const raw = noteMarked.parse(preprocessed);
    html = typeof raw === 'string' ? raw : '';
  } catch {
    // Fallback: escape and return raw text in a <p> tag
    const escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return `<p>${escaped}</p>`;
  }

  return notePurify.sanitize(html, { ADD_ATTR: ['target', 'data-lightbox-src', 'loading'] });
}
