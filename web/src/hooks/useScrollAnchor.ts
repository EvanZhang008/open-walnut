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
 * `pickAnchor`). Corrected on every commit of the owner (before paint) that may have moved it (a box
 * with no `reading`: a commit that changed nothing at or above that row, or between it and the row
 * after it, with no scroll the page made of the box or still to come, has nothing to correct, and one while it
 * stands down holds nothing, see `attach`), whenever a direct child of the box changes size (a child's own render, a
 * font, an image), and on every scroll before it is picked again (a scroll event comes a frame late:
 * see `onScroll`).
 * Nothing is held at the very top: a person there is looking at the start of the list, and what
 * lands at the start is what they should see. A box whose owner knows the row being read (`reading`:
 * the row under the pointer, the one holding the focus) holds THAT row instead, at the very top too
 * (2026-11-25, the Threads list: a new card above the one he read at the top pushed it down). A correction is a plain `scrollTop` write, so one
 * that lands during a trackpad fling ends the fling, where the native one would adjust it; it only
 * happens when something above really moved.
 */
import { useContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { ANCHOR_SLOP_PX, anchoredScrollTop, keptStep, carriedTop, roomAfterLetIn, cutReadTop, endClamp, enginePull, heldPlace, quietSinceRender, hisSince, moreRoom, putBackByHim, putBackPull, releaseScrollTop, roomBelow, rowInSight, shrunkCopyTop, slackStep, standInStep, SCROLL_HELD_ATTR, SCROLL_INPUT_EVENTS, SCROLL_HOLD_EVENT, SCROLL_JUMP_EVENT, SCROLL_PUTBACK_EVENT, SCROLL_RELAID_EVENT, SCROLL_RELEASED_EVENT, SCROLL_REPICK_EVENT, SCROLL_STAY_ATTR, stepJump, stepScrollInput, type JumpHold, type ReadSession, type ScrollInput, type HoldAsked } from './scroll-anchor';
import { isTypingField } from '@/utils/focus-unless-typing';
import { markProgrammaticScroll, programmaticScrollCount, programmaticScrollsIn } from '@/utils/programmatic-scroll';
import { atRest, endGlides, glideOn, rowsTop } from './room-glide';
import { jumpHoldOf, jumpInput } from './scroll-jump';
import { aboveChanged, drawn, edgeRoom, followRedrawn, inOneLook, partSeen, pickAnchor, pickLine, pressedParts, readAnchor, rowsAbove, stillInOrder, type Anchor, type PartLook, type RowKey } from './scroll-anchor-rows';
import { caretHold, fieldMoved, fieldOf, hasWords, type CaretHold } from './scroll-anchor-field';
import { HIS_ACT_EVENTS, hisActKeep, watchHisAct, watchRowChanges, watchScrollInput, SCROLL_INPUT_MS } from './scroll-anchor-changes';

// The row pickers live beside the hook (scroll-anchor-rows.ts); their callers import them from here too.
export { edgeRoom, firstReaching, firstWhole, followRedrawn, type Anchor, type RowKey } from './scroll-anchor-rows';

interface Attached {
  box: HTMLElement;
  stop: () => void;
  observeChildren: () => void;
  /** Whether a commit now has anything to hold since the last keep (see `attach`). */
  moved: () => boolean;
  /** A keep ran: what changed before it is held from here. */
  kept: () => void;
  /** Something no record shows may have moved the rows (a jump): the next commit keeps. */
  stir: () => void;
  /**
   * A commit while another keeper holds the box (or a drag stands it down), for a box with no
   * `reading`: nothing is held and nothing read. Returns whether it was one.
   */
  quietStandDown: () => boolean;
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
 * cut by the top edge (firstWhole). `topFree` (read at every pick and keep): true while the box may
 * show new rows at its top (a Threads list at its very top with no field being typed in:
 * components/org/shows-new-at-top.ts). Then a keep lets go, once, when WHICH rows stand above the
 * held row changed or their order did (aboveChanged: a card entered above it, or was placed again
 * above it), so that card is drawn in view; rows above that only change size are held as ever, at
 * the very top too, pointer or no pointer. A scroll of his own done for him (SCROLL_JUMP_EVENT) is never
 * undone: see `onJump`. A layout change under the rows with no scroll (SCROLL_RELAID_EVENT) is read
 * again and held from there: see `onRelaid`. `lines`: what else stands in the list with a place of its
 * own (a group's head), held as the top of the view is while no row is in view (pickLine). `sight`: the
 * part of the page he sees of the box, where a bar stands over its rows; without it, the box's own.
 */
// Frames drawn, counted only while a render asks (`ask`: one frame callback at a time): the same count at
// a render and at its commit means no frame came in between, so no scroll of his was applied there.
let frames = 0;
let frameAsked = false;
function framesDrawn(ask: boolean): number {
  if (ask && !frameAsked && typeof requestAnimationFrame === 'function') {
    frameAsked = true;
    requestAnimationFrame(() => { frameAsked = false; frames++; });
  }
  return frames;
}

/** A list just opened, not scrolled yet, draws its cards whole and its pictures in this time, its top in view. */
const SETTLES_MS = 3000;
/** How long after its width changed a box may still be laid out for it. */
const RESIZES_MS = 600;
/** How long a list may go on by itself after a finger let go of it. */
const FLING_MS = 3000;
/** A wheel's line, where an engine counts in them. */
const WHEEL_LINE_PX = 16;
/** Whether a part inside the box takes a wheel down for itself. */
const scrollsDown = (el: Element): boolean => el.scrollHeight - el.clientHeight - el.scrollTop > 1 && /auto|scroll/.test(getComputedStyle(el).overflowY);

export function useScrollAnchor(ref: RefObject<HTMLElement | null>, rows: string, paused = false, reading?: () => Element | null, rowKey?: RowKey, onRow?: () => boolean, still = false, parts?: string, topFree?: () => boolean, lines?: string, sight?: () => { top: number; bottom: number }): void {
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
  const topFreeRef = useRef(topFree);
  topFreeRef.current = topFree;
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const sightRef = useRef(sight);
  sightRef.current = sight;
  // The scroll event being handled is of this hook's own write: the row is read again at its place (carriedTop).
  const ownScroll = useRef(false);
  // `parts` (a selector inside a row, with `reading`): the row being read cut by the top edge holds the
  // part of it he looks at (lookedPart, cutReadTop), the part his last press was on (`pressed`, read as
  // he presses: what he pressed may be drawn again in its part) while it is in view.
  const partsRef = useRef(parts);
  partsRef.current = parts;
  const pressed = useRef<Element[]>([]);
  // `pressed` was named by a writer (holdInBox), not by his press: his next one ends it.
  const asked = useRef(false);
  // The field he types in holds by its own place (scroll-anchor-field.ts): of a field's own keys (Send) none is a way into one.
  const caret = useRef<CaretHold | null>(null);
  const pressedField = (): boolean => !!pressed.current[0] && !!partsRef.current && !!fieldOf(pressed.current[0], partsRef.current);
  caret.current ??= caretHold(() => !!acts.current?.act() && !pressedField());
  // The line at the middle holds while he does nothing: a press of his lays out from the row at the top, as before (the head he
  // pressed stays under his finger, what it opens goes below), and a list just opened stays at its top as it settles.
  const settled = useRef(false);
  // Its time to settle, begun again (`attach` below), and the width its rows were last laid out for.
  const settle = useRef<(() => void) | null>(null);
  const width = useRef(0);
  // As its width changes the box is laid out more than once, and one that is shorter on the way lets the engine pull it up, with no
  // input of his and no scroll of the page's (2026-12-30, a window made narrower: 51 px, then 446 px, taken as his own scroll and never given back).
  const widthAt = useRef(-Infinity), touchAt = useRef(-Infinity), marksAt = useRef(0);
  const rewraps = (box: HTMLElement): boolean => stillRef.current && width.current > 0 && (box.clientWidth !== width.current || performance.now() - widthAt.current < RESIZES_MS);
  /** How far it pulled the box up then, from `since`. A pointer held down is on the edge he drags, no scroll of this box. */
  const resizePull = (box: HTMLElement, held: Anchor, since: number): number => {
    const now = performance.now(), scrolls = now - input.current.at <= SCROLL_INPUT_MS || now - touchAt.current <= FLING_MS || programmaticScrollsIn(box) !== marksAt.current;
    return rewraps(box) && !scrolls ? enginePull(held, since, box.scrollTop, { at: 0, down: false }, true) : 0;
  };
  // His Send, by Enter or by its key, opens nothing under his finger: what it brings into the message over that line moves it by nothing.
  const laysOut = (): boolean => !!acts.current?.act() && !acts.current.sends() && !pressedField();
  const middle = (): boolean => stillRef.current && !laysOut() && (settled.current || (ref.current?.scrollTop ?? 0) > 0);
  const look = (): PartLook | undefined => (partsRef.current ? { parts: partsRef.current, pressed: pressed.current, asked: asked.current, middle: middle(), field: caret.current!.field() } : undefined);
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
  // An act of his made that room, all of it: it goes as he leaves the rows. Room that news made stays in his sight till he has scrolled
  // past it, or, in a list too short for that, till he leaves the page (roomGoesUnseen): let go as his pointer left for the chat, it took
  // the lines he read up with it (2026-12-30: 10.5 px, and up to a card's height).
  const roomIsHis = useRef(false);
  const roomStays = (box: HTMLElement): boolean => stillRef.current && !!partsRef.current && !roomIsHis.current && room.top.px > Math.max(0, box.scrollTop);
  // The person at the box since when (a hold), and the scroll this hook wrote last (its own, not theirs).
  const session = useRef<ReadSession | null>(null);
  const own = useRef<number | null>(null);
  // The scroll the box stood at as this hook last read it, and when: what a put-back pulled is put
  // back from here while another keeper holds the box (no row is held then).
  const seen = useRef<{ scrollTop: number; at: number } | null>(null);
  const input = useRef<ScrollInput>({ at: 0, down: false });
  // The act of his being laid out now (scroll-anchor-changes.ts watchHisAct: its number, 0 for none): a
  // change of the row he reads laid out in a step of it, before a frame is drawn, is his own doing (hisStill).
  const acts = useRef<ReturnType<typeof watchHisAct> | null>(null);
  // The box's scroll as this render began, read only while a row is held, with when, the page's own
  // scroll count and the frames drawn then: what moved it between here and the commit's keep, in the
  // same frame with no input of his and no scroll of ours since, is the commit's own DOM changes
  // (enginePull), at the end of the range or not (WebKit, 2026-12-13; quietSinceRender). His press that
  // began this render came before it, so it makes nothing his.
  const before = useRef<number | null>(null);
  const beforeAt = useRef({ at: 0, marks: 0, frames: 0 });
  // Not while away, nor in a render before the commit that shows the page (the signal moves after it).
  before.current = reading && !away() && anchor.current ? ref.current?.scrollTop ?? null : null;
  beforeAt.current = { at: performance.now(), marks: programmaticScrollCount(), frames: framesDrawn(before.current !== null) };
  const write = (box: HTMLElement, top: number) => {
    const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, top));
    if (Math.abs(to - box.scrollTop) < 0.5) return;
    own.current = to;
    markProgrammaticScroll(box);
    box.scrollTop = to;
  };
  // The box's true end: its range without the room at the bottom.
  const endOf = (box: HTMLElement) => box.scrollHeight - box.clientHeight - room.bottom.px;
  // Room at the bottom (`px`) for the scroll `to`, read again while the range still lacks it (moreRoom:
  // a list shorter than its box reads its end as 0, short of its true end).
  const roomFor = (box: HTMLElement, to: number, px: number) => {
    room.bottom.set(box, px);
    for (let i = 0; i < 3 && px > 0; i++) {
      const more = moreRoom(room.bottom.px, to, box.scrollHeight - box.clientHeight);
      if (more === room.bottom.px) break;
      room.bottom.set(box, more);
    }
  };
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
    if (at || !session.current || box.hasAttribute(SCROLL_STAY_ATTR) || roomStays(box)) return;
    const to = releaseScrollTop(stillRef.current ? { ...session.current, fromTop: false } : session.current, room.top.px, box.scrollTop);
    session.current = null;
    const was = rowsTop(box);
    room.top.set(box, 0);
    write(box, to);
    trimBelow(box);
    const now = rowsTop(box);
    if (was !== null && now !== null) glideDue.current += was - now;
  };
  // He does not see the page: room that no scroll of his could ever pass goes now, and what stands then is where he is.
  const roomGoesUnseen = (box: HTMLElement) => {
    if (!roomStays(box) || room.top.px <= box.scrollHeight - box.clientHeight) return;
    anchor.current = null;
    room.top.set(box, 0);
    trimBelow(box);
    glideDue.current = 0;
  };
  // He wheels down in a list that has no scroll left for it: the room news made over its rows takes the wheel, and they go up by as
  // much, as they would in a longer list (2026-12-30: four cards he had closed on another screen left 808 px of it for good).
  const roomTakesWheel = (box: HTMLElement, e: WheelEvent) => {
    if (e.ctrlKey || e.deltaY <= Math.abs(e.deltaX) || !roomStays(box)) return;
    for (let at = e.target as Element | null; at && at !== box; at = at.parentElement) if (scrollsDown(at)) return;
    const by = e.deltaMode === 1 ? e.deltaY * WHEEL_LINE_PX : e.deltaMode === 2 ? box.clientHeight : e.deltaY;
    // Where the list would stand after it. The browser may have scrolled for this very wheel before it is heard here, so from where it stood before.
    const went = Math.max(box.scrollTop, (anchor.current?.scrollTop ?? box.scrollTop) + by);
    if (went <= box.scrollHeight - box.clientHeight) return;
    anchor.current = null;
    room.top.set(box, Math.max(0, room.top.px - went));
    trimBelow(box);
    keep(box);
  };
  // Whether the box sat at the end of its range as `a` was picked, and when (enginePull).
  const stampEnd = (box: HTMLElement, a: Anchor | null) => {
    if (a && readingRef.current) { a.atEnd = box.scrollTop >= box.scrollHeight - box.clientHeight - ANCHOR_SLOP_PX; a.at = performance.now(); }
    // Which rows stand above it, in a box that may show new rows at its top (keepAt lets one in, and
    // asks the rule itself then). Recorded whatever the rule says now: typing or a dictation can end
    // with no new pick, and a row held with no record was held on when a card entered above it.
    if (a) a.above = topFreeRef.current ? rowsAbove(box, rowsRef.current, a.el, rowKeyRef.current, a.line) : undefined;
    return a;
  };
  const pick = (box: HTMLElement) => {
    if (standsDown(box)) return null;
    const reading = readNow(box);
    if (readingRef.current) presence(box, reading !== null);
    const row = pickAnchor(box, rowsRef.current, anchor.current?.el ?? null, reading, stillRef.current, look());
    return stampEnd(box, row ?? (linesRef.current ? pickLine(box, linesRef.current) : null));
  };
  // The row kept as held, measured again: the row he reads, or a neighbour holding the place of a row
  // that left it (`stand`, the row being read or the top of the view while he is away: `read`).
  const standIn = (box: HTMLElement, el: Element, read: boolean, stand: boolean) => {
    const a = readAnchor(box, rowsRef.current, el, look());
    if (a) { a.stand = stand; a.read = read; if (linesRef.current && el.matches(linesRef.current)) a.line = true; }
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
    atRest(glides.current, () => inOneLook(() => keepAt(box, from, his)));
    const shift = glideDue.current;
    glideDue.current = 0;
    if (Math.abs(shift) >= 0.5) glides.current = glideOn(glides.current, box, shift);
  }).current;
  // Whether what changed the row he reads is his own doing: input of his since the row was read
  // (hisSince), or an act of his still being laid out. Only an act on no part of a row (a key of the
  // list's bar, a card's own keys): a part he pressed in holds to the pixel through every step, as
  // before (cutReadTop `seen`; his field as he sends from it, 2026-12-12).
  const hisStill = (held: Anchor): boolean => {
    // Another width wraps the rows over that line anew, whatever he did before (2026-12-30: he had wheeled on at the list's end, and it went down 120 px).
    const box = attached.current?.box;
    return hisActKeep(hisSince(held, input.current) && !(box && rewraps(box)), !!acts.current?.act(), pressed.current.length);
  };
  // What he sees of the box, from its top.
  const sightOf = (box: HTMLElement) => {
    const r = box.getBoundingClientRect();
    const s = sightRef.current?.() ?? r;
    return { top: s.top - r.top, bottom: s.bottom - r.top };
  };
  // The held mark is the copy of a row that left, still in the box (no row: the close motion's copy,
  // leave-motion-stay.ts holdInStay): the one test for its shrink (shrunkCopyTop) and its hold (keepAt).
  const copyHeld = (held: Anchor, place: { el: Element }) => place.el === held.el && !held.line && !place.el.matches(rowsRef.current);
  function keepAt(box: HTMLElement, from: 'commit' | 'mark' | 'repick' | 'putback' | null, his: boolean): void {
    if (from === 'putback' && standsDown(box)) { putBackHeld(box, his); return; }
    const held = standsDown(box) ? null : anchor.current;
    // Another width wraps every row anew, over the middle and under it. At its very top a list is then as one just opened: it
    // stays there (2026-12-29: turned to a phone's width, the filter over the first card went up under the list's bar).
    const wide = stillRef.current ? box.clientWidth : 0, rewrapped = wide > 0 && wide !== width.current && width.current > 0;
    if (rewrapped) widthAt.current = performance.now();
    if (wide > 0) width.current = wide;
    const topStays = rewrapped && !!held && !held.read && !acts.current?.act() && box.scrollTop <= 0 && held.scrollTop <= 0 && room.top.px === 0;
    if (topStays) settle.current?.();
    if (held) followRedrawn(held, box, rowsRef.current, rowKeyRef.current);
    // The held row; for a row that left its place in a box with `reading`, a neighbour: the row being
    // read, the one before it, else after it; the top of the view, gone (drawn again in another group),
    // the one after it (still in view), else before; the one before it for the row across the middle. The top of the view only moved in the order (his
    // leaving lets the order follow) is let go, as before: holding a neighbour scrolled the list away.
    const prev = held ? { el: held.prev, top: held.prevTop, ok: drawn(held.prev) } : null;
    const next = held ? { el: held.next, top: held.nextTop, ok: drawn(held.next) } : null;
    const near = !held || !readingRef.current ? [] : held.read ? [prev!, next!] : drawn(held.el) ? [] : held.foot !== undefined ? [prev!, next!] : [next!, prev!];
    const place = held ? heldPlace([{ el: held.el, top: held.top, ok: drawn(held.el) && stillInOrder(held) }, ...near]) : null;
    // Where this keep means to put the held row (its mark, less his own scroll since): carriedTop below.
    let wanted: number | null = null;
    // The box may show new rows at its top, and a row entered or was placed again above the held one:
    // nothing is put back, so that row is drawn in view; the row is held from where it stands now.
    const letIn = !!held && !!place && !!held.above && topFreeRef.current?.() === true && aboveChanged(held.above, rowsAbove(box, rowsRef.current, place.el, rowKeyRef.current, held.line));
    // Room kept at the top (a row above left at scroll 0) goes to the row let in first: no blank band above it.
    const went = letIn ? place!.el.getBoundingClientRect().top - box.getBoundingClientRect().top - (place!.top - (box.scrollTop - held!.scrollTop)) : 0;
    if (letIn && room.top.px > 0) room.top.set(box, roomAfterLetIn(room.top.px, went));
    if (held && place && !letIn && !topStays) {
      const top = place.el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const max = box.scrollHeight - box.clientHeight;
      // The engine's pull is no scroll of the person's: it is taken out of the mark's scroll.
      // Measured from the scroll as the owner's render began, or, for a commit of the list alone (no
      // render of the owner: the ResizeObserver sees it first), as the row was marked (2026-11-25:
      // WebKit pulled 376px in such a commit, read as his own scroll, and the place moved 193px).
      const since = from === 'commit' ? before.current : from === 'mark' || from === 'repick' ? held.scrollTop : null;
      const pulledFrom = from === 'commit' ? { atEnd: held.atEnd, at: beforeAt.current.at } : held;
      // Short of the end only on a commit in the frame its render began, nothing ours or his since (quietSinceRender).
      const quiet = from === 'commit' && quietSinceRender(beforeAt.current, held, { marks: programmaticScrollCount(), frames: framesDrawn(false) });
      const pull = from === 'putback' ? putBackPull(held, box.scrollTop, input.current, his)
        : since !== null && readingRef.current ? resizePull(box, held, since) || enginePull(pulledFrom, since, box.scrollTop, input.current, quiet) : 0;
      // The field he types in comes first: its own place, wherever its card's top is (fieldMoved).
      const inField = held.read && place.el === held.el ? fieldMoved(held, box, Math.abs(box.scrollTop - held.scrollTop + pull) >= ANCHOR_SLOP_PX) : undefined;
      // A copy cut by the top edge that shrank holds its bottom, its line in the box's view (shrunkCopyTop);
      // the row he reads, cut there, when news changed its height, holds the part of it he looks at, else its bottom (cutReadTop).
      const now = place.el.getBoundingClientRect().height;
      const at = copyHeld(held, place) ? shrunkCopyTop(place.top, held.height, now, box.clientHeight)
        : held.asked && place.el === held.el ? place.top - (partSeen(held, box.getBoundingClientRect().top, box.clientHeight)?.moved ?? 0)
        : inField !== undefined ? place.top - inField
        : (held.read || held.foot !== undefined) && place.el === held.el ? cutReadTop(place.top, held.height, now, box.clientHeight, hisStill(held), partSeen(held, box.getBoundingClientRect().top, box.clientHeight)) : place.top;
      const mark = { top: at, scrollTop: held.scrollTop - pull };
      wanted = mark.top - (box.scrollTop - mark.scrollTop);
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
        const wants = own ? slackStep(room.top.px, raw) : held.read ? (roomStays(box) ? keptStep : standInStep)(room.top.px, raw) : { slack: room.top.px, scrollTop: raw };
        // Where the row stands had nothing but scrolls moved it since the mark (anchorDrift): the glide
        // owes only what the scroll could not hold, never a scroll of his (2026-12-09: a focus's jump of
        // 36,570 px read as owed and glided back over 49 s).
        const due = mark.top - (box.scrollTop - mark.scrollTop);
        // More room is made for a row he sees only: one whose place is out of sight goes where the list
        // itself reaches (rowInSight). The room there is stays as it is, whatever row is held in it.
        const more = wants.slack > room.top.px + ANCHOR_SLOP_PX || roomBelow(wants.scrollTop, end) > room.bottom.px + ANCHOR_SLOP_PX;
        const seen = !more || rowInSight(due, now, sightOf(box));
        const step = seen ? wants : { slack: 0, scrollTop: Math.min(wants.scrollTop, end) };
        if (step.slack > room.top.px + (room.top.px && ANCHOR_SLOP_PX)) roomIsHis.current = laysOut() && (room.top.px === 0 || roomIsHis.current);
        room.top.set(box, step.slack);
        roomFor(box, step.scrollTop, roomBelow(step.scrollTop, end));
        write(box, step.scrollTop);
        // Under a pixel is what a whole-pixel scroll leaves (carriedTop keeps it in the mark): owed again at every keep, the rows slid 2 px (2026-12-25).
        const owed = due - (place.el.getBoundingClientRect().top - box.getBoundingClientRect().top);
        if (seen && !own && held.read && Math.abs(owed) >= 1) glideDue.current += owed;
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
    // So does the copy of a row that left (copyHeld), with nothing of his read: it stays held through
    // the commits and the put back of its own shrink to its line, or the rows below it held the place and
    // the copy and every card above it moved by what it lost (2026-12-11 r13: the node's move, 446 px).
    const kept = from === 'commit' || from === 'mark' || from === 'putback';
    const still = !!held && !!place && (kept || (from === 'repick' && place.el !== held.el)) && ((held.read ? readNow(box) !== null : stand) || (kept && copyHeld(held, place)));
    anchor.current = still ? standIn(box, place!.el, !!held!.read, stand) ?? pick(box) : pick(box);
    // The same row, put back by a whole-pixel scroll: held at its place, not a part of a pixel off it.
    // So is it at the scroll event of this hook's own write, which reads the row again (ownScroll).
    if ((kept || ownScroll.current) && wanted !== null && anchor.current && anchor.current.el === place!.el) anchor.current.top = carriedTop(wanted, anchor.current.top);
    seen.current = { scrollTop: box.scrollTop, at: performance.now() };
    marksAt.current = programmaticScrollsIn(box);
    if (attached.current?.box === box) attached.current.kept();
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
      if (readingRef.current) roomFor(box, to, Math.max(room.bottom.px, roomBelow(to, endOf(box))));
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
    if (attached.current?.quietStandDown() || attached.current?.moved() === false) return;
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
    roomGoesUnseen(box);
    before.current = null;
    keep(box, 'commit');
  }), [shownSignal, keep]);

  function attach(box: HTMLElement): Attached {
    // What a commit of the owner keeps for (`moved` below): what changed in the box since the last
    // keep, and a scroll just made.
    const changes = readingRef.current ? null : watchRowChanges(box, () => anchor.current ?? null);
    const scrolled = changes ? watchScrollInput(box) : null;
    // `marks`: the scrolls the page made of this box or of a box inside it (programmaticScrollsIn).
    let atKeep: { marks: number; stoodDown: boolean; rows: string } | null = null;
    // A scroll event is dispatched a frame after the scroll, and a commit that moved the rows in
    // between (a child's own render: a Threads move line) would be taken as where the row stands
    // now, its move never put back (2026-11-25: every "Moved to ..." line above the card he read
    // pushed it 38px). So the row is put back first: the person's own scroll since the mark is
    // taken out of the drift (anchorDrift), only what the layout moved is corrected.
    const onScroll = () => {
      if (away()) { own.current = null; scrolled?.mark(); return; }
      // Not this hook's own correction: the person (or a jump they asked for) scrolled. The mark of
      // its own write is spent by this event either way, so an old one never excuses a later scroll.
      const mine = own.current !== null && Math.abs(box.scrollTop - own.current) < 1;
      own.current = null;
      // His scroll (or the page's) keeps the commits right after it; this hook's own correction does not.
      if (!mine) scrolled?.mark();
      // The engine's clamp at the end (a row below got shorter): put back from the mark, as a resize.
      const held = standsDown(box) ? null : anchor.current;
      if (!mine && held && readingRef.current && endClamp(held, box.scrollTop, box.scrollHeight - box.clientHeight, input.current)) return keep(box, 'mark');
      if (!mine && held && readingRef.current && resizePull(box, held, held.scrollTop) > 0) return keep(box, 'mark');
      if (!mine && session.current) session.current.scrolled = true;
      // His own scroll ends a neighbour's standing in: the row is picked afresh, and the room at the
      // bottom shrinks as he scrolls up out of it (it never holds him there).
      if (!mine && anchor.current) anchor.current.stand = false;
      if (!mine) trimBelow(box);
      ownScroll.current = mine;
      try { keep(box); } finally { ownScroll.current = false; }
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
    // Taken (preventDefault): the close motion then knows this box has its keeper (leave-motion.ts putBackTold).
    const onPutBack = (e: Event) => { e.preventDefault(); keep(box, 'putback', putBackByHim(e)); };
    // His own scroll done for him (scroll-jump.ts jumpTo), told before it scrolls: the row held, its
    // glide, its marks and the room made for it go (the room with nothing on screen moving, never given
    // back later as a slide he did not cause); leaving after it never goes back to the top. A box with
    // `reading` holds what the jump brought into view until he acts (stepJump); a jump again to the
    // element held keeps where the pointer rests, as the writer's own watch does (untilHisInput).
    const onJump = (e: Event) => {
      attached.current?.stir();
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
    // Told what to hold (scroll-jump.ts holdInBox): taken (preventDefault) when a place is held after it. While
    // another keeper holds the box, nothing here moves it.
    const onHold = (e: Event) => {
      if (away()) return;
      if (standsDown(box)) { e.preventDefault(); return; }
      const what = (e as CustomEvent<HoldAsked>).detail;
      if ('by' in what) {
        const held = anchor.current;
        if (!held) return;
        held.top -= what.by;
        if (held.prevTop !== undefined) held.prevTop -= what.by;
        if (held.nextTop !== undefined) held.nextTop -= what.by;
        e.preventDefault();
        keep(box, 'mark');
        return;
      }
      const row = what.el.closest(rowsRef.current);
      if (!row || !box.contains(row)) return;
      if (partsRef.current) pressed.current = pressedParts(what.el, partsRef.current);
      asked.current = pressed.current.length > 0;
      atRest(glides.current, () => { anchor.current = stampEnd(box, readAnchor(box, rowsRef.current, row, look())); });
      if (anchor.current) e.preventDefault();
    };
    const onInput = (e: Event) => {
      jumped.current = stepJump(jumped.current, jumpInput(e));
      if (e.type === 'wheel' && e.target instanceof Element && box.contains(e.target) && !away() && !standsDown(box)) roomTakesWheel(box, e as WheelEvent);
      if (e.type.startsWith('touch')) touchAt.current = performance.now();
      if ((e.type === 'pointerdown' || e.type === 'keydown') && partsRef.current) {
        pressed.current = pressedParts(e.target instanceof Element ? e.target : null, partsRef.current);
        asked.current = false;
        // His press in a field: with the caret in it already no focus comes, so it holds from here.
        if (e.type === 'pointerdown' && e.target instanceof Element && isTypingField(e.target) && box.contains(e.target)) {
          caret.current!.pressed(e.target);
          if (document.activeElement === e.target && !anchor.current?.field) keep(box);
        }
      }
      const inField = e.type === 'keydown' && e.target instanceof Element && isTypingField(e.target);
      input.current = stepScrollInput(input.current, { type: e.type, buttons: (e as MouseEvent).buttons, key: (e as KeyboardEvent).key, inField }, performance.now());
    };
    // By a keep: what moved since the last one is put back first. A row standing in, or a copy still in the box, holds on.
    const repick = () => { const held = anchor.current; if (held && !held.stand && !copyHeld(held, held)) keep(box); };
    // What his act changes is laid out from the row at the top (`middle`); once it is, the line at the middle holds again.
    const onAct = () => {
      const held = anchor.current;
      if (!stillRef.current || !partsRef.current || !held || !acts.current?.act()) return;
      if (!held.read && held.foot !== undefined) repick();
      requestAnimationFrame(() => setTimeout(() => { if (anchor.current && !acts.current?.act()) repick(); }, 0));
    };
    let settling: ReturnType<typeof setTimeout> | undefined;
    settle.current = () => {
      clearTimeout(settling);
      settled.current = false;
      settling = setTimeout(() => { settled.current = true; if (stillRef.current && anchor.current) repick(); }, SETTLES_MS);
    };
    settle.current();
    const onCaret = (e: Event) => { if (partsRef.current) caret.current!.focused(e.target); };
    // He writes: the field holds from here if it did not (he had sent from it). Its last word out is his doing, no send.
    const onWords = (e: Event) => {
      const at = e.target instanceof Element && isTypingField(e.target) ? e.target : null;
      if (!at || !partsRef.current || away()) return;
      caret.current!.wrote(at);
      const held = anchor.current;
      if (held?.field?.el === at) held.field.words = hasWords(at);
      else if (held?.el.contains(at)) keep(box);
    };
    // Only a box that knows the row being read looks for the engine's pull (the others keep as before),
    // and for an act of his still being laid out (watchHisAct).
    acts.current = readingRef.current ? watchHisAct() : null;
    if (readingRef.current) {
      for (const t of SCROLL_INPUT_EVENTS) window.addEventListener(t, onInput, { capture: true, passive: true });
      for (const t of HIS_ACT_EVENTS) window.addEventListener(t, onAct, { capture: true, passive: true });
    }
    box.addEventListener('scroll', onScroll, { passive: true });
    box.addEventListener('focusin', onCaret, { capture: true, passive: true });
    box.addEventListener('input', onWords, { capture: true, passive: true });
    // The keeper that held the box let go: hold the row on screen from here.
    box.addEventListener(SCROLL_RELEASED_EVENT, pickAgain);
    // The row being read changed with nothing scrolled or drawn (its owner says so).
    box.addEventListener(SCROLL_REPICK_EVENT, pickRead);
    // A row taken out and put back in its place (the close motion): what that pulled goes back.
    box.addEventListener(SCROLL_PUTBACK_EVENT, onPutBack);
    box.addEventListener(SCROLL_JUMP_EVENT, onJump);
    box.addEventListener(SCROLL_RELAID_EVENT, onRelaid);
    box.addEventListener(SCROLL_HOLD_EVENT, onHold);
    // As the page is hidden, and as it is shown again before a frame of it is drawn: what folded as he left may have made the list too short since.
    const onHidden = () => { if (!away() && !standsDown(box)) roomGoesUnseen(box); };
    document.addEventListener('visibilitychange', onHidden);
    // Fires after layout and before paint, so a correction from here is never drawn as a jump. A
    // scroll changes no size, so the correction cannot feed this observer back.
    // The keep writes inside this delivery, before the paint: the scroll, and the room for the row read, a
    // padding of the BOX (edgeRoom), which sits above the children delivered here. A frame later it would be
    // drawn as a jump and back. So whoever observes a keeper's box observes its border box, which a padding
    // leaves as it is (2026-12-22 and 2026-12-23, the live Home page: "ResizeObserver loop completed with
    // undelivered notifications", the list told about and the pane's box left over; guard:
    // tests/web/resize-observer-writes-ratchet.test.ts).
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
    // A commit of the owner keeps only when something since the last keep may have moved the row held
    // (scroll-anchor-changes.ts), a scroll the page made of this box or of a box inside it (one of
    // another box moves no row here: a keeper around this box putting its own row back had this one
    // read its scroll in the next commit, 2026-12-19), a scroll just made, by wheel, touch or key
    // or by none (SCROLL_INPUT_MS), a change of the rows, or on the first commit after the box stood
    // down with nothing picked since (a drag's end; a fold's hold picks afresh as it lets go): its read
    // laid the whole page out inside the commit. While it stands down, a commit keeps nothing
    // (quietStandDown). The observer above still holds the rows through
    // a change of a child's own size (its content box; not its margin or padding, nor a child drawn
    // with display: contents, as before). A box with `reading` keeps on every commit, as before: the
    // row it holds moves with his pointer and focus, which no record shows.
    return {
      box,
      observeChildren,
      moved: () => !changes || !atKeep || !!readingRef.current || stillRef.current || changes.moved() || !!scrolled?.recent()
        || atKeep.stoodDown || atKeep.rows !== rowsRef.current || atKeep.marks !== programmaticScrollsIn(box),
      kept: () => {
        changes?.kept(anchor.current === null && (seen.current?.scrollTop ?? 1) <= 0);
        atKeep = { marks: programmaticScrollsIn(box), stoodDown: standsDown(box), rows: rowsRef.current };
      },
      stir: () => changes?.stir(),
      // Standing down, the keep of such a box held no row (pick: none while it stands down) and read
      // only the scroll for putBackHeld, which runs on a put back only the Threads close motion sends
      // (leave-motion.ts), to a box with `reading`: here that scroll goes stale while it stands down.
      // The keeper that let go has it pick afresh (SCROLL_RELEASED_EVENT); a drag's end has the first
      // commit after keep.
      quietStandDown: () => {
        if (!changes || !atKeep || away() || !standsDown(box)) return false;
        anchor.current = null;
        atKeep.stoodDown = true;
        return true;
      },
      stop: () => {
        changes?.stop();
        scrolled?.stop();
        box.removeEventListener('scroll', onScroll);
        box.removeEventListener('focusin', onCaret, true);
        box.removeEventListener('input', onWords, true);
        box.removeEventListener(SCROLL_RELEASED_EVENT, pickAgain);
        box.removeEventListener(SCROLL_REPICK_EVENT, pickRead);
        box.removeEventListener(SCROLL_PUTBACK_EVENT, onPutBack);
        box.removeEventListener(SCROLL_JUMP_EVENT, onJump);
        box.removeEventListener(SCROLL_RELAID_EVENT, onRelaid);
        box.removeEventListener(SCROLL_HOLD_EVENT, onHold);
        document.removeEventListener('visibilitychange', onHidden);
        jumped.current = null;
        for (const t of SCROLL_INPUT_EVENTS) window.removeEventListener(t, onInput, true);
        for (const t of HIS_ACT_EVENTS) window.removeEventListener(t, onAct, true);
        clearTimeout(settling);
        settle.current = null;
        settled.current = false;
        width.current = 0;
        acts.current?.stop();
        acts.current = null;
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
