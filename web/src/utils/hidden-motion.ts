/**
 * No animation without end runs where nobody can see it.
 *
 * Home stays mounted while another page shows (App.tsx, utils/home-away.ts), and its task panel
 * stays mounted while collapsed (width 0, opacity 0). An animation of infinite iterations in either
 * still asks the engine for every frame: on a copy of the user's data in WebKit, seven Working
 * glyphs breathing in the collapsed task panel held the page to 3 to 21 frames in 4 s, against about
 * 240 with them stopped, while the main thread sat free (2026-12-13).
 *
 * So a box that hides holds the motion inside it: each element in it that carries a running endless
 * animation is marked (HELD_ATTR), and one on which an endless animation starts while the box is
 * hidden (a task that begins to work) is marked as it starts. styles/held-motion.css pauses every
 * animation of a marked element, and of its ::before and ::after. When the box shows again the mark
 * comes off and the animation plays on from where it stopped, unless another hidden box still holds
 * the element (the task panel inside Home behind /org).
 *
 * Held by the style, never by an animation's own pause and play. An animation that script paused or
 * played is no longer the style's to end (2026-12-18, read in Chromium on four working chats): a
 * chat that stopped after Home had been away kept its glyph's animation, running, on a button whose
 * class asked for none, and when it worked again the button carried two. An animation the style
 * paused ends with its rule, and one that starts on a marked element starts paused.
 * A mark is an attribute on the few elements that animate, each a restyle of that element alone; no
 * rule sits under Home's away class, which would restyle what it names inside Home on every page
 * switch (home-away-kept-scrollers.test.ts allows none).
 * It is also a change the page's observers see, at every hide and every show, and it moves no box
 * and changes no word: an observer that watches every attribute leaves it out (isMotionMark,
 * exceptMotionMarks; the list's scroll keeper would otherwise read the layout again in its next
 * commit, tests/web/scroll-anchor-quiet-commit.test.ts).
 * What the mark also does: a marked element's animations that have an end stand still with its
 * endless one, and play on when the mark comes off.
 * Only CSS animations send the start event a hold catches, and only they follow the style; the app
 * starts no endless one from script.
 *
 * Out of view, the same (watchMotionInView). A chat's rows are drawn whole whether he sees them or not
 * (globals.css .session-msg says why they have no content-visibility), so a Working dot scrolled out of
 * its chat breathed on. Chromium gives an animation nobody can see no compositor layer: it ran on the
 * main thread, and with some of them on the page every frame built the page's list of layers again, so
 * a page with many, most of them out of view, kept the main thread at work at rest. An
 * IntersectionObserver says of each element that carries an endless animation whether it is in view,
 * and it is marked while it is not; its mark says so (OUT_OF_VIEW).
 * The observer works out the place of all it watches at every frame, and these animations draw frames
 * without end, so it watches only what is held: that it comes in may not be missed. One in view is
 * told of once and let be, and asked about again when a place may have changed (askRunningSoon). One
 * that left with none of those signs runs on until the next, which costs work and stops nothing.
 * What he can see does not stand still: the observer's view reaches past the edge (VIEW_MARGIN_PX), so
 * the mark is off before the element comes in. The observer may tell late, so what could bring one in
 * takes the marks off itself, before the frame is drawn: a scroll that went far enough since the last
 * look, in one step or in many (onScroll), and a change of size in a scroller that holds one, or of its
 * rows (onSizes: the window, a block that closes above). A scroll that script makes inside a frame's
 * own callbacks has its event only in the next frame, so where the scrollers stand is read at the end
 * of the frame too (scrolledInFrame), when one is to be expected: after content moved, as a keeper of
 * his place scrolls then, and in the few frames after that or after a press or key of his that types
 * nothing (lookAhead). Left: a jump script makes in a frame's callback out of the blue, after which a
 * dot stands still for that frame.
 *
 * Let go, an endless animation is where it would be had it never stood still: what shows together moves
 * together, whoever was out of view a while. Its start time, which a pause takes from it, is put back
 * (playOn), and then it moves in that same frame, where the engine alone takes a frame or two to start
 * its clock. That is the one write to an animation here: the value is its own, and only while it runs.
 * Unlike a pause or a play by script it leaves the animation the style's: read in Chromium and WebKit,
 * one written to still stands still at the mark and still ends with its rule.
 * Guards: tests/e2e/browser/hidden-animations.spec.ts, tests/web/hidden-motion.test.ts.
 */
