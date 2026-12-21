/**
 * Which ancestors clip an element: the one rule every "visible box of this element" measure in
 * the app goes through (toolbar-bounds, the notes bubble menu, thread live lines, page find,
 * plugin bounds, the truncation peek).
 *
 * An ancestor's overflow clips a descendant only when the descendant's containing block chain
 * passes through it. A `position: fixed` element escapes every overflow above it up to an
 * ancestor that makes a containing block for fixed boxes (transform, filter, contain, ...), and a
 * `position: absolute` one escapes every unpositioned ancestor that makes none. 2026-11-10 review:
 * a full-screen Files sheet (`position: fixed`) sits inside the old one-column panel's
 * `overflow: hidden`, and counting that column clamped the Ask here / Quote toolbar into it.
 * A clip-path or mask clips everything painted inside it, fixed boxes included.
 */

/** The parts of a computed style the rule reads (a CSSStyleDeclaration has them all). */
export interface ClipStyle {
  position: string;
  overflowX: string;
  overflowY: string;
  transform: string;
  perspective: string;
  filter: string;
  backdropFilter?: string;
  contain: string;
  willChange: string;
  containerType?: string;
  contentVisibility?: string;
  clipPath?: string;
  mask?: string;
}

interface Facts {
  position: string;
  /** Makes a containing block for fixed and absolute descendants. */
  block: boolean;
  /** Its overflow (or paint containment) clips each axis of what it contains. */
  x: boolean;
  y: boolean;
  /** A clip-path or mask: clips every descendant, both axes. */
  path: boolean;
}

/** Per-pass cache of style facts (a measure that walks many chains reads each element once). */
export type ClipFactsCache = Map<Element, Facts>;

export interface ClipAncestor { el: Element; x: boolean; y: boolean }

const set = (v: string | undefined) => !!v && v !== 'none';

export function clipFacts(cs: ClipStyle): Facts {
  const paint = /\b(paint|strict|content)\b/.test(cs.contain) || cs.contentVisibility === 'auto';
  const block = set(cs.transform) || set(cs.perspective) || set(cs.filter) || set(cs.backdropFilter)
    || /\b(layout|paint|strict|content)\b/.test(cs.contain)
    || /\b(transform|perspective|filter|backdrop-filter|contain)\b/.test(cs.willChange)
    || (!!cs.containerType && cs.containerType !== 'normal')
    || cs.contentVisibility === 'auto';
  return {
    position: cs.position,
    block,
    x: paint || cs.overflowX !== 'visible',
    y: paint || cs.overflowY !== 'visible',
    path: set(cs.clipPath) || set(cs.mask),
  };
}

export interface ClipAncestorsOptions {
  /** Judge the start element too: its own overflow clips the content inside it. */
  self?: boolean;
  /** Stop before this ancestor (exclusive); the document element always ends the walk. */
  stop?: Node | null;
  cache?: ClipFactsCache;
  /** The style reader (tests pass a stand-in); defaults to the element's own window. */
  styleOf?: (el: Element) => ClipStyle;
}

/** The ancestors that clip `node`, innermost first, with the axes each one clips. */
export function clippingAncestors(node: Node | null, opts: ClipAncestorsOptions = {}): ClipAncestor[] {
  const out: ClipAncestor[] = [];
  if (!node) return out;
  const start = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!start) return out;
  const root = start.ownerDocument?.documentElement ?? null;
  const read = opts.styleOf ?? ((el: Element) => (el.ownerDocument.defaultView ?? window).getComputedStyle(el));
  const facts = (el: Element): Facts => {
    let f = opts.cache?.get(el);
    if (!f) { f = clipFacts(read(el)); opts.cache?.set(el, f); }
    return f;
  };
  // How the subtree judged so far is positioned: decides which ancestors clip it.
  let mode = 'static';
  // A text node's parent holds it in flow, so the parent is judged like any ancestor.
  let el: Element | null = start;
  if (start === node) {
    const own = facts(start);
    if (opts.self && start !== root && start !== opts.stop && (own.x || own.y || own.path)) {
      out.push({ el: start, x: own.x || own.path, y: own.y || own.path });
    }
    mode = own.position;
    el = start.parentElement;
  }
  for (; el && el !== root && el !== opts.stop; el = el.parentElement) {
    const f = facts(el);
    const holds = mode === 'fixed' ? f.block
      : mode === 'absolute' ? f.block || f.position !== 'static'
        : true;
    const x = (holds && f.x) || f.path;
    const y = (holds && f.y) || f.path;
    if (x || y) out.push({ el, x, y });
    // Once it holds the subtree, the ancestors above judge this one's own box.
    if (holds) mode = f.position === 'fixed' || f.position === 'absolute' ? f.position : 'static';
  }
  return out;
}

/** A box on the page, in window coordinates. */
export interface Box { left: number; top: number; right: number; bottom: number }

/** No bound on any side: what clips nothing. */
const OPEN: Box = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };

/** The window's own box. */
export const windowBox = (): Box => ({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });

/**
 * Where a clipping ancestor cuts what it holds: its box inside its borders (a scroll bar too), each edge
 * read at its fractional place, never past it: clientHeight is rounded, so an edge read from it alone sat
 * 0.25 px past the real one at 390 px (2026-12-14, the old cards' Undo a fraction out of view). An element
 * that gives no client sizes (an inline one, a stand-in) cuts at its border box.
 */
function clipEdgesOf(el: Element): Box {
  const r = el.getBoundingClientRect();
  if (!el.clientWidth && !el.clientHeight) return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  const cs = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  const top = r.top + (el.clientTop || 0);
  const left = r.left + (el.clientLeft || 0);
  return {
    top, left,
    bottom: Math.min(top + el.clientHeight, r.bottom - (parseFloat(cs.borderBottomWidth) || 0)),
    right: Math.min(left + el.clientWidth, r.right - (parseFloat(cs.borderRightWidth) || 0)),
  };
}

const cut = (a: Box, b: Box): Box => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });

/**
 * The part of the page `node` can be seen in, as each box that really clips it (clippingAncestors) leaves
 * it, innermost first: each box is cut by every one outside it and by `outer` (none given: no bound), on
 * the axes it clips. A box with no size (display: contents) clips nothing. The one "visible box of this
 * element" measure: the toolbar over a selection (toolbar-bounds.ts), the live lines of a thread
 * (thread-live-lines.ts), the old cards' stay label and focus (stay-press-place.ts, ack-stay-focus.ts).
 */
export function visibleBoxes(node: Node | null, opts: ClipAncestorsOptions & { outer?: Box } = {}): Box[] {
  const clips = clippingAncestors(node, opts);
  const boxes: Box[] = [];
  let clip = opts.outer ?? OPEN;
  // Outermost first, so each box is already cut by everything around it.
  for (let i = clips.length - 1; i >= 0; i--) {
    const { el, x, y } = clips[i]!;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const e = clipEdgesOf(el);
    clip = cut(clip, { left: x ? e.left : clip.left, right: x ? e.right : clip.right, top: y ? e.top : clip.top, bottom: y ? e.bottom : clip.bottom });
    boxes.unshift(clip);
  }
  return boxes;
}

/** The part of the window `node` can be seen in: the window cut by every box that clips it (visibleBoxes). */
export const viewOf = (node: Node | null): Box => visibleBoxes(node, { outer: windowBox() })[0] ?? windowBox();
