/**
 * Scroll anchoring by hand: when something above the rows a person is reading changes height, the
 * box scrolls by the same amount, so the row at the top of the view stays where it was.
 *
 * Chromium does this natively (CSS scroll anchoring) and WebKit, which the Mac app runs, does not. A
 * box that relied on the native one held its rows in Chromium and threw them by the height of
 * whatever landed above in WebKit alone (2026-11-01: the mail sidebar's smart group arriving after
 * the second account's folders moved a scrolled pane by 132px). The box using this hook sets
 * `overflow-anchor: none`, so both engines run this one mechanism and never two corrections at once.
 *
 * Held: the row at the top of the view, picked the way the native anchoring picks it (see
 * `pickAnchor`). Corrected on every commit of the owner (before paint), whenever a direct child
 * of the box changes size (a child's own render, a font, an image), and on every scroll before it is
 * picked again (a scroll event comes a frame late: see `onScroll`).
 * Nothing is held at the very top: a person there is looking at the start of the list, and what
 * lands at the start is what they should see. A box whose owner knows the row being read (`reading`:
 * the row under the pointer, the one holding the focus) holds THAT row instead, at the very top too
 * (2026-11-25, the Threads list: a new card above the one he read at the top pushed it down). A correction is a plain `scrollTop` write, so one
 * that lands during a trackpad fling ends the fling, where the native one would adjust it; it only
 * happens when something above really moved.
 */
import { useContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { ANCHOR_SLOP_PX, anchoredScrollTop, endClamp, enginePull, heldPlace, holdsRows, putBackByHim, putBackPull, releaseScrollTop, roomBelow, slackStep, standInStep, SCROLL_HELD_ATTR, SCROLL_INPUT_EVENTS, SCROLL_JUMP_EVENT, SCROLL_PUTBACK_EVENT, SCROLL_RELAID_EVENT, SCROLL_RELEASED_EVENT, SCROLL_REPICK_EVENT, SCROLL_STAY_ATTR, stepJump, stepScrollInput, type AnchorMark, type JumpHold, type ReadSession, type ScrollInput } from './scroll-anchor';
import { isTypingField } from '@/utils/focus-unless-typing';
import { coveredTop } from '@/utils/open-at-newest';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { atRest, endGlides, glideOn, rowsTop } from './room-glide';
import { jumpHoldOf, jumpInput } from './scroll-jump';

export interface Anchor extends AnchorMark {
  el: Element;
  /** The row the person reads (`reading`): held with room at the top when no scroll can hold it. */
  read?: boolean;
  /** The rows right before and after it when it was picked (see `stillInOrder`). */
  prev: Element | null;
  next: Element | null;
  /** Where those two stood then (a row with a box): in a box with `reading`, one holds the place should the row leave (heldPlace). */
  prevTop?: number;
  nextTop?: number;
  /** A neighbour holding the place of a row that left it: kept until the person moves or scrolls. */
  stand?: boolean;
  /** The box sat at the end of its range when it was picked, at `at` (enginePull). */
  atEnd?: boolean;
  at?: number;
}

const hasBox = (el: Element) => el.getClientRects().length > 0;
/** A row still drawn: in the document, with a box. */
const drawn = (el: Element | null): el is Element => !!el && el.isConnected && hasBox(el);

/**
 * The index of the first row in `list` (document order) whose box reaches below the top edge, or -1.
 * The search starts at `from`, the row held before: a scroll or a commit moves the view by a few
 * rows, so a long list reads the boxes of a handful of rows instead of every row above the view.
 * Shared with the Threads view search's place (components/org/threads-search-place.ts).
 */
export function firstReaching(list: Element[], edge: number, from: number): number {
  const reaches = (el: Element) => hasBox(el) && el.getBoundingClientRect().bottom - edge > 0;
  let i = Math.max(0, Math.min(from, list.length - 1));
  while (i < list.length && !reaches(list[i])) i++;
  if (i >= list.length) return -1;
  for (let j = i - 1; j >= 0; j--) {
    if (!hasBox(list[j])) continue;
    if (!reaches(list[j])) break;
    i = j;
  }
  return i;
}

/**
 * `i`, or when its row is cut by the top edge (or sits under a header drawn over it, coveredTop), the
 * next row outside it whose top is in view.
 */
export function firstWhole(box: HTMLElement, list: Element[], i: number, edge: number, height: number): number {
  const row = list[i]!;
  const cover = coveredTop(box);
  edge += cover;
  height -= cover;
  if (row.getBoundingClientRect().top - edge >= -0.5) return i;
  for (let j = i + 1; j < list.length; j++) {
    const next = list[j]!;
    if (row.contains(next) || !hasBox(next)) continue;
    const top = next.getBoundingClientRect().top - edge;
    return top >= 0 && top < height ? j : i;
  }
  return i;
}

/**
 * The first row (in document order) that is at least partly in view, then the first row inside it
 * that is too, down to the innermost. A row cut by the top edge therefore holds its OWN line rather
 * than the row below it: what opens inside it (a smart row's accounts, below its line) opens in view
 * and nothing scrolls, where anchoring on the next row down would scroll the opened rows out of view.
 */
function pickAnchor(box: HTMLElement, rows: string, hint: Element | null, reading: Element | null, still = false): Anchor | null {
  const read = reading ? readAnchor(box, rows, reading) : null;
  if (read) return read;
  if (box.scrollTop <= 0 && !still) return null;
  const edge = box.getBoundingClientRect().top;
  const height = box.clientHeight;
  let found: { el: Element; top: number; prev: Element | null; next: Element | null } | null = null;
  let scope: Element = box;
  for (;;) {
    const list = Array.from(scope.querySelectorAll(rows));
    let i = firstReaching(list, edge, scope === box && hint ? Math.max(0, list.indexOf(hint)) : 0);
    if (i < 0) break;
    // `still`: a row cut by the top edge is no row he sees whole; the next one starting in view is held,
    // so a card landed above that is cut at the edge never moves the cards below it as it settles.
    if (still && scope === box) i = firstWhole(box, list, i, edge, height);
    const top = list[i].getBoundingClientRect().top - edge;
    if (top >= height) break;
    found = { el: list[i], top, prev: list[i - 1] ?? null, next: list[i + 1] ?? null };
    scope = list[i];
  }
  if (!found) return null;
  const topOf = (row: Element | null) => (row && hasBox(row) ? row.getBoundingClientRect().top - edge : undefined);
  return { el: found.el, top: found.top, scrollTop: box.scrollTop, prev: found.prev, next: found.next, prevTop: topOf(found.prev), nextTop: topOf(found.next) };
}

/**
 * The row being read, held where it is while any of it is in view (null otherwise: the usual pick).
 * A container (the box, a list of rows) is no row: the usual pick, with the person still at the box.
 */
function readAnchor(box: HTMLElement, rows: string, el: Element): Anchor | null {
  if (!box.contains(el) || !hasBox(el) || holdsRows(box, rows, el)) return null;
  const edge = box.getBoundingClientRect().top;
  const r = el.getBoundingClientRect();
  if (r.bottom <= edge || r.top - edge >= box.clientHeight) return null;
  const list = Array.from(box.querySelectorAll(rows));
  const i = list.indexOf(el);
  const prev = i > 0 ? list[i - 1] : null;
  const next = i >= 0 ? list[i + 1] ?? null : null;
  const topOf = (row: Element | null) => (row && hasBox(row) ? row.getBoundingClientRect().top - edge : undefined);
  return { el, read: true, top: r.top - edge, scrollTop: box.scrollTop, prev, next, prevTop: topOf(prev), nextTop: topOf(next) };
}

/**
 * Whether the held row still sits between the rows it sat between. A row that moved in the list (a
 * drop, a re-sort) is no longer where the person reads: holding it would scroll the whole list after
 * it, so it is let go and a row is picked afresh with no correction, as the browser's own anchoring
 * lets go of a node that moves. Rows added or removed around it keep the order of those that stay.
 */
function stillInOrder(held: Anchor): boolean {
  if (held.prev?.isConnected && !(held.el.compareDocumentPosition(held.prev) & Node.DOCUMENT_POSITION_PRECEDING)) return false;
  if (held.next?.isConnected && !(held.el.compareDocumentPosition(held.next) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
  return true;
}

/**
 * Room kept at one edge of a box for the row being read, as padding on that edge. The box's own
 * padding there is read once, as the room is first made: a stylesheet change while the room is kept
 * (a breakpoint) is not seen until the room goes (restoring the inline value is always right).
 * Shared with a Threads list's own room under a card that left (components/org/leave-motion.ts).
 */
export function edgeRoom(side: 'paddingTop' | 'paddingBottom') {
  let was: { inline: string; px: number } | null = null;
  const r = {
    px: 0,
    set(box: HTMLElement, px: number) {
      if (px === r.px) return;
      if (!was) was = { inline: box.style[side], px: parseFloat(getComputedStyle(box)[side]) || 0 };
      box.style[side] = px > 0 ? `${was.px + px}px` : was.inline;
      if (px === 0) was = null;
      r.px = px;
    },
  };
  return r;
}

/**
 * A held row drawn again in another form in its own place (a Threads card its × folded to one line,
 * that line's Show opening it again: a new element under the same key) is the same row: the anchor
 * follows it there, so only what is below it moves (2026-11-27: folding the first card left 728px of
 * room at the list's top, its next card held in its old place). The key says what stays the same (a
 * Threads card: its thread and its group), and the rows on both sides must be those it stood between:
 * a card drawn again in another group is a row that left, held by its neighbour.
 */
export type RowKey = (row: Element) => string | null;

export function followRedrawn(held: Pick<Anchor, 'el' | 'prev' | 'next'>, box: HTMLElement, rows: string, key: RowKey | undefined): void {
  if (!key || held.el.isConnected) return;
  const k = key(held.el);
  if (!k) return;
  const list = Array.from(box.querySelectorAll(rows));
  // The same neighbour on each side; none then means none now (the first row stays the first). Only a
  // neighbour itself drawn again (gone from the page) is not asked. Every row under the key is tried: a
  // watched thread's copy (Watching, above the groups) carries the same key and is not it.
  const side = (was: Element | null, now: Element | null) => (was ? !was.isConnected || was === now : now === null);
  const i = list.findIndex((r, j) => key(r) === k && drawn(r) && side(held.prev, list[j - 1] ?? null) && side(held.next, list[j + 1] ?? null));
  if (i >= 0) held.el = list[i];
}

interface Attached {
  box: HTMLElement;
  stop: () => void;
  observeChildren: () => void;
}

/**
 * `rows` selects the lines a person reads by, inside the box that `ref` points at. While `paused`
 * nothing is held or corrected, and the row held after it is picked afresh: a drag moves its rows
 * by transforms, which a correction would read as rows that moved above the view. The same while
 * another keeper holds the box (`SCROLL_HELD_ATTR`, a fold keeping its clicked row in place).
 * `reading` (read at every pick) names the row the person reads now, or null when they are not at
 * the box: that row is held, at the very top too, and when what stands above it got shorter than
 * the box can scroll up, the box keeps the missing height as room at its top (slackStep) until they
 * leave; leaving goes back to the very top when they were there as the hold began and did not
 * scroll themselves (releaseScrollTop). Should that row itself leave its place (a card he answers
 * goes to another group), the row drawn right before it, else right after it, holds the place
 * (heldPlace) until they move or scroll. A box with no `reading` is held exactly as before.
 * `still` (a Threads list with threads_feed_stable on): the top of the view is held at the very top
 * too, so what lands above the first row shows only once scrolled to, and leaving never goes back
 * to the very top; with no row being read, the row held is the first whose top is in view, not one
 * cut by the top edge (firstWhole). A scroll of his own done for him (SCROLL_JUMP_EVENT) is never
 * undone: see `onJump`. A layout change under the rows with no scroll (SCROLL_RELAID_EVENT) is read
 * again and held from there: see `onRelaid`.
 */
export function useScrollAnchor(ref: RefObject<HTMLElement | null>, rows: string, paused = false, reading?: () => Element | null, rowKey?: RowKey, onRow?: () => boolean, still = false): void {
  const anchor = useRef<Anchor | null>(null);
  const attached = useRef<Attached | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const rowKeyRef = useRef(rowKey);
  rowKeyRef.current = rowKey;
  // Whether something of the rows is where he is (a part of a row under the pointer, his focus): room
  // at the top is made only then. Without it, as before: the row being read is where he is.
  const onRowRef = useRef(onRow);
  onRowRef.current = onRow;
  const stillRef = useRef(still);
  stillRef.current = still;
  // Away (Home held behind another route): nothing scrolls there, and the page's layout is skipped
  // (content-visibility, off WebKit), so every read laid the whole of Home out again (2026-12-10: about 490 ms
  // of one Org node pick on the user's page weight). Nothing is read or held while away; once the
  // page shows again the row held is put back where it stood. Read from the signal, never the
  // context: a context would draw the whole task list on every move to and from Home.
  const shownSignal = useContext(RouteShownSignalContext);
  const away = () => shownSignal?.shown === false;
  const standsDown = (box: HTMLElement) => pausedRef.current || box.hasAttribute(SCROLL_HELD_ATTR);
  // The room kept at the top and at the bottom for the row being read (edgeRoom). Only a box with
  // `reading` ever makes any: every other box keeps its layout.
  const room = useRef({ top: edgeRoom('paddingTop'), bottom: edgeRoom('paddingBottom') }).current;
  // The person at the box since when (a hold), and the scroll this hook wrote last (its own, not theirs).
  const session = useRef<ReadSession | null>(null);
  const own = useRef<number | null>(null);
  // The scroll the box stood at as this hook last read it, and when: what a put-back pulled is put
  // back from here while another keeper holds the box (no row is held then).
  const seen = useRef<{ scrollTop: number; at: number } | null>(null);
  const input = useRef<ScrollInput>({ at: 0, down: false });
  // The box's scroll as this render began, read only while a row is held at the end of the range:
  // what moved it between here and the commit's keep is the commit's own DOM changes (enginePull).
  const before = useRef<number | null>(null);
  // Not while away, nor in a render before the commit that shows the page (the signal moves after it).
  before.current = reading && !away() && anchor.current?.atEnd ? ref.current?.scrollTop ?? null : null;
  const write = (box: HTMLElement, top: number) => {
    const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, top));
    if (Math.abs(to - box.scrollTop) < 0.5) return;
    own.current = to;
    markProgrammaticScroll();
    box.scrollTop = to;
  };
  // The box's true end: its range without the room at the bottom.
  const endOf = (box: HTMLElement) => box.scrollHeight - box.clientHeight - room.bottom.px;
  // The room at the bottom shrinks to what the scroll still stands in: nothing on screen moves.
  const trimBelow = (box: HTMLElement) => {
    if (room.bottom.px > 0) room.bottom.set(box, Math.min(room.bottom.px, roomBelow(box.scrollTop, endOf(box))));
  };
  // The rows gliding to their place after the room at the top went (room-glide.ts), and the glide a
  // keep found due: started once its row is picked, so every place is read with the rows at rest.
  const glides = useRef<Animation[]>([]);
  const glideDue = useRef(0);
  // What his own jump brought into view (SCROLL_JUMP_EVENT), held as the row being read until he
  // moves the pointer, scrolls, presses or types (stepJump).
  const jumped = useRef<(JumpHold & Pick<Anchor, 'prev' | 'next'>) | null>(null);
  // The row being read: what his jump brought into view while it is drawn in the box (found again
  // under its key when it was drawn again, as the anchor is: followRedrawn), else the owner's.
  const readNow = (box: HTMLElement): Element | null => {
    const j = jumped.current;
    if (j) followRedrawn(j, box, rowsRef.current, rowKeyRef.current);
    if (j && !(drawn(j.el) && box.contains(j.el))) jumped.current = null;
    return jumped.current?.el ?? readingRef.current?.() ?? null;
  };
  // At the box or not, read at every pick: leaving lets the room at the top go and may go back to
  // the top, the rows gliding from where they stood (never a jump); the room at the bottom stays
  // while the view still stands in it (trimBelow).
  // While a copy of a row that left holds in the box (SCROLL_STAY_ATTR), the release waits for it: going
  // back to the top glided the copy with the rows (2026-12-06, thread-close-motion-folds: 126 px in its hold).
  const presence = (box: HTMLElement, at: boolean) => {
    if (at && !session.current) session.current = { fromTop: box.scrollTop <= 0 && room.top.px === 0, scrolled: false };
    if (at || !session.current || box.hasAttribute(SCROLL_STAY_ATTR)) return;
    const to = releaseScrollTop(stillRef.current ? { ...session.current, fromTop: false } : session.current, room.top.px, box.scrollTop);
    session.current = null;
    const was = rowsTop(box);
    room.top.set(box, 0);
    write(box, to);
    trimBelow(box);
    const now = rowsTop(box);
    if (was !== null && now !== null) glideDue.current += was - now;
  };
  // Whether the box sat at the end of its range as `a` was picked, and when (enginePull).
  const stampEnd = (box: HTMLElement, a: Anchor | null) => {
    if (a && readingRef.current) { a.atEnd = box.scrollTop >= box.scrollHeight - box.clientHeight - ANCHOR_SLOP_PX; a.at = performance.now(); }
    return a;
  };
  const pick = (box: HTMLElement) => {
    if (standsDown(box)) return null;
    const reading = readNow(box);
    if (readingRef.current) presence(box, reading !== null);
    return stampEnd(box, pickAnchor(box, rowsRef.current, anchor.current?.el ?? null, reading, stillRef.current));
  };
  // The row kept as held, measured again: the row he reads, or a neighbour holding the place of a row
  // that left it (`stand`, the row being read or the top of the view while he is away: `read`).
  const standIn = (box: HTMLElement, el: Element, read: boolean, stand: boolean) => {
    const a = readAnchor(box, rowsRef.current, el);
    if (a) { a.stand = stand; a.read = read; }
    return stampEnd(box, a);
  };
  // The place held read again where its rows stand now, at the box's scroll now: the same row, the
  // same flags (the layout under the rows changed with no scroll: scroll-jump.ts tellKeepersMoved).
  const remark = (box: HTMLElement, held: Anchor) => {
    followRedrawn(held, box, rowsRef.current, rowKeyRef.current);
    const edge = box.getBoundingClientRect().top;
    const topOf = (row: Element | null) => (drawn(row) ? row.getBoundingClientRect().top - edge : undefined);
    Object.assign(held, { top: topOf(held.el) ?? held.top, prevTop: topOf(held.prev), nextTop: topOf(held.next), scrollTop: box.scrollTop });
    stampEnd(box, held);
  };

  // A ref, not a dependency: it is called from the observers attached once per box. `from`: the
  // owner's commit, a child's resize (`mark`: a commit of the list alone) or the owner's repick, where
  // a box with `reading` puts back the engine's own pull (enginePull), or a row put back in its place,
  // where any box does (putBackPull, `his`: his own press closed it); never a scroll.
  // Rows still gliding are read at their place (room-glide.ts atRest), and a glide due starts last,
  // from where the rows are drawn (glideOn: a glide still playing carries its offset into it).
  const keep = useRef((box: HTMLElement, from: 'commit' | 'mark' | 'repick' | 'putback' | null = null, his = false) => {
    if (away()) return;
    atRest(glides.current, () => keepAt(box, from, his));
    const shift = glideDue.current;
    glideDue.current = 0;
    if (Math.abs(shift) >= 0.5) glides.current = glideOn(glides.current, box, shift);
  }).current;
  function keepAt(box: HTMLElement, from: 'commit' | 'mark' | 'repick' | 'putback' | null, his: boolean): void {
    if (from === 'putback' && standsDown(box)) { putBackHeld(box, his); return; }
    const held = standsDown(box) ? null : anchor.current;
    if (held) followRedrawn(held, box, rowsRef.current, rowKeyRef.current);
    // The held row; for a row that left its place in a box with `reading`, a neighbour: the row being
    // read, the one before it, else after it; the top of the view, gone (drawn again in another group),
    // the one after it (still in view), else before. The top of the view only moved in the order (his
    // leaving lets the order follow) is let go, as before: holding a neighbour scrolled the list away.
    const prev = held ? { el: held.prev, top: held.prevTop, ok: drawn(held.prev) } : null;
    const next = held ? { el: held.next, top: held.nextTop, ok: drawn(held.next) } : null;
    const near = !held || !readingRef.current ? [] : held.read ? [prev!, next!] : drawn(held.el) ? [] : [next!, prev!];
    const place = held ? heldPlace([{ el: held.el, top: held.top, ok: drawn(held.el) && stillInOrder(held) }, ...near]) : null;
    if (held && place) {
      const top = place.el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const max = box.scrollHeight - box.clientHeight;
      // The engine's pull is no scroll of the person's: it is taken out of the mark's scroll.
      // Measured from the scroll as the owner's render began, or, for a commit of the list alone (no
      // render of the owner: the ResizeObserver sees it first), as the row was marked (2026-11-25:
      // WebKit pulled 376px in such a commit, read as his own scroll, and the place moved 193px).
      const since = from === 'commit' ? before.current : from === 'mark' || from === 'repick' ? held.scrollTop : null;
      const pull = from === 'putback' ? putBackPull(held, box.scrollTop, input.current, his)
        : since !== null && readingRef.current ? enginePull(held, since, box.scrollTop, input.current) : 0;
      const mark = { top: place.top, scrollTop: held.scrollTop - pull };
      if (readingRef.current) {
        // A box with `reading`: what no scroll can do, room does, at the top for the row being read
        // and at the bottom for any held row (the top of the view too, while he is away).
        const end = endOf(box);
        // Room at the top only with something of the rows where he is (`onRow`): a row read with
        // nothing of the list under the pointer holds its place by the scroll alone, and what the
        // scroll cannot hold glides up, no hole above (2026-12-05, Threads only: 318 px of room above
        // a list shorter than its box, the pointer resting past its last row).
        const own = held.read && (onRowRef.current?.() ?? true);
        const raw = anchoredScrollTop(mark, top, box.scrollTop, max, held.read ? -Infinity : 0, Infinity);
        const step = own ? slackStep(room.top.px, raw) : held.read ? standInStep(room.top.px, raw) : { slack: room.top.px, scrollTop: raw };
        // Where the row stands had nothing but scrolls moved it since the mark (anchorDrift): the glide
        // owes only what the scroll could not hold, never a scroll of his (2026-12-09: a focus's jump of
        // 36,570 px read as owed and glided back over 49 s).
        const due = mark.top - (box.scrollTop - mark.scrollTop);
        room.top.set(box, step.slack);
        room.bottom.set(box, roomBelow(step.scrollTop, end));
        write(box, step.scrollTop);
        if (!own && held.read) glideDue.current += due - (place.el.getBoundingClientRect().top - box.getBoundingClientRect().top);
      } else {
        write(box, anchoredScrollTop(mark, top, box.scrollTop, max));
      }
    }
    if (!(held && place)) trimBelow(box);
    // The row he reads stays the row he reads until he moves, scrolls or leaves: a commit or a child's
    // resize never reads a still pointer again, since what is under it now is not what he read
    // (2026-11-25: at the end of the list a card above left, the pointer then rested on the edge of the
    // card above his, and the move's line drawn next pushed his card 38px). A neighbour standing in for
    // the top of the view while he is away keeps it the same way (its line would push it). So does a
    // repick right after his own row left (2026-11-25: he typed in a card that changed group, the focus
    // followed it into its new group, and holding it there let its move line scroll the list 38px).
    const stand = !!held && !!place && (held.stand || place.el !== held.el);
    const still = !!held && !!place && (from === 'commit' || from === 'mark' || from === 'putback' || (from === 'repick' && place.el !== held.el)) && (held.read ? readNow(box) !== null : stand);
    anchor.current = still ? standIn(box, place!.el, !!held!.read, stand) ?? pick(box) : pick(box);
    seen.current = { scrollTop: box.scrollTop, at: performance.now() };
  }
  // A row put back while another keeper holds the box (a close moving the rows below another card):
  // no row is held, so the pull is measured from the scroll read last, and put back with room below
  // when the end moved up (2026-12-02, Linux WebKit: a card answered while a close near the end held
  // the box moved 74px).
  function putBackHeld(box: HTMLElement, his: boolean): void {
    const was = seen.current;
    const pull = was ? putBackPull(was, box.scrollTop, input.current, his) : 0;
    if (pull > 0) {
      const to = box.scrollTop + pull;
      if (readingRef.current) room.bottom.set(box, Math.max(room.bottom.px, roomBelow(to, endOf(box))));
      write(box, to);
    }
    seen.current = { scrollTop: box.scrollTop, at: performance.now() };
  }

  useLayoutEffect(() => {
    const box = ref.current;
    if (attached.current?.box !== box) {
      attached.current?.stop();
      anchor.current = null;
      attached.current = box ? attach(box) : null;
    }
    if (!box) return;
    // A child mounted by this commit (the smart group) is watched from now on.
    attached.current?.observeChildren();
    keep(box, 'commit');
  });

  useEffect(() => () => {
    attached.current?.stop();
    attached.current = null;
  }, []);
  // Shown again: the row held is put back with nothing drawn (its reads lay the page out, as the
  // frame would). No render began it, so no scroll from one is put back (before), and a box this
  // commit replaced is left to the layout effect that attaches the new one.
  useEffect(() => shownSignal?.watch((shown) => {
    const box = attached.current?.box;
    if (!shown || !box?.isConnected) return;
    before.current = null;
    keep(box, 'commit');
  }), [shownSignal, keep]);

  function attach(box: HTMLElement): Attached {
    // A scroll event is dispatched a frame after the scroll, and a commit that moved the rows in
    // between (a child's own render: a Threads move line) would be taken as where the row stands
    // now, its move never put back (2026-11-25: every "Moved to ..." line above the card he read
    // pushed it 38px). So the row is put back first: the person's own scroll since the mark is
    // taken out of the drift (anchorDrift), only what the layout moved is corrected.
    const onScroll = () => {
      if (away()) { own.current = null; return; }
      // Not this hook's own correction: the person (or a jump they asked for) scrolled. The mark of
      // its own write is spent by this event either way, so an old one never excuses a later scroll.
      const mine = own.current !== null && Math.abs(box.scrollTop - own.current) < 1;
      own.current = null;
      // The engine's clamp at the end (a row below got shorter): put back from the mark, as a resize.
      const held = standsDown(box) ? null : anchor.current;
      if (!mine && held && readingRef.current && endClamp(held, box.scrollTop, box.scrollHeight - box.clientHeight, input.current)) return keep(box, 'mark');
      if (!mine && session.current) session.current.scrolled = true;
      // His own scroll ends a neighbour's standing in: the row is picked afresh, and the room at the
      // bottom shrinks as he scrolls up out of it (it never holds him there).
      if (!mine && anchor.current) anchor.current.stand = false;
      if (!mine) trimBelow(box);
      keep(box);
    };
    // Picked again because the keeper let go: no neighbour stands in.
    const pickAgain = () => {
      if (anchor.current) anchor.current.stand = false;
      keep(box);
    };
    // Picked again because the row being read changed (its owner says so). A pull the engine made in
    // the same commit is put back from the mark: WebKit blurs a focused box as its card is removed, so
    // this comes in the middle of that commit, before its keep (2026-11-25: the place moved 193px).
    const pickRead = () => {
      if (anchor.current) anchor.current.stand = false;
      keep(box, 'repick');
    };
    const onPutBack = (e: Event) => keep(box, 'putback', putBackByHim(e));
    // His own scroll done for him (scroll-jump.ts jumpTo), told before it scrolls: the row held, its
    // glide, its marks and the room made for it go (the room with nothing on screen moving, never given
    // back later as a slide he did not cause); leaving after it never goes back to the top. A box with
    // `reading` holds what the jump brought into view until he acts (stepJump); a jump again to the
    // element held keeps where the pointer rests, as the writer's own watch does (untilHisInput).
    const onJump = (e: Event) => {
      // Away, nothing is held to let go of and no box is read: it is picked afresh on show.
      if (away()) { anchor.current = null; seen.current = null; own.current = null; jumped.current = null; return; }
      endGlides(glides.current);
      glideDue.current = 0;
      anchor.current = null;
      seen.current = null;
      const slack = room.top.px;
      room.top.set(box, 0); room.bottom.set(box, 0);
      if (slack > 0) write(box, box.scrollTop - slack);
      own.current = null;
      const to = e.target instanceof Element && e.target !== box ? e.target : null;
      if (jumped.current) readNow(box);
      jumped.current = readingRef.current && to ? (jumped.current?.el === to ? jumped.current : jumpHoldOf(box, rowsRef.current, to)) : null;
      if (jumped.current || session.current) session.current = { fromTop: false, scrolled: true };
    };
    // The layout under the rows changed with no scroll (scroll-jump.ts tellKeepersMoved): the place held
    // is read again from the layout now, rows at rest, and held from there. Nothing is let go, written or
    // taken as his scroll, and nothing is held where nothing was. Away, nothing is read: the place is
    // picked afresh from the layout as the page shows again.
    const onRelaid = () => {
      if (away()) { anchor.current = null; return; }
      const held = standsDown(box) ? null : anchor.current;
      if (held) atRest(glides.current, () => remark(box, held));
    };
    const onInput = (e: Event) => {
      jumped.current = stepJump(jumped.current, jumpInput(e));
      const inField = e.type === 'keydown' && e.target instanceof Element && isTypingField(e.target);
      input.current = stepScrollInput(input.current, { type: e.type, buttons: (e as MouseEvent).buttons, key: (e as KeyboardEvent).key, inField }, performance.now());
    };
    // Only a box that knows the row being read looks for the engine's pull (the others keep as before).
    if (readingRef.current) {
      for (const t of SCROLL_INPUT_EVENTS) window.addEventListener(t, onInput, { capture: true, passive: true });
    }
    box.addEventListener('scroll', onScroll, { passive: true });
    // The keeper that held the box let go: hold the row on screen from here.
    box.addEventListener(SCROLL_RELEASED_EVENT, pickAgain);
    // The row being read changed with nothing scrolled or drawn (its owner says so).
    box.addEventListener(SCROLL_REPICK_EVENT, pickRead);
    // A row taken out and put back in its place (the close motion): what that pulled goes back.
    box.addEventListener(SCROLL_PUTBACK_EVENT, onPutBack);
    box.addEventListener(SCROLL_JUMP_EVENT, onJump);
    box.addEventListener(SCROLL_RELAID_EVENT, onRelaid);
    // Fires after layout and before paint, so a correction from here is never drawn as a jump. A
    // scroll changes no size, so the correction cannot feed this observer back.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => keep(box, 'mark'));
    // Observed once each (observing a target again restarts it and costs a callback per commit), and
    // let go once it leaves the box.
    const watched = new Set<Element>();
    const observeChildren = () => {
      if (!ro) return;
      const now = new Set(Array.from(box.children));
      for (const child of watched) {
        if (now.has(child)) continue;
        ro.unobserve(child);
        watched.delete(child);
      }
      for (const child of now) {
        if (watched.has(child)) continue;
        watched.add(child);
        ro.observe(child);
      }
    };
    observeChildren();
    return {
      box,
      observeChildren,
      stop: () => {
        box.removeEventListener('scroll', onScroll);
        box.removeEventListener(SCROLL_RELEASED_EVENT, pickAgain);
        box.removeEventListener(SCROLL_REPICK_EVENT, pickRead);
        box.removeEventListener(SCROLL_PUTBACK_EVENT, onPutBack);
        box.removeEventListener(SCROLL_JUMP_EVENT, onJump);
        box.removeEventListener(SCROLL_RELAID_EVENT, onRelaid);
        jumped.current = null;
        for (const t of SCROLL_INPUT_EVENTS) window.removeEventListener(t, onInput, true);
        ro?.disconnect();
        endGlides(glides.current);
        room.top.set(box, 0);
        room.bottom.set(box, 0);
        session.current = null;
        watched.clear();
      },
    };
  }
}