import '@/styles/held-motion.css';
import { clippingAncestors, type ClipFactsCache } from './clip-ancestors';

/** The mark on an element whose animations are held (styles/held-motion.css pauses them). */
export const HELD_ATTR = 'data-motion-held';
/** The mark's value on an element held because it is out of view; empty on one held in a hidden box. */
export const OUT_OF_VIEW = 'view';

/** Whether a mutation record is the mark going on an element or coming off it: nothing an observer measures or reads changed. */
export function isMotionMark(r: MutationRecord): boolean {
  return r.type === 'attributes' && r.attributeName === HELD_ATTR;
}

/** `fn` as an observer's callback that is not called for marks alone (an observer of every attribute). */
export function exceptMotionMarks(fn: (records: MutationRecord[]) => void): MutationCallback {
  return (records) => { if (!records.every(isMotionMark)) fn(records); };
}

/** Each hidden box, with how many holds it has (a box shows only when its last hold lets go). */
const hiddenBoxes = new Map<Element, number>();
/** The elements that carry the mark, each with the mark's value. */
const held = new Map<Element, string>();
/** Of the elements the view's observer watches, the ones it holds. */
const outOfView = new Set<Element>();

function endless(a: Animation): boolean {
  return a.effect?.getComputedTiming().iterations === Infinity;
}

function targetOf(a: Animation): Element | null {
  return (a.effect as KeyframeEffect | null)?.target ?? null;
}

function insideHidden(el: Element): boolean {
  for (const box of hiddenBoxes.keys()) if (box.contains(el)) return true;
  return false;
}

/** The endless animations of each held element, each with the start time it had when it was held. */
const starts = new Map<Element, Map<Animation, CSSNumberish>>();

/** Takes down the start time of each endless animation of `anims` that runs on an element of `els`. A held one has none. */
function noteStarts(els: ReadonlySet<Element>, anims: Animation[]): void {
  for (const a of anims) {
    const el = targetOf(a);
    if (!el || !els.has(el) || a.playState !== 'running' || a.startTime === null || !endless(a)) continue;
    const own = starts.get(el) ?? new Map<Animation, CSSNumberish>();
    starts.set(el, own.set(a, a.startTime));
  }
}

/** Has each let go animation go on as if it had never stood still. Which run is read before any is written: a read after a write is a pass of style each. */
function playOn(els: Element[]): void {
  const going = els.flatMap((el) => [...starts.get(el) ?? []]).filter(([a]) => a.playState === 'running');
  for (const el of els) starts.delete(el);
  for (const [a, start] of going) a.startTime = start;
}

/**
 * Puts the mark on each of `els` or takes it off, by whether a hidden box or the view holds it now.
 * All is read before any mark is written, and the clocks are set after all of them: one pass of style.
 */
function settle(els: Iterable<Element>, anims?: Animation[]): void {
  const marks: Array<[Element, string]> = [];
  const free: Element[] = [];
  for (const el of els) {
    const why = insideHidden(el) ? '' : outOfView.has(el) ? OUT_OF_VIEW : null;
    if (why === null) { if (held.has(el)) free.push(el); } else if (held.get(el) !== why) marks.push([el, why]);
  }
  const fresh = new Set(marks.map(([el]) => el).filter((el) => !held.has(el)));
  if (fresh.size > 0) noteStarts(fresh, anims ?? [...fresh].flatMap((el) => endlessOf.get(el) ?? endlessOn(el)));
  for (const [el, why] of marks) {
    held.set(el, why);
    el.setAttribute(HELD_ATTR, why);
  }
  for (const el of free) {
    held.delete(el);
    el.removeAttribute(HELD_ATTR);
  }
  playOn(free);
}

/** The endless animations `el`, or its ::before or ::after, carries now. The engine goes through all of the page's to say. */
function endlessOn(el: Element): Animation[] {
  return el.getAnimations({ subtree: true }).filter((a) => targetOf(a) === el && endless(a));
}

