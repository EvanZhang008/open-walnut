/**
 * The session-chat render window (which slice of `messages[]` becomes DOM).
 *
 * It is a TAIL slice that only ever ratchets DOWN (older): once a row is
 * rendered it stays rendered, so message growth can never evict rows from above
 * the reader (inc-1786553756848). The trap this module exists to close: the
 * ratchet used to be a plain INDEX into `messages[]`, but that array's indexing
 * changes under us all the time —
 *
 *   - "Load earlier" backfill PREPENDS rows (every index shifts up),
 *   - a tail-bounded refetch returns the last N while we held N+k (head drop),
 *   - Phase 1 (local streams) and Phase 2 (archive) can hold DIFFERENT-length
 *     windows of the same conversation, so first open re-windows the array
 *     1-2s after it first painted,
 *   - /compact rewrites the transcript and the old head simply vanishes.
 *
 * A numeric ratchet survives none of those: keeping index 131 after the array
 * grew a 239-row head means 269 rows render instead of 30 (measured: 35,505px
 * of content instead of 2,907px, the whole first-open flicker), and re-basing
 * it one render too late means the NEXT array change evicts 240 rows at once
 * under a scrolled-up reader (the teleport class).
 *
 * So the window start is anchored to CONTENT (a msgId + its offset from the
 * start) and re-derived on every pass, during render, before the slice is cut.
 *
 * The one exception is a reader who FOLLOWS the bottom (`follow`): nothing above
 * them is on screen, so once the window holds `slack` rows more than the default
 * tail it is cut back to that tail in one step. Without it a column left open on
 * a live session kept every row it ever drew (2026-11-10: 630 rows and 23,000 DOM
 * nodes after three hours of a busy session, about 40 KB of JS heap a row in the
 * production build and the main thread's layout cost growing with them).
 *
 * The window GROWS upward in steps (`growth`): a pass draws at most `rows` rows
 * above the ones already drawn, unless the reader asked for them (`mustShow`:
 * "Load earlier turns", a jump, an older page). The turn window has no row bound
 * (ten turns of an agent's session can be its whole 400-row tail) and the
 * server's first screen is 40 rows, so the full read landing after it drew some
 * 360 rows in one task: 1.8 s on the Mac app beside the Org page (2026-11-16,
 * task 9bceb9f2), 2.2 s on a 4x slower Chromium. The caller draws the next step
 * after the frame; `held` says how many rows the window still owes.
 *
 * The window has an END too (`bound`): a reader who does not follow the bottom keeps at most
 * `cap` rows. Without it every "Load earlier turns" press added rows for good (2026-12-08: 48
 * presses on a 940-turn session drew 1,880 rows, about 53,000 elements; the page grew 824 to
 * 2,789 MB in the Mac app's WebKit, which keeps its peak after the rows go). Rows far BELOW the
 * reader drop first and come back as the reader scrolls down to them (`edge`, `below`): nothing
 * on screen moves when rows below change. Rows far ABOVE drop only once the box is still
 * (`settled`), since that moves what the reader sees and the caller puts the reader's row back.
 * The end is anchored to content like the start. A reader who follows the bottom while rows
 * below are dropped is taken to the tail (`toEnd`).
 */

export interface RenderWindowAnchor {
  /** msgId of a row at (or just after) the window start. */
  msgId: string;
  /** How many rows AFTER the window start that msgId sat at. */
  offset: number;
}

/** A computed window: `start` is always a real index. */
export interface RenderWindow {
  start: number;
  /** Content anchor for `start`, or null when no row near the start had a msgId. */
  anchor: RenderWindowAnchor | null;
  /** One past the last row drawn: `messages.length` unless `bound` dropped rows below. */
  end: number;
  /** Content anchor for `end`; null when the window runs to the tail (new rows join it). */
  endAnchor: RenderWindowAnchor | null;
  /** The window was cut back to the tail for a reader following the bottom. */
  trimmed?: boolean;
  /** That cut was a jump: rows below were dropped, so the tail is new to the box (scroll to its end). */
  toEnd?: boolean;
  /** `bound` dropped rows above the reader in this pass (the caller lowers its request to match). */
  cutAbove?: boolean;
  /** More rows than `bound.cap` are drawn, and the cut above waits for the box to be still. */
  cutWaits?: boolean;
  /** Rows the window still owes above `start`, held back by `growth`: drawn in a later pass. */
  held: number;
  /** The previous pass's start in this pass's rows (null on a fresh view or when its rows are gone). */
  before: number | null;
}

/** How far one pass may grow the window above the rows already drawn. */
export interface RenderWindowGrowth {
  /** Rows a pass may add above what is drawn. */
  rows: number;
  /** Rows a pass draws when its anchor is gone: a fresh view, a rewritten transcript, a slid
   *  window. A slid window (its newest drawn row still there) keeps as many rows as it drew
   *  (`prev.drawn`), so nothing drawn unmounts; a rewritten one starts again from `first`. */
  first: number;
  /** Rows from the end the reader asked to see: always drawn in this pass. */
  mustShow: number;
}

