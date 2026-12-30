/**
 * What an html-app island can do beyond drawing: keep its state and hand a result back.
 *
 * On 2026-10-27 a 15-question quiz in a reply lost its answers halfway through, because
 * the island was reset when new activity began. An island is a sandboxed iframe with an opaque
 * origin, so the page inside has no storage of its own (`localStorage` throws), and
 * every time the frame is built again it starts from nothing. This runtime is injected
 * at the top of every island document and gives it what a real page has:
 *
 *  · `localStorage` / `sessionStorage` that work. Reads are synchronous from a copy
 *    the parent wrote INTO the document when it built it (the seed), so a script that
 *    reads its state on load sees it on the very first line. Writes post the whole
 *    store up to the parent (one post per burst, before the task ends), which keeps it per island
 *    (island-store.ts). Both names are one store: a reload of a real page keeps both.
 *  · `walnut.report(value)`: offer a result to the AI. The parent shows the exact text
 *    under the island with a "Send to AI" button; nothing is sent unless the user
 *    presses it. A string is sent as written, anything else as pretty JSON.
 *  · web links that open. The sandbox allows no popup, so a `target=_blank` link did
 *    nothing and a plain one replaced the page inside the frame. A click or right-click
 *    the user made on an http(s) link goes up to the parent, which opens it as a link in
 *    the reply's words: in the plugin that takes it, else in the browser. A script can
 *    open nothing by itself: its own `a.click()` is not trusted, and the message carries a
 *    nonce only this closure holds (the `<script>` element is removed before any other runs).
 *
 * Plain ES5 inside the string: it runs in whatever engine renders the frame.
 * iOS injects the same protocol but the links (ios-native/Walnut/Markdown/RichHTMLDocument.swift).
 */

import { AUTOMATION_SILENCE_JS } from '../../utils/automation-silence';
import { PAGE_STORAGE_SHIM_JS } from '../../../../src/lib/page-storage-shim';

/** Message types the frame posts. Keep in step with the iOS twin. */
export const ISLAND_STATE_MSG = 'wn-island-state';
export const ISLAND_RESULT_MSG = 'wn-island-result';
export const ISLAND_LINK_MSG = 'wn-island-link';

/** The longest result a user can send in one press (characters). */
export const ISLAND_RESULT_MAX = 16000;
/**
 * The most an island may keep (characters of its serialized store): with a result
 * beside it the record still fits the draft mirror's 64 KB, so it reaches every
 * browser of this Walnut.
 */
export const ISLAND_STATE_MAX = 48 * 1024;

/**
 * Characters that change what the reader sees without being seen. A result keeps
 * none of them, so the text the user reads is the text the AI gets: every control
 * and format character (bidi overrides and isolates, zero-width spaces, the BOM, the
 * soft hyphen, tag characters that can spell out hidden ASCII) except newline, tab
 * and ZWJ (emoji need it), the blank fillers, and the variation selectors that can
 * encode hidden bytes. Emoji keep one U+FE0E/U+FE0F; a run of them collapses to one.
 * The iOS twin is `IslandRuntime.cleanResultText`.
 */
const INVISIBLE_RE = /(?![\n\t\u200D])[\p{Cc}\p{Cf}\u034F\u115F\u1160\u3164\uFFA0\uFE00-\uFE0D\u{E0100}-\u{E01EF}]/gu;
const SELECTOR_RUN_RE = /([\uFE0E\uFE0F])[\uFE0E\uFE0F]+/g;

export function cleanResultText(text: string): string {
  return text.replace(INVISIBLE_RE, '').replace(SELECTOR_RUN_RE, '$1');
}

/** A result that would run as a slash command instead of reaching the AI as words. */
export function isCommandLike(text: string): boolean {
  return text.trimStart().startsWith('/');
}

export type IslandItems = Record<string, string>;

/** JSON that is safe inside a `<script>` element (no `</script>`, no `<!--`). */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * The `<script>` that gives an island its storage and `walnut.report`.
 *
 * `key` names the island in every message it posts; the parent also checks the
 * message came from ITS frame (`event.source`), so one island cannot write another's
 * state. It must run before any of the model's own scripts, so callers put it first
 * in the document. `linkNonce` stamps the links alone; unlike `key`, no script in the
 * frame can read it.
 */