function drop(el: Element): void {
  unwatch(el);
  starts.delete(el);
  if (held.delete(el)) el.removeAttribute(HELD_ATTR);
}

/** Lets go of the ones that left the page, so a long hide keeps no removed rows alive. */
function prune(): void {
  for (const el of held.keys()) if (!el.isConnected) drop(el);
  for (const el of watched) if (!el.isConnected) drop(el);
}

/** Marks each element in `el`, itself too, that carries a running endless animation, or one the view held already. */
function holdIn(el: Element): void {
  const anims = el.getAnimations({ subtree: true });
  const on = new Set<Element>();
  for (const a of anims) {
    const t = targetOf(a);
    if (t && (a.playState === 'running' || held.has(t)) && endless(a)) on.add(t);
  }
  settle(on, anims);
}

/** An animation that starts inside a hidden box is held at once. */
function onAnimationStart(e: Event): void {
  const el = e.target as Element | null;
  if (el && typeof el.getAnimations === 'function' && insideHidden(el)) holdIn(el);
}

/**
 * An animation ended with its rule. An element left with no endless one loses its mark, so an
 * animation with an end that starts on it later runs.
 */
function onAnimationGone(e: Event): void {
  prune();
  const el = e.target as Element | null;
  if (el && (held.has(el) || watched.has(el)) && endlessOn(el).length === 0) drop(el);
}

function listen(on: boolean): void {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc) return;
  const fn = on ? doc.addEventListener.bind(doc) : doc.removeEventListener.bind(doc);
  fn('animationstart', onAnimationStart, true);
  if (on || !view) fn('animationcancel', onAnimationGone, true);
}

/** Every marked element that no hidden box holds any more loses its mark: its animations play on. */
function release(): void {
  prune();
  settle([...held.keys()]);
  // Where the running ones stand was not taken down while their box was hidden.
  askRunning();
}

/** Holds the endless motion inside `box` until the returned function is called (it shows again). */
export function holdMotion(box: Element): () => void {
  if (typeof box.getAnimations !== 'function') return () => {};
  if (hiddenBoxes.size === 0) listen(true);
  hiddenBoxes.set(box, (hiddenBoxes.get(box) ?? 0) + 1);
  holdIn(box);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (hiddenBoxes.get(box) ?? 1) - 1;
    if (n > 0) { hiddenBoxes.set(box, n); return; }
    hiddenBoxes.delete(box);
    if (hiddenBoxes.size === 0) listen(false);
    release();
  };
}

/**
 * How far past the edge of what he sees an element still counts as in view, px. The observer tells
 * after the frame it looked at, and on a busy page long after: under a key held down, seconds. So it is
 * not relied on for what he sees. What is held stood at least this far out when its scroller was last
 * looked at, and the scroller is looked at again, in the frame itself, before it moved by half of this.
 */
const VIEW_MARGIN_PX = 600;
const LOOK_AGAIN_PX = VIEW_MARGIN_PX / 2;

let view: IntersectionObserver | null = null;
/** The elements known to carry an endless animation. The view's observer has the held ones of them (outOfView), and any it has still to answer for. */
const watched = new Set<Element>();
/** What each of them carries, as read when one last started there: asked for again at each hold, it would cost a scroll through many of them. */
const endlessOf = new Map<Element, Animation[]>();
/** How long after a sign that places changed the running ones are asked about, ms: a long scroll asks a few times a second, never at each frame. */
const ASK_AGAIN_MS = 200;
let askTimer: ReturnType<typeof setTimeout> | null = null;
/** Elements on which an animation started, read together in the frame's callbacks. */
const started = new Set<Element>();
let startedFrame = 0;
/**
 * Of each scroller with something held in it, since it was last looked at: where it stood then, how far
 * from there it was last seen, by how much it and its rows changed size, and which of them did.
 */
const looked = new Map<Element, { top: number; left: number; off: number; grown: number; changed: Set<Element> }>();

/** Has the observer say where each running one is now. One that left the page is dropped: it is not watched, so nothing else tells. */
function askRunning(): void {
  prune();
  for (const el of watched) if (!outOfView.has(el)) view?.observe(el);
}