/** A reader parked at the bottom: the window may drop rows above them. */
export interface RenderWindowFollow {
  /** The default tail (rows) the window is cut back to. */
  tailLimit: number;
  /** Rows past the tail held before a cut, so a cut is rare, not one per new row. */
  slack: number;
  /** Whether every row above `tailStart` is off screen; asked only when a cut is due. */
  canCut?: (tailStart: number) => boolean;
}

/** A reader who does not follow the bottom: the window keeps at most `cap` rows around them. */
export interface RenderWindowBound {
  /** Most rows drawn at once (rows of a skipped stretch count as none). */
  cap: number;
  /** Rows kept below the reader's row when the end is cut or drawn again. */
  below: number;
  /** Fewer drawn rows than this below the reader (and more held): the end is drawn again, at
   *  least this many rows past where it was. */
  edge: number;
  /** The box is near the drawn end on screen (rows taller than the box): draw on below too. */
  nearEnd?: boolean;
  /** The row the reader reads, or the row a jump or a restore goes to; null when unknown. Asked
   *  only when the end matters (rows below dropped, or more rows than `cap`). */
  focus: () => number | null;
  /** The box is still: rows above the reader may drop now (else only past half the cap again,
   *  since dropping them moves the box under a scroll that is still going). */
  settled: boolean;
  /** Stretches that count as no rows, sorted, not overlapping, in this pass's rows: those the
   *  window leaves out (render-skips.ts) and rows drawn inside another (`runStretches`). */
  skipped?: ReadonlyArray<{ start: number; end: number }>;
  /** The live end has rows of a running turn under it (the live turn, its cards, queued words):
   *  within `cap - edge` rows of the reader it stays drawn, and rows far above drop instead. */
  tailLive?: boolean;
  /** Rows above are held on purpose (a question page's head, the review pane's reach back): only
   *  rows below drop. */
  keepAbove?: boolean;
  /** Whether a row starts a turn: cut points move to a turn's start, so a turn is drawn whole at
   *  either end (looked for within a few rows, and only where it draws no more rows). */
  turnStart?: (i: number) => boolean;
  /** The reader asked for the live end (the arrow, End, a send) while rows below are held: this
   *  pass draws the tail, at most `cap` rows of it, whatever is held above. */
  toEnd?: boolean;
}

/** How far a cut point looks for a turn's start. */
const TURN_ALIGN_ROWS = 60;

/** The PREVIOUS pass — may be the fresh-view state (nothing rendered yet). */
export interface RenderWindowState {
  start: number | null;
  anchor: RenderWindowAnchor | null;
  /** Where the previous pass ended: null or absent = at the tail. */
  endAnchor?: RenderWindowAnchor | null;
  /** What the previous pass drew, when the caller kept it: how many rows from the end, and the id
   *  of the newest of them. */
  drawn?: { rows: number; tailId?: string };
}

/** Where a growth step of `rows` from `from` ends, `to` at the furthest: less than half a step left
 *  above goes along, since a step of its own costs one more frame of the page. */
function stepStart(from: number, to: number, rows: number): number {
  const end = from - rows;
  return rows > 0 && end - to < rows / 2 ? to : end;
}

/** How far past the window start we look for a row with a msgId to anchor to.
 *  Small: rows without ids are the exception (synthesized/system rows). */
const ANCHOR_SCAN = 20;

/**
 * Compute the render window start for this pass.
 *
 * @param messages current history array (only `msgId` is read)
 * @param limit    how many trailing messages the window should cover
 *                 (INITIAL_RENDER_LIMIT + truncationOffset)
 * @param prev     the previous pass's state (`{start: null, anchor: null}` on
 *                 a fresh session view)
 * @param follow   the reader follows the bottom (cut back to the tail)
 * @param growth   how far one pass may grow the window upward
 * @param bound    the reader does not follow the bottom: at most `cap` rows around them
 */
