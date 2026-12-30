/**
 * Render path for assistant text that may carry RAW HTML.
 *
 * Models write HTML now, and we render it natively — which means a reply can hold
 * real interactive DOM (a CSS-only radio stepper, a `<details>`, a form-ish
 * layout). One re-render of the whole message destroys that: setting innerHTML
 * rebuilds every node, so the radio the user clicked snaps back. During streaming
 * that happened on every delta.
 *
 * So a rich message is rendered as MANY blocks instead of one: the completed
 * top-level chunks (frozen — same html string every render, so React never
 * touches their DOM) plus one growing tail. splitRichChunks owns the invariant
 * that a frozen chunk can never change; this file owns the React mechanics that
 * turn that into "the DOM is never rewritten":
 *
 * 1. Chunk props are PRIMITIVES (text/kind/id), never the chunk object, so the
 *    memo() actually blocks the re-render — a fresh object per split would defeat
 *    it silently.
 * 2. The two branches carry distinct keys. React cannot turn a
 *    dangerouslySetInnerHTML node into a children node in place, and
 *    `hasRichContent` flips MID-STREAM the moment the model types its first tag.
 * 3. A chunk's React key is derived from its INDEX, never its text. A chunk
 *    promoted from tail to stable gains its boundary blank line, so a text-derived
 *    key changed exactly when the chunk was meant to become permanent — React
 *    unmounted it, which reloads an iframe island and resets widget state.
 *
 * A plain message (no tags at all) takes the original single-div path unchanged,
 * because none of the above buys anything there and markdown is happier parsed
 * whole.
 *
 * Two things model markup is NOT allowed to do, handled here rather than trusted:
 *  · CSS may not escape the MESSAGE — one scope id per RichMarkdown instance is
 *    stamped on the `.rich-blocks` wrapper, and scopeStyleHtml rewrites every rule
 *    under it. Message-level, not chunk-level: the `<style>` and the markup it
 *    styles are usually in different chunks (a blank line between them IS a chunk
 *    boundary), so a per-chunk scope could never match. `.rich-html-chunk` adds
 *    paint/layout containment on top.
 *  · a script may not run in the app's origin — a script-bearing chunk goes to a
 *    sandboxed iframe island (`allow-scripts` and nothing else, so it has no
 *    same-origin access, no cookies, no DOM of ours), never to innerHTML.
 */
import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { holdImageBoxesIn } from '@/utils/image-size-hold';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { shortLinkLabelsHtml } from '@/utils/short-link-labels';
import { useLabelReader } from '@/hooks/useEntityLabels';
import { useStableHtml } from '@/hooks/useStableHtml';
import { STAY_LIVE } from '@/utils/stay-live';
import { openExternalLink, openInDefaultBrowser } from '@/plugins/link-handlers';
import { showLinkMenu } from '@/plugins/LinkCaptureHost';
import {
  splitRichChunks, scopeStyleHtml, hasRichContent, extractAppHtml, isAppComplete,
  collapseHtmlBlankLines, stripTransparentWrapper, richScopeId, richChunkKey, type RichChunk,
} from '@/utils/rich-blocks';
import { islandRuntimeScript, readLinkMessage, readResultMessage, readStateMessage, type IslandItems } from './island-runtime';
import { flushIslands, islandStoreKey, offerIslandResult, readIsland, saveIslandItems, type IslandResult } from './island-store';
import { IslandHostContext } from './island-host';
import { IslandResultCard } from './IslandResultCard';
import { IslandPreview } from './IslandPreview';
import { FRAGMENT_BASE_CSS, isIslandDocument } from './island-preview';
import { injectAtHeadTop, newFrameNonce } from '@/utils/frame-document';

/** An island can never be shorter than this or taller than this (px). */
const ISLAND_MIN_H = 40;
const ISLAND_MAX_H = 1600;

/**
 * Content Security Policy for every island document.
 *
 * The sandbox already denies same-origin access; this denies the NETWORK. Without
 * it a model-written script in a frame we mounted can beacon out (`fetch`,
 * `new Image().src`, a websocket) — from the user's machine, with whatever the
 * model chose to put in the URL. `default-src 'none'` closes all of that; images
 * and inline CSS/JS are the only things a visual widget actually needs.
 */
const ISLAND_CSP = '<meta http-equiv="Content-Security-Policy" content="'
  + "default-src 'none'; img-src data: blob: https:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
  + '">';