/** The same, soon: once for all the signs that come meanwhile. */
function askRunningSoon(): void {
  if (watched.size > 0) askTimer ??= setTimeout(() => { askTimer = null; askRunning(); }, ASK_AGAIN_MS);
}

/** Has the observer say again where `el` is, though it watches it already: it tells changes only. */
function ask(el: Element): void {
  view?.unobserve(el);
  view?.observe(el);
}

function unwatch(el: Element): void {
  if (!watched.delete(el)) return;
  endlessOf.delete(el);
  comeIn(el);
  view?.unobserve(el);
}

/** The boxes around each element out of view that cut it off, and so may scroll, inmost first, and what is out of view in each. */
const around = new Map<Element, Element[]>();
const outIn = new Map<Element, Set<Element>>();
/** Tells of a change of size of those scrollers and of their rows, after the layout and before the frame is drawn. */
let sizes: ResizeObserver | null = null;
/** Tells of rows added to them or taken. */
let rows: MutationObserver | null = null;
/** How tall and wide each was when last told of. */
const sizeOf = new WeakMap<Element, { w: number; h: number }>();
/** Tells at the end of a frame's callbacks, asked by observing an element anew: then it is told of whatever its size did. */
let frameEnd: ResizeObserver | null = null;
/** Of the rows taken since the last change of size, how much they took up, for each scroller. */
const taken = new Map<Element, number>();

/** By the room it takes up. A scroller's keeper may pad it in the same delivery (useScrollAnchor), which changes what is inside its edge alone. */
function watchSize(el: Element): void {
  sizes?.observe(el, { box: 'border-box' });
}

function boxesAround(el: Element, cache: ClipFactsCache): Element[] {
  const out = clippingAncestors(el, { cache }).map((c) => c.el);
  if (document.scrollingElement) out.push(document.scrollingElement);
  return out;
}

/** `el` is out of view from here on: what could bring it in with no scroll is watched. */
function goOut(el: Element, boxes: Element[]): void {
  outOfView.add(el);
  around.set(el, boxes);
  for (const box of boxes) {
    const its = outIn.get(box);
    if (its) { its.add(el); continue; }
    outIn.set(box, new Set([el]));
    lookedAt(box);
    for (const part of [box, ...box.children]) watchSize(part);
    rows?.observe(box, { childList: true });
  }
}

function comeIn(el: Element): void {
  outOfView.delete(el);
  for (const box of around.get(el) ?? []) {
    const its = outIn.get(box);
    its?.delete(el);
    if (its?.size !== 0) continue;
    outIn.delete(box);
    looked.delete(box);
    taken.delete(box);
    for (const part of [box, ...box.children]) if (!outIn.has(part)) { sizes?.unobserve(part); sizeOf.delete(part); }
    // One observer for all of them has no way to leave one: it starts again on the rest.
    const told = rows?.takeRecords() ?? [];
    rows?.disconnect();
    for (const rest of outIn.keys()) rows?.observe(rest, { childList: true });
    onRows(told);
  }
  around.delete(el);
}

/** `box` is looked at now: how far it goes is told from here on. */
function lookedAt(box: Element): void {
  looked.set(box, { top: box.scrollTop, left: box.scrollLeft, off: 0, grown: 0, changed: new Set() });
}

/** Lets go of what is out of view in `box` and near its edges now, and has the observer say again where each is. */
function letGoNear(box: Element): void {
  lookedAt(box);
  const edge = box.getBoundingClientRect();
  // Every place is read before any mark comes off.
  const near = [...outIn.get(box) ?? []].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.bottom >= edge.top - VIEW_MARGIN_PX && r.top <= edge.bottom + VIEW_MARGIN_PX && r.right >= edge.left - VIEW_MARGIN_PX && r.left <= edge.right + VIEW_MARGIN_PX;
  });
  for (const el of near) comeIn(el);
  settle(near);
  for (const el of near) ask(el);
}

/**
 * Content that moved with no scroll: once a scroller and its rows changed by as much as the margin
 * leaves room for, at once or step by step, it is looked at in the frame itself.
 */
