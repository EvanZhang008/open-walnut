/**
 * The end of a session chat's render window (render-window.ts `bound`), for SessionChatHistory:
 * a reader off the live end keeps at most a cap of rows around the row they read, instead of every
 * row "Load earlier turns" ever opened (2026-12-08: 48 presses on a 940-turn session drew 1,880
 * rows, about 53,000 elements; the Mac app's WebKit page grew 824 to 2,789 MB and kept its peak).
 * Experiment `chat_render_window_bound`: off, no pass is bounded and the window is today's.
 *
 * What it keeps between passes: where the window ended (a content anchor, like its start), how
 * many rows below that are held but not drawn, the row a jump or a restore moved it to (kept on
 * screen until the reader's own input), and whether the box is scrolling (rows above drop only
 * once it is still). A scroll near the drawn end, a jump, the way to the live end and a cut that
 * waited ask for one more pass (`nudge`).
 *
 * `useWindowEnd` runs before the window's pass; `useWindowEndCommit` after it, with what the pass
 * did, so a render React sets aside changes nothing.
 */
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';
import { isHistoryUserTurn } from '@open-walnut/history-turn-window';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { SessionHistoryMessage } from '@/types/session';
import { mergeStretches, runStretches, type RenderWindow, type RenderWindowAnchor, type RenderWindowBound, type Stretch } from './render-window';
import { focusElement, readerRowIndex, rowIdOf, type ReaderPlace, type RowFocus } from './reader-row';
import { selectionInside } from './timeline-rows';

/** The most rows drawn for a reader who does not follow the bottom, or the session's own turn
 *  window when that is more (what its first screen draws anyway). The whale fixture's rows are
 *  about 28 elements each: 500 rows, about 14,000. */
export const WINDOW_MAX_ROWS = 500;
/** Rows kept below the reader when rows below drop or are drawn again... */
const WINDOW_BELOW_ROWS = 150;
/** ...once fewer than this many are left below the reader's row, or the box is this many
 *  screens from the drawn end. */
const WINDOW_EDGE_ROWS = 60;
const WINDOW_EDGE_SCREENS = 1.5;

export interface WindowEndArgs {
  sessionId: string;
  /** Experiment `chat_render_window_bound`. */
  on: boolean;
  containerRef: RefObject<HTMLElement | null>;
  isAtBottom: MutableRefObject<boolean>;
  /** The last time the reader (or a jump) moved the box (the component's scroll listener keeps it). */
  lastScrollAt: MutableRefObject<number>;
  ignoreScrollUntil: MutableRefObject<number>;
  /** How long the box must be still before rows above drop. */
  quietMs: number;
  setTruncationOffset: Dispatch<SetStateAction<number>>;
  /** The scroll-to-bottom arrow's way to the live end (End and Cmd/Ctrl+Down go there too). */
  onLiveEnd: () => void;
  /** The row of the reader's line while a change of the box's size waits for the line anchor
   *  (useLineAnchor `keptRow`); none: the row at the box's top. */
  keptRow?: () => string | null;
}

/** What one pass of the window did, applied once it commits. */
export interface WindowEvents {
  /** The rows the pass was cut from. */
  rows: ReadonlyArray<SessionHistoryMessage>;
  /** Rows from the drawn start to the end of `rows` (what the request is lowered to on a cut). */
  fromStart: number;
  /** Where the pass ended, and how many rows are held below it. */
  endAnchor: RenderWindowAnchor | null;
  below: number;
  /** The near-end and live-end asks the pass answered (see `nearAsked`, `endAsked`). */
  nearAt: number;
  endAt: number;
  /** The reader's place before this pass changed the rows above them (taken in the pass, put
   *  back at commit); null when nothing above them changed. */
  place: ReaderPlace | null;
  toEnd: boolean;
  cutAbove: boolean;
  cutWaits: boolean;
}

export interface BoundArgs {
  /** This pass may be bounded (the reader does not follow the bottom). */
  bounded: boolean;
  messages: ReadonlyArray<SessionHistoryMessage>;
  turnLimit: number;
  resolvedSkips: ReadonlyArray<Stretch>;
  keepAbove: boolean;
  tailLive: boolean;
  /** A row that draws inside a run of rows (a turn's tool calls): a stretch of them counts as one. */
  runRow: (m: SessionHistoryMessage) => boolean;
}