export function computeRenderWindow(
  messages: ReadonlyArray<{ msgId?: string }>,
  limit: number,
  prev: RenderWindowState,
  follow?: RenderWindowFollow,
  growth?: RenderWindowGrowth,
  bound?: RenderWindowBound,
): RenderWindow {
  const total = messages.length;
  const natural = Math.max(0, messages.length - limit);

  // Re-base the ratchet onto the row it was actually pinning. Found = the
  // array shifted (prepend/head-drop/window swap) and we follow the content.
  // Not found = those rows are genuinely gone from the data (/compact, window
  // slide); nothing can keep them rendered, so fall back to the tail.
  let ratchet: number | null = prev.start;
  if (prev.anchor) {
    const at = indexOfMsgId(messages, prev.anchor.msgId);
    ratchet = at >= 0 ? Math.max(0, at - prev.anchor.offset) : null;
  }

  const wanted = ratchet === null ? natural : Math.min(natural, ratchet);
  // What is drawn starts at the ratchet; with nothing drawn, the pass draws `first` rows.
  const slid = prev.drawn?.tailId !== undefined && indexOfMsgId(messages, prev.drawn.tailId) >= 0;
  const lowest = ratchet === null
    ? messages.length - Math.max(growth?.first ?? 0, slid ? prev.drawn!.rows : 0)
    : growth ? stepStart(ratchet, wanted, growth.rows) : ratchet;
  let start = growth ? Math.max(wanted, Math.min(lowest, messages.length - growth.mustShow)) : wanted;
  let held = start - wanted;
  // Where the previous pass ended, in these rows (the tail when it ran to the tail or its row is gone).
  const prevEnd = prev.endAnchor ? endAt(messages, prev.endAnchor) : total;
  if (follow) {
    const tail = Math.max(0, messages.length - follow.tailLimit);
    // Rows below were dropped: the tail is not drawn, so the reader is taken there, to the default
    // tail (the rows asked for above it come back with "Load earlier turns").
    if (prevEnd < total) {
      const at = tail;
      return { start: at, anchor: anchorAt(messages, at), end: total, endAnchor: null, trimmed: true, toEnd: true, held: 0, before: ratchet };
    }
    if (tail - start > follow.slack && (follow.canCut?.(tail) ?? true)) return { start: tail, anchor: anchorAt(messages, tail), end: total, endAnchor: null, trimmed: true, held: 0, before: ratchet };
  }
  let end = total;
  let cutAbove = false;
  let waits = false;
  if (bound && total > 0 && bound.toEnd && prevEnd < total) {
    // To the live end in one pass, not a step of `edge` rows a pass; rows above drop past the cap,
    // held on purpose or not (the live end is what was asked for).
    const skipped = bound.skipped ?? [];
    let top = Math.max(start, retreat(total, bound.cap, skipped));
    if (bound.turnStart && top > start) top = turnAt(top, Math.min(total - 1, top + TURN_ALIGN_ROWS), bound.turnStart, 1) ?? top;
    const cut = top > start;
    return {
      start: top, anchor: anchorAt(messages, top), end: total, endAnchor: null, toEnd: true,
      held: cut ? 0 : held, before: ratchet, ...(cut ? { cutAbove: true } : {}),
    };
  }
  if (bound && total > 0) {
    const skipped = bound.skipped ?? [];
    end = prevEnd > start ? prevEnd : total;
    // Where the reader is not known (no box, no row drawn), nothing is cut: a guess could drop
    // the rows they read.
    const at = end < total || drawnRows(start, end, skipped) > bound.cap ? bound.focus() : null;
    if (at !== null) {
      const f = Math.min(total - 1, Math.max(start, at));
      const entryEnd = end;
      // What stays below the reader: `below` rows, or all this pass drew on.
      let keep = advance(f, bound.below, skipped);
      // A running turn's live end within reach of the reader stays drawn.
      if (bound.tailLive && drawnRows(f, total, skipped) <= bound.cap - bound.edge) { end = total; keep = total; }
      // The reader (or a jump) is near the drawn end with rows held below: draw them again.
      if (f >= end || (end < total && (bound.nearEnd || drawnRows(f, end, skipped) < bound.edge))) {
        end = Math.min(total, Math.max(keep, advance(end, bound.edge, skipped)));
        keep = end;
      }
      if (drawnRows(start, end, skipped) > bound.cap) {
        // Rows far below the reader drop first: nothing on screen moves.
        end = Math.min(end, Math.max(advance(start, bound.cap, skipped), keep));
        const over = drawnRows(start, end, skipped) - bound.cap;
        // Then rows far above, once the box is still (or far past the cap). Never the reader's row.
        if (over > 0 && !bound.keepAbove && (bound.settled || over > bound.cap / 2)) {
          let top = Math.min(f, retreat(end, bound.cap, skipped));
          if (bound.turnStart) top = turnAt(top, Math.min(f, top + TURN_ALIGN_ROWS), bound.turnStart, 1) ?? top;
          if (top > start) { start = top; held = 0; cutAbove = true; }
        }
        if (!cutAbove && over > 0 && !bound.keepAbove && !bound.settled) waits = true;
      }
      // A cut end moves back to a turn's start, so the last turn drawn is whole; never back to or
      // above where it was when this pass draws on (a long turn would stop the reader there).
      if (end < total && bound.turnStart) {
        const floor = Math.max(f + 1, end > entryEnd ? entryEnd + 1 : f + 1);
        const back = turnAt(end, Math.max(floor, end - TURN_ALIGN_ROWS), bound.turnStart, -1);
        if (back !== null && back > f) end = back;
      }
    }
  }
  return {
    start, anchor: anchorAt(messages, start), end, endAnchor: end < total ? anchorBefore(messages, end) : null,
    held, before: ratchet, ...(cutAbove ? { cutAbove } : {}), ...(waits ? { cutWaits: true } : {}),
  };
}