function onSizes(entries: ResizeObserverEntry[]): void {
  /** By how much each scroller and its rows changed in this frame. */
  const now = new Map<Element, number>();
  const changed = (box: Element, part: Element, by: number): void => {
    const since = looked.get(box);
    if (!since) return;
    since.grown += by;
    since.changed.add(part);
    now.set(box, (now.get(box) ?? 0) + by);
  };
  for (const [box, by] of taken) changed(box, box, by);
  taken.clear();
  for (const { target: el, borderBoxSize: [{ inlineSize: w, blockSize: h }] } of entries) {
    const was = sizeOf.get(el);
    sizeOf.set(el, { w, h });
    if (!was) continue;
    const by = Math.abs(w - was.w) + Math.abs(h - was.h);
    if (by > 0) for (const box of [el, el.parentElement]) if (box) changed(box, el, by);
  }
  for (const [box, by] of now) {
    const atOnce = by >= LOOK_AGAIN_PX;
    // Whoever keeps his place scrolls in this same delivery, after this: looked at once more behind them.
    const inner = atOnce ? deepIn(box) : null;
    if (inner) frameEnd?.observe(inner);
    if (mayHaveCome(box) >= LOOK_AGAIN_PX) letGoNear(box);
    if (!atOnce) continue;
    // What it pushed out of view runs on till asked about.
    askRunningSoon();
    // Something came in, and a jump to it can follow.
    lookAhead();
  }
}

/**
 * How far what is held in `box` may have come since it was last looked at: as far as that scrolled, and
 * as much as what can move it changed size. A row below all of it, as the last one where an answer
 * streams in, moves none of it. That is asked once the sizes add up, never at each frame of a stream,
 * and what moved nothing is forgotten, so a stream has no place read however long it runs.
 */
function mayHaveCome(box: Element): number {
  const since = looked.get(box);
  if (!since) return 0;
  if (since.grown > 0 && since.off + since.grown >= LOOK_AGAIN_PX && !movesHeld(box, [...since.changed])) {
    since.grown = 0;
    since.changed.clear();
  }
  return since.off + since.grown;
}

/** Whether what changed in `box` moves anything held there: a row moves what is in it and after it. */
function movesHeld(box: Element, changed: Element[]): boolean {
  return changed.includes(box) || [...outIn.get(box) ?? []].some((el) => changed.some((row) => row.contains(el) || (row.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0));
}

/** A box around something held in `box`, deeper than its rows: observed in the delivery that told of a row, it is told of in the same frame's next. */
function deepIn(box: Element): Element | null {
  for (const el of outIn.get(box) ?? []) {
    for (let p: Element | null = el; p && p !== box && p.parentElement !== box; p = p.parentElement) if (p.clientWidth > 0) return p;
  }
  return null;
}

/**
 * Reads where `box` stands, and says whether what is held in it may have come as far since it was last
 * looked at as the margin leaves room for: in one jump, or in the many small steps of a key held down,
 * a dragged scrollbar or a touchpad's glide.
 */
function wentFar(box: Element): boolean {
  const at = looked.get(box);
  if (!at) return false;
  at.off = Math.max(Math.abs(box.scrollTop - at.top), Math.abs(box.scrollLeft - at.left));
  return mayHaveCome(box) >= LOOK_AGAIN_PX;
}

/** The end of a frame's callbacks: a scroller that jumped in them has its event in the next frame, so it is looked at here. */
function scrolledInFrame(entries: ResizeObserverEntry[]): void {
  for (const { target } of entries) frameEnd?.unobserve(target);
  let jumped = false;
  for (const box of [...outIn.keys()]) {
    const before = looked.get(box)?.off ?? 0;
    if (!wentFar(box)) continue;
    jumped ||= looked.get(box)!.off - before >= LOOK_AGAIN_PX;
    letGoNear(box);
  }
  // One jump can be corrected by another.
  if (jumped) lookAhead();
}

/**
 * How many frames are looked at at their end once a jump is to be expected. What script scrolls to has
 * to be drawn first, so the jump comes in the second frame's callbacks (SessionChatHistory's jump to a
 * message), and a render on the way puts it off by a frame or so: twice that much room, and no more, as
 * each look lays the page out once again. A jump that waits for longer waits for something to come in,
 * which moves content and is a new sign (onSizes).
 */
const LOOK_FRAMES = 6;
const INPUTS = ['pointerdown', 'click', 'keydown'] as const;
let looksLeft = 0;
let lookFrame = 0;

/** Whether what he types goes into `target`: a field or an editor. */
function takesTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return /^(textarea|input)$/i.test(el?.tagName ?? '') || el?.isContentEditable === true;
}