/**
 * Markdown text, block-stable when it carries HTML.
 *
 * `scope` is the caller's stable per-message id (the same value it passes to
 * useSuggestSegments); it only has to be stable across re-renders of the SAME
 * message, and keeps two messages' scoped CSS from colliding. With no `scope` a
 * per-instance `useId` stands in, which is stable for as long as this component
 * instance lives.
 */
export function RichMarkdown({ text, cwd, host, inlineImages, scope, onClick, hostRef, shortLinks = false }: {
  text: string;
  /** A bare URL or path reads as a short label, the whole address its tooltip (a card's words; utils/short-link-labels.ts). */
  shortLinks?: boolean;
  /** Session cwd, so relative file paths in the prose stay clickable. */
  cwd?: string;
  /**
   * The machine the words came from (absent: this one), so a picture loads from there; and
   * `inlineImages: false` while that machine is not known, so no picture loads from the wrong one
   * (hooks/useAgentFileOpener.ts `render`). Both absent: rendered exactly as before.
   */
  host?: string;
  inlineImages?: boolean;
  scope?: string;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  /**
   * Selection-freeze host (useSelectionFrozen). Lands on the single markdown div
   * on the plain path, so an ordinary message's DOM is exactly what it was.
   */
  hostRef?: RefObject<HTMLDivElement | null>;
}) {
  const labels = useLabelReader();
  const fallbackScope = useId();
  const scopeId = useMemo(() => richScopeId(scope ?? fallbackScope), [scope, fallbackScope]);
  // A bare whole-reply wrapper is dropped before ANY other question is asked:
  // left in, it makes the message one never-freezing, paint-contained chunk and
  // swallows the first heading. Both the precheck and the split must see the same
  // text, so this is the one place it happens.
  const body = useMemo(() => stripTransparentWrapper(text), [text]);
  // One pass per text change: the precheck and the split share a memo, and a
  // plain message never pays for the split at all.
  const split = useMemo(() => (hasRichContent(body) ? splitRichChunks(body) : null), [body]);
  const noImages = inlineImages === false;
  const plainHtml = useMemo(
    () => {
      if (split) return '';
      const html = labels.read(() => renderMarkdownWithRefs(body, cwd, host, noImages ? { inlineImages: false } : undefined));
      return shortLinks ? shortLinkLabelsHtml(html) : html;
    },
    [split, body, cwd, host, noImages, labels, shortLinks],
  );
  const plainProp = useStableHtml(plainHtml);
  // The host for the image hold (utils/image-size-hold.ts) and the caller's
  // selection-freeze ref, one element.
  const ownHost = useRef<HTMLDivElement | null>(null);
  const setHost = useCallback((el: HTMLDivElement | null) => {
    ownHost.current = el;
    if (hostRef) hostRef.current = el;
  }, [hostRef]);
  // A reply drawn again (its persisted row replacing the stream) keeps each
  // image's box while it decodes; this runs before the conversation's own
  // layout effect measures the column.
  useLayoutEffect(() => { holdImageBoxesIn(ownHost.current); });

  if (!split) {
    return (
      <div
        key="plain"
        ref={setHost}
        className="markdown-body"
        // Words: what they link to opens on a greyed thread card too (utils/stay-live.ts).
        {...STAY_LIVE}
        onClick={onClick}
        // Stable prop identity, NOT an inline literal: React 19 rewrites
        // innerHTML on every re-render of this element unless the prop object
        // is the same one (see useStableHtml). That rewrite is what used to
        // destroy a selection inside a streaming reply on the next delta.
        dangerouslySetInnerHTML={plainProp}
      />
    );
  }

  const chunks = split.tail ? [...split.stable, split.tail] : split.stable;
  // The box outside the wrapper holds the reply's paint and clicks in (globals.css,
  // `.wn-model-html`): the reply's own CSS can restyle the wrapper (`body` maps to it)
  // and every chunk, but no rule of the reply can match the box.
  return (
    <div key="rich" className="rich-blocks-box wn-model-html">
      <div ref={setHost} className="rich-blocks" data-rblk={scopeId} {...STAY_LIVE} onClick={onClick}>
        {chunks.map((chunk, i) => {
          const key = richChunkKey(scopeId, i);
          if (chunk.kind === 'app') return <AppChunk key={key} chunk={chunk} messageScope={scope} />;
          return <RichChunkView key={key} text={chunk.text} kind={chunk.kind} scopeId={scopeId} cwd={cwd} host={host} noImages={noImages} shortLinks={shortLinks} />;
        })}
      </div>
    </div>
  );
}