/** Rows [start, end) of a pass's rows. */
export type Stretch = { start: number; end: number };

/** The first row from `from` toward `to` (inclusive, `dir` 1 or -1) that starts a turn; null when none. */
function turnAt(from: number, to: number, turnStart: (i: number) => boolean, dir: 1 | -1): number | null {
  for (let i = from; dir > 0 ? i <= to : i >= to; i += dir) if (turnStart(i)) return i;
  return null;
}

/**
 * Rows that draw as one: each stretch of consecutive rows `light` says draw inside one row (a
 * turn's tool calls, drawn as one run or inside the turn's fold), all but its first, for
 * `bound.skipped`. A 100-call turn is then three rows (the question, its steps, the answer), as
 * it is on screen, and "Load earlier turns" on such turns opens what it asked for.
 */
export function runStretches(count: number, light: (i: number) => boolean): Stretch[] {
  const out: Stretch[] = [];
  let i = 0;
  while (i < count) {
    if (!light(i)) { i++; continue; }
    let j = i + 1;
    while (j < count && light(j)) j++;
    if (j - i > 1) out.push({ start: i + 1, end: j });
    i = j;
  }
  return out;
}

/** Two sorted lists of stretches as one sorted list with no overlap (rows in both count once). */
export function mergeStretches(a: ReadonlyArray<Stretch>, b: ReadonlyArray<Stretch>): Stretch[] {
  if (a.length === 0) return b.slice();
  if (b.length === 0) return a.slice();
  const all = [...a, ...b].sort((x, y) => x.start - y.start);
  const out: Stretch[] = [];
  for (const s of all) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/** Rows drawn in [a, b): those not inside a skipped stretch. */
function drawnRows(a: number, b: number, skipped: ReadonlyArray<Stretch>): number {
  let n = Math.max(0, b - a);
  for (const s of skipped) n -= Math.max(0, Math.min(b, s.end) - Math.max(a, s.start));
  return n;
}

/**
 * The index just past `n` drawn rows from `from` (skipped stretches are stepped over). An end that
 * reaches a skipped stretch takes all of it: the stretch is the rest of a run whose first row is
 * the last one counted (a run cut after its first call drew a one-step fold with no answer).
 */
function advance(from: number, n: number, skipped: ReadonlyArray<Stretch>): number {
  let i = from;
  let left = n;
  for (const s of skipped) {
    if (s.end <= i) continue;
    const gap = s.start - i;
    if (gap > left) break;
    if (gap > 0) left -= gap;
    i = s.end;
  }
  return i + left;
}

/** The index `n` drawn rows before `to` (skipped stretches are stepped over). */
function retreat(to: number, n: number, skipped: ReadonlyArray<Stretch>): number {
  let i = to;
  let left = n;
  for (let k = skipped.length - 1; k >= 0; k--) {
    const s = skipped[k]!;
    if (s.start >= i) continue;
    const gap = i - s.end;
    if (gap >= left) break;
    if (gap > 0) left -= gap;
    i = s.start;
  }
  return Math.max(0, i - left);
}

/** The end an anchor names in these rows; the tail when its row is gone. */
function endAt(messages: ReadonlyArray<{ msgId?: string }>, anchor: RenderWindowAnchor): number {
  const at = indexOfMsgId(messages, anchor.msgId);
  return at >= 0 ? Math.min(messages.length, at + anchor.offset + 1) : messages.length;
}

/** An anchor for an end: a row at (or just before) `end - 1`, and how far before it sits. */
function anchorBefore(messages: ReadonlyArray<{ msgId?: string }>, end: number): RenderWindowAnchor | null {
  const stop = Math.max(0, end - ANCHOR_SCAN);
  for (let i = end - 1; i >= stop; i--) {
    const msgId = messages[i].msgId;
    if (msgId) return { msgId, offset: end - 1 - i };
  }
  return null;
}

function indexOfMsgId(messages: ReadonlyArray<{ msgId?: string }>, msgId: string): number {
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].msgId === msgId) return i;
  }
  return -1;
}

function anchorAt(
  messages: ReadonlyArray<{ msgId?: string }>,
  start: number,
): RenderWindowAnchor | null {
  const end = Math.min(messages.length, start + ANCHOR_SCAN);
  for (let i = start; i < end; i++) {
    const msgId = messages[i].msgId;
    if (msgId) return { msgId, offset: i - start };
  }
  return null;
}