/**
 * A key that types asks for no jump, and he types more than he does anything else: it costs no frame
 * a look. What typing moves is told of without one: a field that grows and a message that comes in
 * change sizes (onSizes), and the scroll to that message is made before the frame (onScroll).
 */
function onInput(e: Event): void {
  if (e.type === 'keydown' && takesTyping(e.target)) return;
  lookAhead();
}

/** The next few frames are looked at at their end, from now. */
function lookAhead(): void {
  looksLeft = LOOK_FRAMES;
  if (outOfView.size > 0) lookFrame ||= requestAnimationFrame(lookAtEnd);
}

/** Observed in a frame's callback, the page's body is told of after all of them, whatever its size did: no style and no box changes for it. */
function lookAtEnd(): void {
  lookFrame = 0;
  if (outOfView.size === 0) return;
  frameEnd?.observe(document.body);
  if (--looksLeft > 0) lookFrame = requestAnimationFrame(lookAtEnd);
}

function onRows(records: MutationRecord[]): void {
  for (const { target, addedNodes, removedNodes } of records) {
    const box = target as Element;
    if (!outIn.has(box)) continue;
    // A new row counts for all it takes up.
    for (const n of addedNodes) if (n.nodeType === 1 && n.parentElement === box) { sizeOf.set(n as Element, { w: 0, h: 0 }); watchSize(n as Element); }
    for (const node of removedNodes) {
      const n = node as Element;
      if (n.nodeType !== 1 || n.parentElement === box) continue;
      taken.set(box, (taken.get(box) ?? 0) + (sizeOf.get(n)?.h ?? 0));
      sizes?.unobserve(n);
      sizeOf.delete(n);
    }
    // A row taken changes no other's size: observed anew, the box is told of in this frame all the same.
    if (taken.has(box)) { sizes?.unobserve(box); watchSize(box); }
  }
}

/** Whether an animation of `el` runs and the engine has yet to give it its start time, in its first frame or two: held now, it could not be put back in phase. */
function startsLater(el: Element): boolean {
  return (endlessOf.get(el) ?? []).some((a) => a.startTime === null && a.playState === 'running');
}

/** Where each one whose answer was too old stood as it came, and when that was. */
const askedAt = new WeakMap<Element, { place: DOMRectReadOnly; time: number }>();

/**
 * Whether the answer that `el` is out of view is too old to hold it by: told late, what was far out may
 * be in sight by now. It has to be out by what its scrollers may still go before they are looked at
 * again, back past where they were looked at too.
 * An answer given since the last one that was too old is measured from where `el` stood here then: WebKit
 * gives for a line inside an SVG the place of the SVG's corner, and measured from that a line at rest
 * could look moved for good.
 */
function answerIsOld(el: Element, { boundingClientRect, time }: IntersectionObserverEntry, boxes: Element[]): boolean {
  const now = el.getBoundingClientRect(), asked = askedAt.get(el);
  const from = asked && time >= asked.time ? asked.place : boundingClientRect;
  const moved = Math.max(Math.abs(now.top - from.top), Math.abs(now.left - from.left));
  const old = moved + Math.max(0, ...boxes.map((box) => looked.get(box)?.off ?? 0)) >= LOOK_AGAIN_PX;
  if (old) askedAt.set(el, { place: now, time: performance.now() }); else askedAt.delete(el);
  return old;
}

function onView(entries: IntersectionObserverEntry[]): void {
  const told = new Set<Element>();
  const cache: ClipFactsCache = new Map();
  for (const entry of entries) {
    const { target: el, isIntersecting } = entry;
    if (!watched.has(el)) continue;
    if (!el.isConnected) { drop(el); continue; }
    // In a hidden box, out of view says nothing of the element's own place: asked again when the box shows (release).
    if (isIntersecting || insideHidden(el)) {
      comeIn(el);
      view?.unobserve(el);
    } else if (!outOfView.has(el)) {
      const boxes = boxesAround(el, cache);
      if (startsLater(el) || answerIsOld(el, entry, boxes)) {
        view?.unobserve(el);
        askRunningSoon();
      } else goOut(el, boxes);
    }
    // Watched for as long as it is held, also when an older answer had let it go.
    if (outOfView.has(el)) view?.observe(el);
    told.add(el);
  }
  settle(told);
}