/** A row the line anchor keeps, as the focus of a pass (by id: its index is read in the pass's rows). */
const keptFocus = (id: string | null): RowFocus | null => (id ? { id, at: -1 } : null);

export function useWindowEnd(a: WindowEndArgs) {
  const { on, containerRef, isAtBottom, ignoreScrollUntil, setTruncationOffset } = a;
  const endAnchor = useRef<RenderWindowAnchor | null>(null);
  const below = useRef(0);
  const focus = useRef<RowFocus | null>(null);
  /** The row a jump or a restore last asked a pass for; again only after the reader's input. */
  const asked = useRef<string | null>(null);
  const [nudge, setNudge] = useState(0);
  const nudgeAsked = useRef(false);
  // Near-end asks, counted: a pass reads whether one is new and its commit marks it answered, so a
  // pass React renders twice (StrictMode) or sets aside reads the same ask each time.
  const nearAsked = useRef(0);
  const nearSeen = useRef(0);
  const passNearAt = useRef(0);
  // Asks for the live end, counted the same way.
  const endAsked = useRef(0);
  const endSeen = useRef(0);
  const passEndAt = useRef(0);
  // A trip to the live end cut the rows above: what held them (the review column's reach back to
  // its earliest question) stands down until the reader widens the window again (a press, a jump).
  const endTaken = useRef(false);
  // The box moved since the last cut above waited for it. A pass may not read the clock
  // (render-clock ratchet): the listener sets it, and the waiting cut's own check, which reads
  // `lastScrollAt`, clears it once the box has been still for `quietMs`.
  const boxScrolling = useRef(false);
  // The rows the DOM was last drawn from (a row's `data-msg-index` counts in them), and this render's.
  const domRows = useRef<ReadonlyArray<SessionHistoryMessage> | null>(null);
  const shown = useRef<ReadonlyArray<SessionHistoryMessage>>([]);
  const skips = useRef<{ rows: unknown; skipped: unknown; list: Stretch[] } | null>(null);
  const belowNudgedAt = useRef(-1);
  const onLiveEnd = useRef(a.onLiveEnd);
  onLiveEnd.current = a.onLiveEnd;

  /**
   * A jump or a restore: the window reaches back to row `from` and moves to row `at`, which it
   * keeps on screen until the reader's own input, whether the row is above the drawn rows or
   * below them. Rows by index in this render's rows. One pass per row asked for: a caller that
   * asks on every pass (a kept place whose row is drawn but not found on screen) asks no more.
   */
  const showRows = useLeanCallback((from: number, at: number) => {
    const rows = shown.current;
    const count = rows.length - from;
    setTruncationOffset((t) => (count > t ? count : t));
    endTaken.current = false;
    if (!on) return;
    const id = rowIdOf(rows[at]);
    focus.current = { id, at };
    const key = id ?? `#${at}`;
    if (asked.current === key) return;
    asked.current = key;
    setNudge((n) => n + 1);
  }, [on, setTruncationOffset]);

  /** The reader asked for the live end while rows below are not drawn: one pass takes the window
   *  there (render-window.ts `bound.toEnd`), whether it follows the bottom or not. */
  const toLiveEnd = useLeanCallback(() => {
    if (below.current === 0) return;
    endAsked.current += 1;
    setNudge((n) => n + 1);
  }, []);

  /** The box is near the drawn end with rows held below it: one pass draws them. */
  const askBelow = useLeanCallback((el: HTMLElement) => {
    if (below.current === 0 || nudgeAsked.current) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight >= el.clientHeight * WINDOW_EDGE_SCREENS) return;
    nudgeAsked.current = true;
    nearAsked.current += 1;
    setNudge((n) => n + 1);
  }, []);

  /** A new session view: nothing of the last one's window carries over. */
  const reset = useLeanCallback(() => {
    endAnchor.current = null;
    below.current = 0;
    focus.current = null;
    asked.current = null;
    nearSeen.current = nearAsked.current;
    endSeen.current = endAsked.current;
    endTaken.current = false;
  }, []);

  /** This render's rows (what `showRows` indexes). Called during render. */
  const setShown = (rows: ReadonlyArray<SessionHistoryMessage>) => { shown.current = rows; };

  /**
   * The pass's bound, or none when it is not bounded. Called in the pass, which changes nothing
   * here that a second run of the same pass would read: what it did is kept at commit
   * (`useWindowEndCommit`), so a pass React runs twice draws the same window both times.
   */
  const boundFor = (b: BoundArgs): RenderWindowBound | undefined => {
    passNearAt.current = nearAsked.current;
    passEndAt.current = endAsked.current;
    if (!on || !b.bounded) return undefined;
    const box = containerRef.current;
    const { messages } = b;
    // A turn's tool calls draw as one run (or inside its fold), so a stretch of them counts as one
    // row; skipped rows as none. Kept per message list.
    let list = skips.current?.rows === messages && skips.current.skipped === b.resolvedSkips ? skips.current.list : null;
    if (!list) {
      list = mergeStretches(b.resolvedSkips, runStretches(messages.length, (i) => b.runRow(messages[i]!)));
      skips.current = { rows: messages, skipped: b.resolvedSkips, list };
    }
    return {
      // A selection keeps every row it is in: the window may still grow, never drop.
      cap: selectionInside(box) ? Infinity : Math.max(WINDOW_MAX_ROWS, b.turnLimit),
      below: WINDOW_BELOW_ROWS,
      edge: WINDOW_EDGE_ROWS,
      nearEnd: nearAsked.current !== nearSeen.current,
      // Reads the box as the previous pass drew it, so it is read in the pass, before the commit
      // changes the rows (no hook runs between the two); asked only when the end matters. A box
      // whose size changed in a commit the line anchor has not handled yet shows another row at its
      // top: the reader's is the row of the line it puts back (2026-12-20, Chromium, the heavy Home:
      // the exit of full screen and an older page's pass in one frame, the window kept a row the
      // narrow column showed at the full screen's scrollTop and dropped the reader's, 37892 px off).
      focus: () => readerRowIndex(box, messages, focus.current ?? keptFocus(a.keptRow?.() ?? null), domRows.current),
      settled: !boxScrolling.current,
      skipped: list,
      tailLive: b.tailLive,
      keepAbove: b.keepAbove,
      turnStart: (i) => isHistoryUserTurn(messages[i]!),
      toEnd: endAsked.current !== endSeen.current,
    };
  };

  /**
   * The row a jump or a restore moved the window to is on screen: from now on the window keeps the
   * reader's own row (a find step to a match drawn already moves no window). A row drawn inside a
   * run (its calls, the calls split off its words) has no element of its own: the run counts.
   */
  const focusReached = useLeanCallback((el: HTMLElement) => {
    const f = focus.current;
    if (!f) return;
    const drawn = domRows.current;
    const row = focusElement(el, f, drawn, drawn ? drawn.length - below.current : 0);
    if (!row) return;
    const r = row.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (r.bottom > b.top && r.top < b.bottom) focus.current = null;
  }, []);

  /** What the pass did, kept by `useWindowEndCommit`. Called in the pass. */
  const took = (w: RenderWindow, rows: ReadonlyArray<SessionHistoryMessage>, place: ReaderPlace | null): WindowEvents => ({
    rows, fromStart: rows.length - w.start, endAnchor: w.endAnchor, below: rows.length - w.end,
    nearAt: passNearAt.current, endAt: passEndAt.current, place,
    toEnd: !!w.toEnd, cutAbove: !!w.cutAbove, cutWaits: !!w.cutWaits,
  });

  // The box's scrolls and the reader's input, while the experiment is on.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !on) return;
    // The reader's own input: a row a jump or a restore moved the window to is his to leave.
    const input = () => { boxScrolling.current = true; focus.current = null; asked.current = null; };
    const onScroll = () => {
      if (!isAtBottom.current && Date.now() >= ignoreScrollUntil.current) boxScrolling.current = true;
      focusReached(el);
      askBelow(el);
    };
    // End and Cmd/Ctrl+Down go to the live end in one press, as they did before the window had an
    // end: with rows held below, the box's own end is not that end. The keys reach the page, not
    // the box, so the box the reader last touched takes them.
    let touched = false;
    const touch = () => { touched = true; };
    const away = (e: Event) => { if (!el.contains(e.target as Node)) touched = false; };
    const onKey = (e: KeyboardEvent) => {
      if (!touched || below.current === 0) return;
      if (e.key !== 'End' && !((e.metaKey || e.ctrlKey) && e.key === 'ArrowDown')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || t.closest('input, textarea, select, [contenteditable]'))) return;
      onLiveEnd.current();
    };
    const doc = el.ownerDocument;
    const inputs = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
    el.addEventListener('scroll', onScroll, { passive: true });
    for (const e of inputs) el.addEventListener(e, input, { passive: true });
    el.addEventListener('pointerdown', touch, { passive: true });
    el.addEventListener('wheel', touch, { passive: true });
    doc.addEventListener('pointerdown', away, { passive: true, capture: true });
    doc.addEventListener('keydown', onKey, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      for (const e of inputs) el.removeEventListener(e, input);
      el.removeEventListener('pointerdown', touch);
      el.removeEventListener('wheel', touch);
      doc.removeEventListener('pointerdown', away, { capture: true });
      doc.removeEventListener('keydown', onKey);
    };
  }, [a.sessionId, on, containerRef, isAtBottom, ignoreScrollUntil, askBelow, focusReached]);

  return {
    on, nudge, below, focus, endAnchor, domRows, boxScrolling, lastScrollAt: a.lastScrollAt, quietMs: a.quietMs, setNudge, setTruncationOffset, containerRef, ignoreScrollUntil,
    isAtBottom, nudgeAsked, nearSeen, endAsked, endSeen, belowNudgedAt, endTaken,
    showRows, toLiveEnd, askBelow, focusReached, reset, setShown, boundFor, took,
  };
}

