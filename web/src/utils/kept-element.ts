/**
 * Elements a panel keeps while what is in them changes (experiment stable_chat_scrollers).
 *
 * Why: in the macOS app, WebKit keeps the scrolling-tree node of a scroll box that was scrolled
 * with real trackpad input alive after the page removes the box (its end-of-scroll timer holds the
 * node, the node holds the box's layers and their tiles). Every session switch built the chat's
 * scroll box again, so every switch left one behind with its picture memory, until the app quit.
 * A box that stays the same element is never removed, so it leaves nothing behind.
 *
 * How: the elements on the way down to the scroll box (the panel root, its split, the chat column,
 * the body, the thread frame, the scroll box) are created here, outside React, once per panel. The
 * component that renders a session (keyed by the session as before, so all of its state is fresh)
 * fills them through portals (`KeptBox`), writes their class, attributes, style and ref, and places
 * each one in its parent right after a small anchor it renders where the element used to be. Only
 * nodes around a kept element are ever moved, never the kept element itself: moving an element out
 * of its parent tears down its box exactly as removing it does. Hiding one with `display: none`
 * tears it down too, so a chain is hidden only while nobody shows it (a missing session, a crash
 * notice, a Suspense fallback), never on a switch.
 *
 * Events: the React handlers of a kept element sit on its anchor, whose child in React's tree is the
 * portal, so everything drawn inside (and whatever that content portals elsewhere) reaches them in
 * React's order, with React's stopPropagation, as it reached the div (React handles them at the
 * innermost kept element now, not at the page root, so a native listener on a kept element runs
 * after them, and their stopPropagation stops it). A handler there gets the template as
 * `currentTarget`, and on the native path a plain DOM event: read `target`, never `currentTarget`
 * or `nativeEvent`. The chain's root has a second
 * template for them, after the element: React attaches a ref only after the content's own layout
 * effects, so the root's anchor has to be an earlier sibling of the content for the root to be in
 * the page when the content first measures (the deeper elements are placed by their parents). An event aimed at a kept
 * element itself (a press on its own padding, its scroll) has no React path through the anchors:
 * it reaches the handlers of its chain through native listeners here, inner first as it bubbles.
 *
 * Pure DOM, no React: tests/web/kept-element.test.ts.
 */
import { log } from '@/utils/log';

/** Attribute on the anchor a kept element sits right after, naming it (CSS skips it, see globals.css). */
export const KEPT_ANCHOR_ATTR = 'data-kept-anchor';
/** Attribute on every kept element, for tests and the leak probe. */
export const KEPT_ATTR = 'data-kept';

type Listener = (event: Event) => void;

interface Applied {
  className: string;
  attrs: Map<string, string>;
  style: Map<string, string>;
}

interface KeptState {
  name: string;
  claims: number;
  applied: Applied;
  /** The handler each event prop points at now, read by the one native listener per prop. */
  handlers: Map<string, Listener>;
  /** Native listeners registered for the current owner, removed when it lets go. */
  natives: Map<string, Listener>;
  /** The owner's ref, detached when it lets go (a callback ref's own cleanup when it returned one). */
  ref: unknown;
  refCleanup: (() => void) | null;
  /** Hidden because nobody shows it (also from its creation until the first owner). */
  hiddenUnclaimed: boolean;
  /** Hidden because React hid its anchor (a Suspense fallback, a hidden Activity). */
  hiddenWithAnchor: boolean;
  /** The kept element inside this one, if any. */
  child: HTMLElement | null;
  /** The chain's first element: placed by its own anchor in the host's DOM, not by a kept parent. */
  root: boolean;
  /** The chain's scroll box: back to the top for its next owner. */
  scrolls: boolean;
  resetDue: boolean;
  /** Whether the current owner wrote its props yet (its first write starts from a clean element). */
  owned: boolean;
  /** The props the owner wrote last, to skip a render that changed none of them. */
  lastProps: Record<string, unknown> | null;
}

const states = new WeakMap<HTMLElement, KeptState>();

function stateOf(el: HTMLElement): KeptState {
  let s = states.get(el);
  if (!s) {
    s = {
      name: el.getAttribute(KEPT_ATTR) ?? '',
      claims: 0,
      applied: { className: el.className, attrs: new Map(), style: new Map() },
      handlers: new Map(),
      natives: new Map(),
      ref: null,
      refCleanup: null,
      hiddenUnclaimed: false,
      hiddenWithAnchor: false,
      child: null,
      root: false,
      scrolls: false,
      resetDue: false,
      owned: false,
      lastProps: null,
    };
    states.set(el, s);
  }
  return s;
}

