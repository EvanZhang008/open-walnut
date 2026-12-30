/**
 * Where Walnut's own block goes in a document a model wrote for a sandboxed frame (a Board, an
 * html-app island): at the very top of its `<head>`, before anything of the author's can run.
 * The tags are read from the document's START, so a `<head>` written later (in a comment, in a
 * script's text) is never taken for the document's own.
 */

/** HTML's own whitespace: a no-break space, which \s takes too, is part of a value. */
const WS = String.raw`\t\n\f\r `;

/**
 * A start tag's attributes as a parser reads them: a quote opens a value only right after its `=`.
 * A stray one (`x=a"><script>…" >`) does not hide the `>` that ends the tag, else the script behind
 * it would run ahead of the block.
 */
const ATTRS = `(?:[${WS}/]|[^${WS}/>=]+(?![^${WS}/>=])(?:[${WS}]*=[${WS}]*(?:"[^"]*"|'[^']*'|[^${WS}>"'][^${WS}>]*(?=[${WS}>]))|(?![${WS}]*=)))*>`;
/** `<head>` or `<head attr…>`, never `<header>`. */
const HEAD_OPEN = new RegExp(`^\\s*<head(?=[${WS}/>])${ATTRS}`, 'i');
const HTML_OPEN = new RegExp(`^\\s*<html(?=[${WS}/>])${ATTRS}`, 'i');
/** A `>` ends a doctype even inside its quotes. */
const DOCTYPE = /^\s*<!doctype\s(?:[^<>"']|"[^">]*"|'[^'>]*')*>\s*/i;

/**
 * `html` with `block` first in its head: right after its own `<head>`, else in a `<head>` made
 * after its `<html>` or its doctype. Null for a bare fragment, whose document the caller writes.
 */
export function injectAtHeadTop(html: string, block: string): string | null {
  const prefix = DOCTYPE.exec(html)?.[0] ?? '';
  const root = HTML_OPEN.exec(html.slice(prefix.length));
  const start = prefix.length + (root?.[0].length ?? 0);
  const head = HEAD_OPEN.exec(html.slice(start));
  if (head) {
    const at = start + head[0].length;
    return html.slice(0, at) + block + html.slice(at);
  }
  if (!root && !prefix) return null;
  return `${html.slice(0, start)}<head>${block}</head>${html.slice(start)}`;
}

/** A name nobody else knows, for one frame document's messages (128 random bits, hex). */
export function newFrameNonce(): string {
  const bytes = new Uint8Array(16);
  (globalThis.crypto ?? { getRandomValues: (b: Uint8Array) => { for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); return b; } })
    .getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