/**
 * A scroll that went as far as the margin leaves room for, at once (the End key, a jump to a message)
 * or step by step: the observer may tell late, so what comes near is let go here. A scroll made before
 * a frame starts has its event in that frame, before the drawing; for one made inside the frame's own
 * callbacks see scrolledInFrame.
 */
function onScroll(e: Event): void {
  const box = e.target === document ? document.scrollingElement : e.target as Element | null;
  if (!box) return;
  askRunningSoon();
  if (wentFar(box)) letGoNear(box);
}

/** Reading the animations reads the style, which this frame computes anyway: once, for all that started in it. */
function takeStarted(): void {
  startedFrame = 0;
  prune();
  for (const el of started) {
    if (!el.isConnected) continue;
    const own = endlessOn(el);
    if (own.length > 0) endlessOf.set(el, own);
    if (own.length === 0 || watched.has(el)) continue;
    watched.add(el);
    view?.observe(el);
    // A new one can have moved others.
    askRunningSoon();
  }
  started.clear();
}

function onStartedAnywhere(e: Event): void {
  const el = e.target as Element | null;
  if (!el || typeof el.getAnimations !== 'function') return;
  started.add(el);
  startedFrame ||= requestAnimationFrame(takeStarted);
}

/**
 * Holds every endless animation of the page while it is out of view, from now on. Returns the way to
 * stop. An engine whose observer cannot reach past a scroller's edge (no scrollMargin) would tell only
 * once the element shows, so there nothing is held and all runs as it did.
 */
export function watchMotionInView(): () => void {
  if (view || typeof IntersectionObserver === 'undefined' || !('scrollMargin' in IntersectionObserver.prototype)) return () => {};
  const margin = `${VIEW_MARGIN_PX}px`;
  view = new IntersectionObserver(onView, { rootMargin: margin, scrollMargin: margin } as IntersectionObserverInit);
  if (typeof ResizeObserver !== 'undefined') { sizes = new ResizeObserver(onSizes); frameEnd = new ResizeObserver(scrolledInFrame); }
  if (typeof MutationObserver !== 'undefined') rows = new MutationObserver(onRows);
  document.addEventListener('animationstart', onStartedAnywhere, true);
  document.addEventListener('animationcancel', onAnimationGone, true);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('resize', askRunningSoon);
  for (const input of INPUTS) document.addEventListener(input, onInput, { capture: true, passive: true });
  return () => {
    document.removeEventListener('animationstart', onStartedAnywhere, true);
    if (hiddenBoxes.size === 0) document.removeEventListener('animationcancel', onAnimationGone, true);
    document.removeEventListener('scroll', onScroll, { capture: true });
    window.removeEventListener('resize', askRunningSoon);
    for (const input of INPUTS) document.removeEventListener(input, onInput, { capture: true });
    if (lookFrame) cancelAnimationFrame(lookFrame);
    lookFrame = looksLeft = 0;
    if (askTimer !== null) clearTimeout(askTimer);
    askTimer = null;
    if (startedFrame) cancelAnimationFrame(startedFrame);
    startedFrame = 0;
    started.clear();
    const all = [...watched];
    for (const el of all) unwatch(el);
    settle(all);
    for (const o of [sizes, frameEnd, rows]) o?.disconnect();
    sizes = frameEnd = rows = null;
    view?.disconnect();
    view = null;
  };
}

/** Whether `el` is held because it is out of view. */
export function heldOutOfView(el: Element): boolean {
  return el.getAttribute(HELD_ATTR) === OUT_OF_VIEW;
}

/** How many elements are held now (for tests and logs). */
export function heldMotionCount(): number {
  prune();
  return held.size;
}

/** Test seam: nothing hidden, nothing held. */
export function resetHiddenMotionForTests(): void {
  if (hiddenBoxes.size > 0) listen(false);
  hiddenBoxes.clear();
  for (const el of [...held.keys()]) drop(el);
}