/**
 * A chain of kept elements, each the only kept child of the one before it: `names[0]` is the
 * chain's root (placed by its own anchor in the host's DOM), the last is the scroll box. Every one
 * starts hidden until an owner shows it, so a level nobody draws never shows as an empty frame.
 */
export function createKeptChain<N extends string>(names: readonly N[]): Record<N, HTMLDivElement> {
  const out = {} as Record<N, HTMLDivElement>;
  let parent: HTMLDivElement | null = null;
  for (const name of names) {
    const el = document.createElement('div');
    el.setAttribute(KEPT_ATTR, name);
    const s = stateOf(el);
    s.scrolls = name === names[names.length - 1];
    s.root = !parent;
    s.hiddenUnclaimed = true;
    el.style.display = 'none';
    if (parent) { parent.appendChild(el); stateOf(parent).child = el; }
    out[name] = el;
    parent = el;
  }
  return out;
}

/**
 * Event props whose events can be aimed at the kept element itself, as native listeners that act
 * only then (everything from inside goes through the anchor's React handler). A scroll is always
 * the element's own.
 */
const SELF_EVENTS: Record<string, { type: string; capture: boolean; always?: boolean }> = {
  onClick: { type: 'click', capture: false },
  onScroll: { type: 'scroll', capture: false, always: true },
  onPointerDownCapture: { type: 'pointerdown', capture: true },
  onFocusCapture: { type: 'focusin', capture: true },
  onKeyDownCapture: { type: 'keydown', capture: true },
};

/**
 * Whether an event comes from `el` itself or from a kept element inside it with only kept
 * elements between: such a target has no React path to the anchors (React finds the nearest
 * element it drew around it, outside the chain), so the chain's own listeners carry it.
 */
function fromKeptOnly(target: EventTarget | null, el: HTMLElement): boolean {
  for (let n = target as Node | null; n; n = n.parentNode) {
    if (n === el) return true;
    if (!(n instanceof Element) || !n.hasAttribute(KEPT_ATTR)) return false;
  }
  return false;
}

/** CSS properties React writes without a unit (the ones a kept element's style may use). */
const UNITLESS = new Set(['flex', 'flexGrow', 'flexShrink', 'opacity', 'order', 'zIndex', 'lineHeight', 'fontWeight']);

const SKIPPED_PROPS = new Set(['children', 'className', 'style', 'ref', 'key', 'suppressHydrationWarning']);

function attrName(prop: string): string | null {
  if (prop.startsWith('data-') || prop.startsWith('aria-')) return prop;
  switch (prop) {
    case 'id': case 'role': case 'title': case 'hidden': case 'dir': case 'lang': return prop;
    case 'tabIndex': return 'tabindex';
    default: return null;
  }
}

function attrValue(prop: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (prop === 'hidden') return value ? '' : null;
  if (value === false && !prop.startsWith('data-') && !prop.startsWith('aria-')) return null;
  return String(value);
}

function styleValue(key: string, value: unknown): string | null {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return null;
  if (typeof value === 'number' && !key.startsWith('--') && !UNITLESS.has(key)) return `${value}px`;
  return String(value);
}

function setStyle(el: HTMLElement, key: string, value: string | null): void {
  if (key.startsWith('--')) {
    if (value === null) el.style.removeProperty(key);
    else el.style.setProperty(key, value);
    return;
  }
  (el.style as unknown as Record<string, string>)[key] = value ?? '';
}

/** What `display` should read now: none while hidden for either reason, else the owner's. */
function syncDisplay(el: HTMLElement, s: KeptState): void {
  setStyle(el, 'display', s.hiddenUnclaimed || s.hiddenWithAnchor ? 'none' : (s.applied.style.get('display') ?? null));
}

const warned = new Set<string>();
function warnOnce(key: string, message: string, data: Record<string, unknown>): void {
  if (warned.has(key)) return;
  warned.add(key);
  log.warn('kept-element', message, data);
}

function sameProps(a: Record<string, unknown> | null, b: Record<string, unknown>): boolean {
  if (!a) return false;
  const keys = Object.keys(b);
  if (keys.length !== Object.keys(a).length) return false;
  for (const k of keys) {
    if (a[k] === b[k]) continue;
    if (k !== 'style') return false;
    const x = (a[k] ?? {}) as Record<string, unknown>;
    const y = (b[k] ?? {}) as Record<string, unknown>;
    const ks = Object.keys(y);
    if (ks.length !== Object.keys(x).length || ks.some((sk) => x[sk] !== y[sk])) return false;
  }
  return true;
}