export type WindowEnd = ReturnType<typeof useWindowEnd>;

/**
 * What a committed pass did: rows dropped above lower the request to the rows still drawn (what
 * is above them comes back with "Load earlier turns", never by itself under a scroll); a reader
 * taken to the live end is put at its end; a cut above that waited for the box runs once it is
 * still. Runs after the component's own commit-time effects for the window.
 */
export function useWindowEndCommit(end: WindowEnd, events: WindowEvents, onToEnd: () => void): void {
  const {
    domRows, focus, boxScrolling, setTruncationOffset, containerRef, ignoreScrollUntil, lastScrollAt, quietMs, setNudge,
    endAnchor, below, nudgeAsked, nearSeen, endAsked, endSeen, isAtBottom, belowNudgedAt, nudge, focusReached, endTaken,
  } = end;
  useLayoutEffect(() => {
    domRows.current = events.rows;
    endAnchor.current = events.endAnchor;
    below.current = events.below;
    nearSeen.current = events.nearAt;
    endSeen.current = events.endAt;
    nudgeAsked.current = false;
    if (events.cutAbove) setTruncationOffset((t) => Math.min(t, events.fromStart));
    if (events.toEnd && events.cutAbove) endTaken.current = true;
    if (events.toEnd) {
      focus.current = null;
      onToEnd();
      const el = containerRef.current;
      if (el) { el.scrollTop = el.scrollHeight; ignoreScrollUntil.current = Date.now() + 100; }
    }
    // A jump's row drawn on screen already: no scroll of its own will say so.
    const box = containerRef.current;
    if (box && end.on) focusReached(box);
  }, [events]); // eslint-disable-line react-hooks/exhaustive-deps -- once per pass
  // Any path that puts the reader at the live end (a kept place at the bottom, the first open's
  // scroll, the arrow) while rows below are not drawn: one pass takes the window to the tail. Once
  // per nudge, so a pass that cannot follow yet (a jump in flight) asks no second one. After the
  // pass's own rows below are kept, on every commit.
  useLayoutEffect(() => {
    if (!isAtBottom.current || below.current === 0 || belowNudgedAt.current === nudge) return;
    belowNudgedAt.current = nudge + 1;
    endAsked.current += 1;
    setNudge(nudge + 1);
  });
  useEffect(() => {
    if (!events.cutWaits) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const since = Date.now() - lastScrollAt.current;
      if (since < quietMs) { timer = setTimeout(check, quietMs - since); return; }
      boxScrolling.current = false;
      setNudge((n) => n + 1);
    };
    timer = setTimeout(check, quietMs);
    return () => clearTimeout(timer);
  }, [events]); // eslint-disable-line react-hooks/exhaustive-deps -- once per pass
}