/**
 * One finished (or tail) markdown/HTML chunk.
 *
 * memo + primitive props is what keeps an unchanged chunk from re-rendering at
 * all, and `useStableHtml` is what keeps the DOM untouched when it does re-render:
 * React 19 rewrites innerHTML whenever the prop OBJECT changes identity, string
 * equality no longer buys anything (hooks/useStableHtml.ts). Only the entity-label
 * version can invalidate the html itself, because a pill's text lives in that store.
 */
const RichChunkView = memo(function RichChunkView({ text, kind, scopeId, cwd, host, noImages = false, shortLinks = false }: {
  text: string;
  kind: RichChunk['kind'];
  /** The MESSAGE's scope id — used to confine this chunk's CSS, not as a key. */
  scopeId: string;
  cwd?: string;
  /** As RichMarkdown's `host` / `inlineImages: false`. */
  host?: string;
  noImages?: boolean;
  /** As RichMarkdown's `shortLinks`. */
  shortLinks?: boolean;
}) {
  // This is the ONE render path allowed to keep a model `<style>` (allowStyle),
  // because it is the one that scopes it: everywhere else a `<style>` would be
  // unconfined page-author CSS. The label reader is this LEAF's own (what lets
  // memo() block everything else): the render reads through it, and the memo runs
  // again when a name it read changes.
  const labels = useLabelReader();
  const rendered = useMemo(
    // A blank line ends the raw-HTML block for CommonMark, which then
    // markdown-parses the rest of the element and destroys it: CSS turns into
    // `<p>`/`<br>` inside a `<style>`, and an indented SVG child turns into a code
    // block. Collapsed HERE, not in renderMarkdownWithRefs: this is the only
    // surface that keeps model markup at all, and the chunker must keep seeing the
    // text byte-for-byte as it arrived.
    () => labels.read(() => renderMarkdownWithRefs(collapseHtmlBlankLines(text), cwd, host, { allowStyle: true, ...(noImages ? { inlineImages: false } : {}) })),
    [text, cwd, host, noImages, labels],
  );
  const html = useMemo(() => {
    const scoped = scopeStyleHtml(rendered, scopeId);
    return shortLinks ? shortLinkLabelsHtml(scoped) : scoped;
  }, [rendered, scopeId, shortLinks]);
  const htmlProp = useStableHtml(html);
  return (
    <div
      className={`markdown-body rich-chunk${kind === 'html' ? ' rich-html-chunk' : ''}`}
      dangerouslySetInnerHTML={htmlProp}
    />
  );
});

/** How long a finished block's preview waits for the real island to draw (ms). */
const ISLAND_HANDOVER_MAX_MS = 2500;
/** After the real island's first height, the time its page gets to draw (ms). */
const ISLAND_HANDOVER_SETTLE_MS = 120;

/**
 * A script-bearing chunk: a live, script-free preview while it arrives, the
 * sandboxed island once complete.
 *
 * A block that was complete when it mounted (a saved reply, a reload) is the
 * island alone. One seen arriving keeps its preview on top while the island
 * loads underneath, invisible, in the room the preview took, and gives way once
 * the island has measured itself and drawn, so the block never collapses to
 * nothing between the two.
 */
function AppChunk({ chunk, messageScope }: { chunk: RichChunk; messageScope?: string }) {
  const complete = isAppComplete(chunk);
  const [streamed] = useState(() => !complete);
  const [handedOver, setHandedOver] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [previewH, setPreviewH] = useState(ISLAND_MIN_H);
  const html = extractAppHtml(chunk);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onDrawn = useCallback(() => {
    if (settle.current) return;
    setDrawn(true);
    settle.current = setTimeout(() => setHandedOver(true), ISLAND_HANDOVER_SETTLE_MS);
  }, []);
  // A raw-HTML block (no fence) can read complete and then open a new element:
  // it is arriving again, so the next completion hands over afresh.
  useEffect(() => {
    if (complete) return;
    if (settle.current) { clearTimeout(settle.current); settle.current = null; }
    setHandedOver(false);
    setDrawn(false);
  }, [complete]);
  useEffect(() => {
    if (!complete || !streamed || handedOver) return;
    const t = setTimeout(() => setHandedOver(true), ISLAND_HANDOVER_MAX_MS);
    return () => clearTimeout(t);
  }, [complete, streamed, handedOver]);
  useEffect(() => () => { if (settle.current) clearTimeout(settle.current); }, []);

  if (!streamed) return <HtmlAppIsland html={html} messageScope={messageScope} />;
  const live = !complete || !handedOver;
  // The room the preview took stays until the island has measured itself, also
  // when the wait ran out first (a hidden window does not load a lazy frame).
  return (
    <div className="rich-app-stream" style={complete && !drawn ? { minHeight: `${previewH}px` } : undefined}>
      {complete && (
        <HtmlAppIsland html={html} messageScope={messageScope} pending={!handedOver} onDrawn={onDrawn} />
      )}
      {live && (
        <IslandPreview
          html={html}
          minHeight={ISLAND_MIN_H}
          maxHeight={ISLAND_MAX_H}
          onHeight={setPreviewH}
          overlay={complete}
        />
      )}
    </div>
  );
}