/**
 * A new owner starts from the element as it was created: what the last one's hooks wrote by hand
 * (a depth attribute, a drag's class, a custom property) is not the next session's.
 */
function resetForOwner(el: HTMLElement, s: KeptState): void {
  for (const name of el.getAttributeNames()) if (name !== KEPT_ATTR) el.removeAttribute(name);
  s.applied = { className: '', attrs: new Map(), style: new Map() };
}

/** Whether a prop is an event handler (React's `on` + capital letter). */
export const isEventProp = (prop: string) => /^on[A-Z]/.test(prop);

/**
 * Write `props` (a React div's props, its event handlers excepted: they sit on the anchor) onto a
 * kept element. The owner's first write starts from a clean element; later ones change only what
 * differs from its own last write, as React does, so what its hooks add by hand stays.
 */
export function applyKeptProps(el: HTMLElement, props: Record<string, unknown>): void {
  const s = stateOf(el);
  if (s.owned && sameProps(s.lastProps, props)) return;
  if (!s.owned) { resetForOwner(el, s); s.owned = true; }
  s.lastProps = props;
  const a = s.applied;
  const className = typeof props.className === 'string' ? props.className : '';
  if (a.className !== className) el.className = className;
  a.className = className;

  const attrs = new Map<string, string>();
  for (const [prop, value] of Object.entries(props)) {
    if (SKIPPED_PROPS.has(prop) || isEventProp(prop)) continue;
    const name = attrName(prop);
    if (!name) { warnOnce(`prop:${prop}`, 'a kept element was given a prop it cannot carry', { prop, element: s.name }); continue; }
    const v = attrValue(prop, value);
    if (v !== null) attrs.set(name, v);
  }
  for (const name of a.attrs.keys()) if (!attrs.has(name)) el.removeAttribute(name);
  for (const [name, v] of attrs) if (a.attrs.get(name) !== v) el.setAttribute(name, v);
  a.attrs = attrs;

  const style = new Map<string, string>();
  for (const [key, value] of Object.entries((props.style ?? {}) as Record<string, unknown>)) {
    const v = styleValue(key, value);
    if (v !== null) style.set(key, v);
  }
  for (const key of a.style.keys()) if (!style.has(key) && key !== 'display') setStyle(el, key, null);
  for (const [key, v] of style) if (key !== 'display' && a.style.get(key) !== v) setStyle(el, key, v);
  a.style = style;
  s.hiddenUnclaimed = false;
  syncDisplay(el, s);

  for (const [prop, spec] of Object.entries(SELF_EVENTS)) {
    const handler = props[prop];
    if (typeof handler !== 'function') { s.handlers.delete(prop); continue; }
    s.handlers.set(prop, handler as Listener);
    if (s.natives.has(prop)) continue;
    const native: Listener = (event) => {
      if (!spec.always && !fromKeptOnly(event.target, el)) return;
      s.handlers.get(prop)?.(event);
    };
    s.natives.set(prop, native);
    el.addEventListener(spec.type, native, spec.capture);
  }

  setKeptRef(el, s, props.ref);
  if (s.resetDue) {
    // A new owner's box starts at the top as a fresh one did, now that its rows are in.
    s.resetDue = false;
    el.scrollTop = 0;
    el.scrollLeft = 0;
  }
}

function setKeptRef(el: HTMLElement, s: KeptState, ref: unknown): void {
  if (s.ref === ref) return;
  detachRef(s);
  s.ref = ref ?? null;
  if (typeof ref === 'function') {
    const out = (ref as (node: HTMLElement | null) => unknown)(el);
    s.refCleanup = typeof out === 'function' ? (out as () => void) : null;
  } else if (ref && typeof ref === 'object' && 'current' in ref) {
    (ref as { current: unknown }).current = el;
  }
}

function detachRef(s: KeptState): void {
  const ref = s.ref;
  s.ref = null;
  if (typeof ref === 'function') {
    const cleanup = s.refCleanup;
    s.refCleanup = null;
    if (cleanup) cleanup();
    else (ref as (node: HTMLElement | null) => unknown)(null);
  } else if (ref && typeof ref === 'object' && 'current' in ref) {
    (ref as { current: unknown }).current = null;
  }
}