export function islandRuntimeScript(key: string, seed: IslandItems, linkNonce: string): string {
  // The silencer first, so the model's scripts never reach a test machine's speakers.
  return '<script>' + AUTOMATION_SILENCE_JS.replace(/<\/script/gi, '<\\/script') + '(function(){"use strict";'
    // Strict: a script's function that this code calls cannot reach its caller (`link`) and post as it.
    + `var K=${scriptJson(key)},S=${scriptJson(seed)},N=${scriptJson(linkNonce)};`
    // The parent's own postMessage, taken before a script can put another in its place.
    + 'var up=parent.postMessage.bind(parent),me=document.currentScript;if(me)me.remove();'
    + 'var m=Object.create(null),t=null,has=Object.prototype.hasOwnProperty;'
    + 'for(var s in S){if(has.call(S,s))m[s]=String(S[s]);}'
    + 'function post(){t=null;var o={};for(var k in m)o[k]=m[k];'
    + `try{parent.postMessage({t:${scriptJson(ISLAND_STATE_MSG)},k:K,items:o},'*')}catch(e){}}`
    // One post per burst of writes, sent before the task ends (a microtask), so a
    // frame taken down right after a click has already handed its state up.
    + 'var P=typeof Promise==="function"?Promise.resolve():null;'
    + 'function dirty(){if(t===null){t=1;if(P)P.then(function(){if(t!==null)post()});else setTimeout(function(){if(t!==null)post()},0)}}'
    + 'function flush(){if(t!==null)post();}'
    + PAGE_STORAGE_SHIM_JS
    + 'wnInstallStorage(m,dirty);'
    + "addEventListener('pagehide',flush);"
    + "document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')flush()});"
    + 'var w=window.walnut||{};'
    + 'w.report=function(v){var x;if(typeof v==="string")x=v;'
    + 'else{try{x=JSON.stringify(v,null,2)}catch(e){x=String(v)}}'
    + `try{parent.postMessage({t:${scriptJson(ISLAND_RESULT_MSG)},k:K,text:String(x)},'*')}catch(e){}};`
    + 'window.walnut=w;'
    // A right-press selects the word under it in WebKit: the menu puts back what was selected (as board-runtime.frame.js).
    + 'var was=null;function sel(){return window.getSelection?getSelection():null}'
    + "addEventListener('pointerdown',function(e){was=null;if(e.button!==2&&!(e.button===0&&e.ctrlKey))return;"
    + 'var s=sel(),i;was=[];if(s)for(i=0;i<s.rangeCount;i++)was.push(s.getRangeAt(i).cloneRange())},true);'
    + 'function unselect(){var s=sel(),i;if(!was||!s||s.isCollapsed)return;s.removeAllRanges();for(i=0;i<was.length;i++)s.addRange(was[i]);was=null}'
    // Bubble phase on window: a link the page handles itself (preventDefault) stays its own.
    + 'function link(e,menu){if(e.defaultPrevented)return;'
    + 'var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a||a.hasAttribute("download"))return;'
    + 'var h=(a.getAttribute("href")||"").trim();if(!/^https?:\\/\\//i.test(h))return;'
    + 'e.preventDefault();if(!e.isTrusted)return;if(menu)unselect();'
    + `try{up({t:${scriptJson(ISLAND_LINK_MSG)},n:N,href:h,menu:menu,`
    + "browser:!!(e.button===1||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey),x:e.clientX,y:e.clientY},'*')}catch(x){}}"
    + "addEventListener('click',function(e){link(e,false)});"
    + "addEventListener('auxclick',function(e){if(e.button===1)link(e,false)});"
    + "addEventListener('contextmenu',function(e){link(e,true)});"
    + '})()</script>';
}

/** Is this a well-formed state message for `key`? Returns the items when it is. */
export function readStateMessage(data: unknown, key: string): IslandItems | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { t?: unknown; k?: unknown; items?: unknown };
  if (d.t !== ISLAND_STATE_MSG || d.k !== key) return null;
  if (!d.items || typeof d.items !== 'object' || Array.isArray(d.items)) return null;
  const out: IslandItems = {};
  for (const [k, v] of Object.entries(d.items as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/** Is this a well-formed result message for `key`? Returns the text when it is. */
export function readResultMessage(data: unknown, key: string): string | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { t?: unknown; k?: unknown; text?: unknown };
  if (d.t !== ISLAND_RESULT_MSG || d.k !== key || typeof d.text !== 'string') return null;
  return cleanResultText(d.text);
}

export interface IslandLink {
  href: string;
  /** A right-click: the link's menu at `x`, `y` (the frame's own coordinates). */
  menu: boolean;
  /** A modifier or middle click: the user asked for the browser. */
  browser: boolean;
  x: number;
  y: number;
}

/** Is this a well-formed link message with this document's `nonce`? Returns the web link the user pressed when it is. */
export function readLinkMessage(data: unknown, nonce: string): IslandLink | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.t !== ISLAND_LINK_MSG || d.n !== nonce || typeof d.href !== 'string') return null;
  let url: URL;
  try { url = new URL(d.href); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const at = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0);
  return { href: url.href, menu: d.menu === true, browser: d.browser === true, x: at(d.x), y: at(d.y) };
}