/**
 * Height reporter injected into every island.
 *
 * An iframe has no intrinsic height, so without this the block is a fixed-height
 * box with its own scrollbar — which reads as broken. The frame measures itself
 * and posts up; the parent is the only thing allowed to resize it. `'*'` as the
 * target origin is not a leak: a sandboxed frame has an opaque origin, so there
 * is no origin to name, and the payload is a number the parent already knows.
 */
function heightReporter(key: string): string {
  // The content's own height: `scrollHeight` never reads below the frame's
  // current height, so a frame opened at a remembered height could never shrink.
  return `<script>(function(){var k=${JSON.stringify(key)};function r(){try{var e=document.documentElement,`
    + `b=document.body;parent.postMessage({t:'wn-island-h',k:k,`
    + `h:Math.max(e.getBoundingClientRect().height,b?b.scrollHeight:0)},'*')}catch(x){}}`
    + `r();addEventListener('load',r);`
    + `if(window.ResizeObserver)new ResizeObserver(r).observe(document.documentElement)})()</script>`;
}

/** Does this document already declare its own CSP? Then leave it alone. */
function hasCspMeta(html: string): boolean {
  return /<meta[^>]+http-equiv\s*=\s*["']?content-security-policy/i.test(html);
}

/**
 * Wrap island content in a document.
 *
 * Content that already IS a document keeps its own head (a model that wrote
 * `<!doctype html>` chose its own styling); it only gets the runtime, the reporter
 * and the CSP. Everything else gets a minimal frame. The font is spelled out rather
 * than inherited: a separate document inherits nothing from ours, so `font-family:
 * inherit` there would silently mean "browser default".
 *
 * The runtime (island-runtime.ts) goes first in the head, before any script of the
 * model's, so the page's own first line can already read its saved state.
 */
function wrapIslandHtml(html: string, key: string, seed: IslandItems, linkNonce: string): string {
  const reporter = heightReporter(key);
  const runtime = islandRuntimeScript(key, seed, linkNonce);
  const csp = hasCspMeta(html) ? '' : ISLAND_CSP;
  if (isIslandDocument(html)) {
    // The head a `<meta>` needs to apply, and before any script of the model's: it could read the link nonce.
    const top = csp + runtime;
    const withHead = injectAtHeadTop(html, top) ?? `<head>${top}</head>${html}`;
    return /<\/body\s*>/i.test(withHead)
      ? withHead.replace(/<\/body\s*>/i, (m) => `${reporter}${m}`)
      : withHead + reporter;
  }
  return `<!doctype html><html><head>${csp}${runtime}<style>${FRAGMENT_BASE_CSS}</style></head>`
    + `<body>${html}${reporter}</body></html>`;
}

/**
 * The last height each island measured, by its store key, so the same island
 * mounted again (the streamed reply giving way to the saved one, a reload of the
 * column) opens at its own height instead of growing from ISLAND_MIN_H.
 */
const islandHeights = new Map<string, number>();
const ISLAND_HEIGHTS_MAX = 200;

function rememberIslandHeight(storeKey: string, h: number): void {
  islandHeights.delete(storeKey);
  islandHeights.set(storeKey, h);
  if (islandHeights.size > ISLAND_HEIGHTS_MAX) {
    const oldest = islandHeights.keys().next().value;
    if (oldest !== undefined) islandHeights.delete(oldest);
  }
}

/** How long an unmounted island still takes its frame's last messages (ms). */
const ISLAND_LATE_MS = 2000;

/** A name for one frame's messages, made once per mounted island. */
function newFrameKey(): string {
  return `wf${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/**
 * Model-written HTML that runs: a seamless sandboxed iframe.
 *
 * `sandbox="allow-scripts"` and nothing else — NEVER allow-same-origin, which
 * together with allow-scripts would let the frame reach into the app's DOM,
 * storage and cookies and remove its own sandbox.
 *
 * The document is built ONCE per mounted island from the html and the state saved
 * for it, and never again while it stays mounted: a new `srcDoc` reloads the frame,
 * which is the reset this exists to prevent. Nothing about the message (its id, its
 * chunk key) is in it. When the island is mounted again anyway, the saved state is
 * in the new document, so the page comes back where the user left it.
 *
 * Every message is taken only from THIS frame (`event.source`), so one island can
 * neither resize nor write the state of another.
 */
const HtmlAppIsland = memo(function HtmlAppIsland({ html, messageScope, pending, onDrawn }: {
  html: string;
  /** The message's own id (the caller's `scope`): the same quiz in a new reply is a new island. */
  messageScope?: string;
  /** Still under its live preview: laid out and running, not yet shown. */
  pending?: boolean;
  /** Called once the frame has measured itself. */
  onDrawn?: () => void;
}) {
  const host = useContext(IslandHostContext);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [frameKey] = useState(newFrameKey);
  // Only the runtime's own closure in the frame knows it (island-runtime.ts), so a script cannot say a link was pressed.
  const [linkNonce] = useState(newFrameNonce);
  const storeKey = useMemo(
    () => islandStoreKey(html, host.sessionId, messageScope),
    [html, host.sessionId, messageScope],
  );
  const [height, setHeight] = useState(() => islandHeights.get(storeKey) ?? ISLAND_MIN_H);
  // Read once per document: the state the page writes later reaches the store, and
  // must not rebuild the document it came from.
  const srcDoc = useMemo(
    () => wrapIslandHtml(html, frameKey, readIsland(storeKey).items, linkNonce),
    [html, frameKey, linkNonce, storeKey],
  );
  const [result, setResult] = useState<IslandResult | undefined>(() => readIsland(storeKey).result);
  useEffect(() => { setResult(readIsland(storeKey).result); }, [storeKey]);

  const onDrawnRef = useRef(onDrawn);
  onDrawnRef.current = onDrawn;

  useEffect(() => {
    // The frame's window, held past unmount: a frame taken down right after a click
    // (a question folding, the stream copy giving way to the saved row) still has its
    // last write in flight, and that write must reach the store.
    let frame: Window | null = frameRef.current?.contentWindow ?? null;
    let mounted = true;
    const onMessage = (e: MessageEvent) => {
      if (!frame) frame = frameRef.current?.contentWindow ?? null;
      if (!frame || e.source !== frame) return;
      const d = e.data as { t?: string; k?: string; h?: number } | null;
      if (d && d.t === 'wn-island-h' && d.k === frameKey && typeof d.h === 'number') {
        const h = Math.min(ISLAND_MAX_H, Math.max(ISLAND_MIN_H, Math.ceil(d.h)));
        rememberIslandHeight(storeKey, h);
        if (mounted) setHeight(h);
        onDrawnRef.current?.();
        return;
      }
      const items = readStateMessage(e.data, frameKey);
      if (items) { saveIslandItems(storeKey, items); return; }
      const link = readLinkMessage(e.data, linkNonce);
      if (link) {
        // A press in the frame activates this window too.
        if (navigator.userActivation?.isActive !== true) return;
        if (link.menu) {
          const box = frameRef.current?.getBoundingClientRect();
          if (box) showLinkMenu(link.href, { x: box.left + link.x, y: box.top + link.y });
        } else if (link.browser) openInDefaultBrowser(link.href);
        else openExternalLink(link.href);
        return;
      }
      const text = readResultMessage(e.data, frameKey);
      if (text !== null) {
        const offered = offerIslandResult(storeKey, text);
        if (mounted) setResult(offered);
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      mounted = false;
      flushIslands(storeKey);
      setTimeout(() => {
        window.removeEventListener('message', onMessage);
        flushIslands(storeKey);
      }, ISLAND_LATE_MS);
    };
  }, [frameKey, linkNonce, storeKey]);

  return (
    <div className={`rich-island-wrap${pending ? ' rich-island-pending' : ''}`}>
      <iframe
        ref={frameRef}
        className="rich-island"
        sandbox="allow-scripts"
        allowTransparency
        loading="lazy"
        title="Interactive block"
        style={{ height: `${height}px`, background: 'transparent' }}
        srcDoc={srcDoc}
      />
      {result && !result.dismissed && (
        <IslandResultCard
          storeKey={storeKey}
          result={result}
          onChange={setResult}
          sendResult={host.sendResult}
        />
      )}
    </div>
  );
});