/** An owner (one session's render) takes the element. */
export function claimKept(el: HTMLElement): void {
  stateOf(el).claims += 1;
}

/**
 * The owner lets go: its native handlers and its ref leave with it (its own cleanups ran first and
 * saw the box as it was), its class and attributes stay until the next owner writes its own, in the
 * same commit on a switch, so the box never loses its class in between. The scroll box goes back to
 * the top when the next owner's rows are in. An element nobody takes again by the end of the task
 * is hidden, so a panel showing something else shows no empty frame beside it.
 */
export function releaseKept(el: HTMLElement): void {
  const s = stateOf(el);
  s.claims = Math.max(0, s.claims - 1);
  detachRef(s);
  for (const [prop, native] of s.natives) {
    const spec = SELF_EVENTS[prop];
    if (spec) el.removeEventListener(spec.type, native, spec.capture);
  }
  s.natives.clear();
  s.handlers.clear();
  s.owned = false;
  s.lastProps = null;
  if (s.scrolls) s.resetDue = true;
  queueMicrotask(() => {
    if (s.claims > 0 || s.hiddenUnclaimed) return;
    s.hiddenUnclaimed = true;
    syncDisplay(el, s);
  });
}

/** React hid or showed the anchor (Suspense, Activity): the kept element follows it. */
export function followAnchorHidden(el: HTMLElement, anchor: HTMLElement): void {
  const s = stateOf(el);
  // A template is hidden by the browser itself and carries no style of its own: a `display: none`
  // on it is React hiding it (with !important), and React clears it to show it again.
  const hidden = /display\s*:\s*none/i.test(anchor.getAttribute('style') ?? '');
  if (hidden === s.hiddenWithAnchor) return;
  s.hiddenWithAnchor = hidden;
  syncDisplay(el, s);
}

/** Whether the element is its chain's first, the one its anchor in the host's DOM places. */
export function isKeptRoot(el: HTMLElement): boolean {
  return stateOf(el).root;
}

/** How many owners hold the element now (tests). */
export function keptClaims(el: HTMLElement): number {
  return stateOf(el).claims;
}

/**
 * Put `kept` right after `anchor` in the anchor's parent, moving only the other nodes:
 * - the first time (the element is not in that parent yet) it goes in after the anchor;
 * - after a switch React appended the new owner's nodes after the kept element, so the ones up to
 *   and including the anchor move in front of it (another kept element among them stays put).
 * React only ever inserts before its own nodes, so nothing comes to sit between the anchor and
 * the element; if something did (the JSX changed shape), it is said once and left.
 */
export function placeKept(anchor: Node, kept: HTMLElement): void {
  const parent = anchor.parentNode;
  if (!parent || anchor.nextSibling === kept) return;
  if (kept.parentNode !== parent) {
    // A kept element keeps one parent; another one (a phone slot taking the panel, a JSX change of
    // shape) moves it, which builds its box again like a fresh one: allowed, said once.
    if (kept.parentNode) warnOnce(`parent:${stateOf(kept).name}`, 'a kept element moved to another parent', { element: stateOf(kept).name });
    parent.insertBefore(kept, anchor.nextSibling);
    return;
  }
  let after: ChildNode | null = kept.nextSibling;
  while (after && after !== anchor) after = after.nextSibling;
  if (after !== anchor) {
    warnOnce(`between:${stateOf(kept).name}`, 'nodes sit between a kept element and its anchor', { element: stateOf(kept).name });
    return;
  }
  let node = kept.nextSibling;
  while (node) {
    const next: ChildNode | null = node.nextSibling;
    if (!(node instanceof Element && node.hasAttribute(KEPT_ATTR))) parent.insertBefore(node, kept);
    if (node === anchor) break;
    node = next;
  }
}

/**
 * Put the kept element inside `parent` (if it has one) after its anchor. Called from the parent's
 * own commit step, which React runs after the parent's new content is in place and before any
 * layout effect, so a switch never shows (or measures) the new rows on the wrong side of the box.
 */
export function placeKeptChildren(parent: HTMLElement): void {
  const child = stateOf(parent).child;
  if (!child) return;
  const name = stateOf(child).name;
  for (const c of Array.from(parent.children)) {
    if (c.tagName === 'TEMPLATE' && c.getAttribute(KEPT_ANCHOR_ATTR) === name) { placeKept(c, child); return; }
  }
}
