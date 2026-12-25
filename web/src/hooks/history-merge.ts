/**
 * planDeltaMerge — THE single copy of "fold a history delta response into what
 * the client already holds".
 *
 * Two mirrors used to implement this independently: useSessionHistory's delta
 * branch and session-cache's deltaRefreshHistory. They had already drifted —
 * the hook gained the identity-overlap guard (the one that actually bites) and
 * revision application, while the cache path still had only the length check
 * that proved WORTHLESS in production (tautologically satisfied while a whale
 * session's sliding window dropped the newest messages for two days with zero
 * mismatch logs — inc-1785993576822). One drifted mirror is exactly how this
 * bug family survives fixes, so the fold is now a pure function both callers
 * share. The chat lab (tests/web/chat-lab/) replays production traces through
 * THIS function — not a reimplementation — so a lab pass means the shipped
 * merge logic is what was proven.
 *
 * Outcomes:
 *  · merged     — adopt `messages` (revisions folded in, delta appended)
 *  · unchanged  — nothing new and no revision applied (skip the re-render)
 *  · rebuild    — the delta cannot be applied losslessly; the caller must
 *                 re-fetch the FULL history. Every ambiguous case lands here:
 *                 re-sending history costs bandwidth, dropping a message costs
 *                 the user their conversation.
 */

import type { SessionHistoryMessage } from '@/types/session';
import type { HistoryFileStart } from '@/api/sessions';
import { applyRevisedMessages } from './history-anchor';
import { appendAcrossGap, gapIndex, liveGaps, type HistoryGap } from './history-gap';
import { isSameSend, withoutHeldSends } from '../../../src/core/history-same-send';
import { applyRowLines, type RowLine } from '../../../src/core/org/row-lines';

export interface DeltaResultLike {
  messages: SessionHistoryMessage[];
  /** Fresh copies of prefix rows the client re-asked for (unsettled loop). */
  revisedMessages?: SessionHistoryMessage[];
  /** The thread lines of held rows (reply_turn_threads, src/core/org/row-lines.ts): folded in by msgId. */
  rowLines?: RowLine[];
  /** The first held row whose turn the delta placed whole: from it on, a row no line names has no `wrote`. */
  rowLinesFrom?: string;
  cursor?: number;
}

export type DeltaMergeOutcome =
  | { kind: 'unchanged'; cursor: number }
  | { kind: 'merged'; messages: SessionHistoryMessage[]; cursor: number }
  | { kind: 'rebuild'; reason: string };

export function planDeltaMerge(
  base: readonly SessionHistoryMessage[],
  result: DeltaResultLike,
  currentCursor: number,
  opts?: {
    /** Messages hidden BEFORE base[0] (lazy tail load: base is the last N of a
     *  longer history, cursor space counts them all). The length guard compares
     *  `merged.length + baseOffset` against the cursor. MUST be tracked
     *  explicitly at adoption time — deriving it here as `cursor - base.length`
     *  would make the guard tautological, which is exactly how the sliding-
     *  window bug stayed invisible (inc-1785993576822). */
    baseOffset?: number;
  },
): DeltaMergeOutcome {
  const baseOffset = opts?.baseOffset ?? 0;
  // Revised prefix rows replace BY IDENTITY first, so the append below builds
  // on the corrected array (a late bgTaskFinished / tool result — the frozen-
  // prefix bug, inc-1785965937858).
  // Then the held rows' thread lines (a reply whose turn's write came in another read).
  const withRevisions = applyRowLines(applyRevisedMessages(base, result.revisedMessages) as SessionHistoryMessage[], result.rowLines, result.rowLinesFrom) as SessionHistoryMessage[];
  const revisedApplied = withRevisions !== base;

  if (result.messages.length === 0) {
    // Empty delta = nothing new yet (archive lagging). Cursor still advances —
    // and a revision-only response must still be adopted, or the corrected row
    // is dropped exactly where the fix matters.
    const cursor = result.cursor ?? currentCursor;
    return revisedApplied
      ? { kind: 'merged', messages: withRevisions, cursor }
      : { kind: 'unchanged', cursor };
  }

  const merged = [...withRevisions, ...result.messages];

  // Consistency guards against duplication/loss. Two independent checks,
  // because the length check alone proved WORTHLESS in production:
  //
  //  (a) IDENTITY OVERLAP — any delta message whose msgId we ALREADY hold means
  //      the split point was wrong. Appending would render that message twice
  //      ("compact still shows old messages below"). This is the check that
  //      actually bites: it compares content identity, not counts.
  //  (b) length vs cursor — kept, but understand its limit: cursor is derived
  //      from the same `since` we sent, so it fires only when our own cursor
  //      drifted from our own array. It is structurally BLIND to a server-side
  //      index shift (inc-1785993576822). Do not treat a silent guard as a
  //      healthy one.
  const baseIds = new Set<string>();
  for (const m of withRevisions) if (m.msgId) baseIds.add(m.msgId);
  const overlap = result.messages.find(m => m.msgId && baseIds.has(m.msgId));
  if (overlap) return { kind: 'rebuild', reason: `overlap:${overlap.msgId}` };

  const expected = result.cursor ?? (merged.length + baseOffset);
  if (result.cursor != null && merged.length + baseOffset !== expected) {
    return { kind: 'rebuild', reason: `length:${merged.length}+${baseOffset}!=${expected}` };
  }

  return { kind: 'merged', messages: merged, cursor: result.cursor ?? (merged.length + baseOffset) };
}

// ── Older pages of a windowed transcript ─────────────────────────────────────
// A transcript past the full read's byte ceiling is served as a sliding tail
// (`windowed`), and its older part is paged in on request. Those pages live in
// the same array as the tail, so two rules keep the array honest: a fresh tail
// REPLACES the server's window but must not throw away pages the reader already
// loaded above it, and pages only join the array where the two provably touch.

type RowIdentity = { msgId?: string; timestamp?: string; role?: string; text?: string };

/** One parsed row's identity. A message split across the seam of two windows
 *  shares its msgId but not its timestamp, so the pair tells the halves apart. */
function rowKey(m: RowIdentity): string | undefined {
  return m.msgId ? `${m.msgId}|${m.timestamp ?? ''}|${m.role ?? ''}` : undefined;
}

/**
 * Keep what the reader loaded ABOVE a fresh windowed tail. The first incoming row that is
 * also held marks where the two touch: the held rows before it are the tail's true
 * predecessors and stay. No incoming row held (the window slid past everything held, or
 * history was rewritten) means the gap is unknown and the tail stands alone, which only
 * costs a click on "Load earlier".
 *
 * The match is not only the head (2026-11-17: an open of a 49 MB session showed 207 rows, its
 * full read answered a 126-row window and the 81 rows above it vanished). A message the
 * window's start cuts through is parsed from its later lines only, so the tail's head row
 * carries another timestamp than the held one: its key is held nowhere. Rows of the tail
 * before the first match are those halves; held rows of the same messages just above the
 * match give way to them, so nothing shows twice.
 */
export function stitchHeldOlder<T extends RowIdentity>(held: readonly T[], incoming: readonly T[]): T[] {
  if (held.length === 0 || incoming.length === 0) return incoming as T[];
  const heldAt = new Map<string, number>();
  held.forEach((m, i) => { const k = rowKey(m); if (k && !heldAt.has(k)) heldAt.set(k, i); });
  for (let j = 0; j < incoming.length; j++) {
    const k = rowKey(incoming[j]);
    const at = k ? heldAt.get(k) : undefined;
    if (at === undefined) continue;
    const head = incoming.slice(0, j);
    const headIds = new Set(head.map((m) => m.msgId).filter((id): id is string => !!id));
    let cut = at;
    // A send taken at the window's first line is named by its take's time there: the same send.
    while (cut > 0 && (headIds.has(held[cut - 1].msgId ?? '') || head.some((m) => isSameSend(m, held[cut - 1])))) cut--;
    return cut > 0 ? [...held.slice(0, cut), ...incoming] : incoming as T[];
  }
  return incoming as T[];
}

export function mergeHistoryBackfill<T extends RowIdentity>(held: readonly T[], incoming: T[]): T[] {
  const head = held[0] && rowKey(held[0]);
  const seam = head ? incoming.findIndex(m => rowKey(m) === head) : -1;
  if (seam < 0) return held as T[];
  const heldByKey = new Map(held.flatMap(m => { const key = rowKey(m); return key ? [[key, m] as const] : []; }));
  const merged = incoming.map(m => heldByKey.get(rowKey(m) ?? '') ?? m);
  const lastKey = incoming.at(-1) && rowKey(incoming.at(-1)!);
  const lastAt = lastKey ? held.findIndex(m => rowKey(m) === lastKey) : -1;
  return lastAt >= 0 ? [...merged, ...held.slice(lastAt + 1)] : merged;
}

/** Add one older page above what is held. Rows already held are skipped, so a
 *  page fetched twice cannot double a row, and so is a send the held rows hold where it
 *  was taken while the page has only its enqueue (history-same-send.ts). */
export function prependOlderPage<T extends RowIdentity>(held: readonly T[], page: readonly T[]): T[] {
  const have = new Set<string>();
  for (const m of held) { const k = rowKey(m); if (k) have.add(k); }
  const fresh = withoutHeldSends(page.filter((m) => { const k = rowKey(m); return !k || !have.has(k); }), held);
  return fresh.length === 0 ? held as T[] : [...fresh, ...held];
}

/**
 * Where the rows held begin in the transcript file: an older page's `windowStart`, bound to the
 * oldest stamped row held once that page is in (`key`). Sent with the next older page, it lets the
 * server read only the bytes before it, which no write changes, so a host need not be asked for them
 * again (2026-12-11). Bound to a row, it is dropped the moment the rows held begin elsewhere: a fresh
 * open, a rebuild, another session.
 */
export interface HeldFileStart { key: string; start: HistoryFileStart }

/** The oldest stamped row held: the row an older page is asked before. */
function oldestStamped<T extends RowIdentity>(rows: readonly T[]): T | undefined {
  return rows.find((m) => m.timestamp);
}

/** The start to send with the next older page: only while the oldest stamped row held is the one it is bound to. */
export function heldStartFor(held: readonly RowIdentity[], bound: HeldFileStart | null): HeldFileStart['start'] | undefined {
  if (!bound) return undefined;
  const head = oldestStamped(held);
  return head && rowKey(head) === bound.key ? bound.start : undefined;
}

/**
 * Bind an older page's `windowStart` to the rows held once it is in (prependOlderPage). None when the
 * page has none (cut by time, an older server), or when the oldest stamped row held is not the page's
 * own oldest one: its rows did not all land at the top, so what the start says is not what is held.
 */
export function bindHeldStart<T extends RowIdentity>(merged: readonly T[], page: { messages: readonly T[]; windowStart?: HeldFileStart['start'] }): HeldFileStart | null {
  if (!page.windowStart) return null;
  const head = oldestStamped(merged);
  const key = head && rowKey(head);
  if (!key) return null;
  const own = oldestStamped(page.messages);
  if (own && rowKey(own) !== key) return null;
  return { key, start: page.windowStart };
}

/**
 * The fork's source whose transcript holds what is above the rows held (an answer's `olderFrom`,
 * api/sessions.ts), bound to the oldest stamped row held as a HeldFileStart is: the next older page
 * is asked of it only while that row is still the oldest held. Rows that begin elsewhere (a fresh
 * open, a rebuild, a page of another transcript) are asked of the session's own transcript again,
 * and its answer names the source anew.
 */
export interface HeldOlderSource { key: string; from: string }

/** The source to ask the next older page of, while the oldest stamped row held is the one it is bound to. */
export function olderSourceFor(held: readonly RowIdentity[], bound: HeldOlderSource | null): string | undefined {
  if (!bound) return undefined;
  const head = oldestStamped(held);
  return head && rowKey(head) === bound.key ? bound.from : undefined;
}

/**
 * Bind an answer's `olderFrom` to the rows held once it is in (a full list, or an older page put
 * above them). None when it names no source, or when the oldest stamped row held is not the
 * answer's own oldest one: what it says of its first row is then not said of the rows held.
 */
export function bindOlderSource<T extends RowIdentity>(merged: readonly T[], answer: { messages: readonly T[]; olderFrom?: string }): HeldOlderSource | null {
  if (!answer.olderFrom) return null;
  const head = oldestStamped(merged);
  const key = head && rowKey(head);
  if (!key) return null;
  const own = oldestStamped(answer.messages);
  if (own && rowKey(own) !== key) return null;
  return { key, from: answer.olderFrom };
}

/**
 * How many messages the source holds, from a payload's own numbers: its `cursor`
 * (the count the next delta extends) when it has one, else its `total`. Phase 1
 * (the streams read) carries only `total` on the Mac, where nothing changes; a
 * host replica's copy answers both reads with its own `cursor`, so the older-
 * messages hint counts what the copy can serve, not rows only the Mac can page.
 */
export function sourceCountOf(result: { cursor?: number; total?: number }): number | undefined {
  return result.cursor ?? result.total;
}

/**
 * Fold a FULL payload into the array the client will hold. A non-windowed payload
 * is the whole answer. A windowed one is only the server's tail, so the older
 * pages already loaded stay above it, and the cursor (a count of the array the
 * client holds, which the next anchored delta extends) grows by their length.
 * `kept` is how many older rows stayed above the tail.
 *
 * `acrossGap`: a window that shares no row with what is held but is provably
 * later (one turn outgrew what the server can reach back through) goes AFTER the
 * held rows with a gap between them, instead of replacing them (history-gap.ts).
 * Off for a held array that is not the transcript's own parse (the streams file
 * of Phase 1). `gaps` are the gaps already in `held`; the result says which
 * survive: none in a complete payload, and none inside the contiguous window.
 */
/**
 * A payload's fork boundary in the array the client holds after a fold. The server counts it
 * from the payload's first row; a fold that kept `kept` older rows above the payload (a windowed
 * payload over held rows: Phase 1's view, cached rows, earlier pages) moves it down by them.
 * Every boundary the hook stores goes through here (tests/web/history-fork-boundary-shift.test.ts).
 */
export function shiftedForkBoundary(boundary: number | undefined, kept: number): number | undefined {
  return boundary == null ? undefined : boundary + Math.max(0, kept);
}

/**
 * Whether held rows may stay above a windowed payload. Not when the payload begins where the fork
 * does (`earlierInSource` given, true or false). A payload that says where the fork begins brings,
 * above that place, what the fork inherited (rows of its source, and the fork's copy of them), and
 * the held rows stay above it only when they agree with it on that place:
 *   - a held list that says no such place is the fork's own rows as its transcript holds them (the
 *     lines it queued first, then its copy), as a first screen and a list kept from 2026-12-24
 *     are: its top is not above the payload's;
 *   - one that holds a row the payload shows as inherited at or below its own place put the
 *     fork's start further up: what it holds above is another stretch of the source, which can be
 *     what the source wrote after the fork (a list kept from before 2026-12-24);
 *   - and one that holds none of those rows holds another stretch of the source too.
 */
function mayStayAbove(
  held: readonly RowIdentity[],
  result: { messages: readonly RowIdentity[]; forkBoundaryIndex?: number; earlierInSource?: boolean },
  heldBoundary: number | undefined,
): boolean {
  if (result.earlierInSource !== undefined) return false;
  if (!result.forkBoundaryIndex) return true;
  if (heldBoundary == null) return false;
  const heldAt = new Map<string, number>();
  held.forEach((m, i) => { const k = rowKey(m); if (k) heldAt.set(k, i); });
  let shared = false;
  for (const m of result.messages.slice(0, result.forkBoundaryIndex)) {
    const k = rowKey(m);
    const at = k ? heldAt.get(k) : undefined;
    if (at === undefined) continue;
    if (at >= heldBoundary) return false;
    shared = true;
  }
  return shared;
}

export function foldFullPayload<T extends RowIdentity>(
  held: readonly T[],
  result: { messages: T[]; cursor?: number; windowed?: boolean; forkBoundaryIndex?: number; earlierInSource?: boolean },
  /** `heldBoundary`: where the fork begins in `held` (the boundary stored with it), when it says. */
  opts?: { acrossGap?: boolean; gaps?: readonly HistoryGap[]; heldBoundary?: number },
): { messages: T[]; cursor: number; kept: number; gaps: HistoryGap[] } {
  const cursor = result.cursor ?? result.messages.length;
  if (!result.windowed || !mayStayAbove(held, result, opts?.heldBoundary)) return { messages: result.messages, cursor, kept: 0, gaps: [] };
  const messages = stitchHeldOlder(held, result.messages);
  const kept = messages.length - result.messages.length;
  if (kept > 0) {
    // A gap at or above the window's head is still open; one inside it is not.
    const gaps = liveGaps(messages, opts?.gaps).filter((g) => gapIndex(messages, g) <= kept);
    return { messages, cursor: cursor + kept, kept, gaps };
  }
  const across = opts?.acrossGap ? appendAcrossGap(held, result.messages) : null;
  if (across) {
    return {
      messages: across.messages,
      cursor: cursor + held.length,
      kept: held.length,
      gaps: [...liveGaps(held, opts?.gaps), across.gap],
    };
  }
  return { messages, cursor, kept: 0, gaps: [] };
}

/**
 * A cached copy is behind the server's screen when the screen's newest row is not in it. The
 * open then shows the screen, not the copy (2026-11-17: an IndexedDB copy 5 h old won the race at
 * 77 ms; its last 75 rows were machine turns folded out of sight, so the chat showed nothing for
 * 5.8 s while the click's own screen, answered in 5 ms, went unused).
 */
export function cacheBehindScreen(cached: readonly RowIdentity[], screen: readonly RowIdentity[]): boolean {
  const newest = [...screen].reverse().find((m) => m.msgId)?.msgId;
  return !!newest && !cached.some((m) => m.msgId === newest);
}

/**
 * Whether rows the server sent while their host is still asked (a loading answer, a degraded
 * payload) may replace what is shown: more rows than the screen has, and not behind any of
 * `screens` (Phase 1's rows, which React may not have committed yet, and the committed ones).
 * More rows do not make a copy newer: after a server restart the copy is the one on disk, up to
 * 30 minutes old, and the screen can hold a turn streamed since (2026-12-12 review: the newest
 * turn left the screen until the host answered).
 */
export function copyBeatsScreen(rows: readonly RowIdentity[], shownCount: number, ...screens: ReadonlyArray<readonly RowIdentity[]>): boolean {
  return rows.length > shownCount && !screens.some((screen) => cacheBehindScreen(rows, screen));
}

/**
 * Whether the rows held above a fork boundary must not stay above a fresh payload. A windowed
 * fork's payload is its own window alone (the server's fork-prefix.ts); held rows above a boundary
 * that did not come from paging to the fork's start are an older server's [ancestors][window]
 * answer, months missing between the two (2026-11-17), so the payload replaces them.
 *
 * It never answers true today: the page's reader of a full answer (api/sessions.ts) drops
 * `forkedFromSessionId`. Do not bring it back by passing that field on. After a server restart the
 * first open of a fork past 4 MB is a window read, and this rule would then take away the upper part
 * that the page holds rightly.
 */
export function heldForkPrefixIsStale(
  result: { windowed?: boolean; forkedFromSessionId?: string; forkBoundaryIndex?: number },
  heldBoundary: number | undefined, pagedToForkStart: boolean,
): boolean {
  return !!result.windowed && !!result.forkedFromSessionId && result.forkBoundaryIndex == null
    && heldBoundary != null && !pagedToForkStart;
}

/**
 * The fork boundary after a fold: the payload's own, moved down by the rows kept above it; with
 * none in the payload, the held one when it sits among those kept rows (a paged-in fork start
 * survives the next refresh).
 */
export function boundaryAfterFold(payloadBoundary: number | undefined, kept: number, heldBoundary: number | undefined): number | undefined {
  if (payloadBoundary != null) return shiftedForkBoundary(payloadBoundary, kept);
  return heldBoundary != null && heldBoundary < kept ? heldBoundary : undefined;
}

/**
 * The fork boundary after a delta, in the `rows` held once it is in. A delta's own boundary counts
 * the server's WHOLE list, while rows can be left out above the held ones (a lazy tail) or older
 * pages held above the server's window; the two lists end on the same row, so it is counted from
 * there. A fork that starts above the held rows has none in them. A delta that says nothing leaves
 * the held one: rows are only added below it.
 */
export function boundaryAfterDelta(
  result: { forkBoundaryIndex?: number; total?: number; cursor?: number }, rows: number, heldBoundary: number | undefined,
): number | undefined {
  if (result.forkBoundaryIndex == null) return heldBoundary;
  const at = result.forkBoundaryIndex - ((result.total ?? result.cursor ?? rows) - rows);
  return at >= 0 ? at : undefined;
}

/**
 * `earlierInSource` (api/sessions.ts) after a fold. It is said of the first row held: an earlier
 * part lies above it, in a source that cannot be read from here. The payload's own when it gives
 * one (`false` clears a held `true`), else the held one while the held top rows stayed above the
 * payload. What is held is true only when the line is to be shown.
 */
export function earlierAfterFold(result: { earlierInSource?: boolean }, kept: number, held: boolean): boolean {
  return result.earlierInSource ?? (held && kept > 0);
}

/** `earlierInSource` after a delta: what it says of the fork's start, else the held one (rows are only added below). */
export function earlierAfterDelta(result: { earlierInSource?: boolean }, held: boolean): boolean {
  return result.earlierInSource ?? held;
}

/**
 * The conversation's first message after an answer: the answer's own, else the one held (a delta
 * and a degraded answer carry none). A fork's full answer always says it, an empty text when it
 * has none to say (its earlier part is in its source or on an older page, or it inherited no
 * row): the answer's word is taken, so the empty text replaces one kept from before, draws no
 * card, and is no reason to look for a first message among the rows held. None when the answer
 * says the fork's earlier part is in its source: no row held is the conversation's first then.
 */
export function initialTextAfter(result: { initialUserText?: string; earlierInSource?: boolean }, held: string | undefined): string | undefined {
  return result.earlierInSource === true ? undefined : (result.initialUserText ?? held);
}

/**
 * `earlierInSource` after an older page. What the page says of its own first row, now the first
 * held (a page that reached the start of a transcript whose source cannot be read at the fork
 * point); a page that says nothing and put `added` rows on top ends a held one, which was said of
 * the row that is no longer first.
 */
export function earlierAfterOlderPage(page: { earlierInSource?: boolean }, held: boolean, added: number): boolean {
  return page.earlierInSource ?? (held && added === 0);
}

/** A fork's rows as a reader holds them, and what only an answer which read the fork's sources says beside them. */
export interface HeldForkAnswer { messages?: readonly RowIdentity[]; forkBoundaryIndex?: number; earlierInSource?: boolean; initialUserText?: string }

/**
 * Whether what a reader holds came from an answer that read the fork's sources. Such an answer
 * says where the fork begins among its rows, or that its earlier part is in its source, or names
 * the conversation's first message. One that could not read them (`earlierNotReadable`,
 * api/sessions.ts) says none of the three, and neither does a fork's first screen.
 */
export function holdsSourcesRead(held: HeldForkAnswer): boolean {
  return (held.forkBoundaryIndex ?? 0) > 0 || !!held.earlierInSource || !!held.initialUserText;
}

/** A full history answer as keptOverUnreadSources reads it. */
type FullAnswer = {
  messages: RowIdentity[]; stale?: boolean; staleReason?: string; earlierNotReadable?: string;
  windowed?: boolean; cursor?: number; forkBoundaryIndex?: number; earlierInSource?: boolean; initialUserText?: string;
};

/**
 * A full answer whose fork's sources could not be read now is the fork's own rows alone. A reader
 * that holds an answer which read them keeps what it holds above the last row of the answer it
 * holds too, and takes the answer from that row on: the answer becomes a later stretch of the
 * list (`windowed`), which every reader of a full answer lays below the rows it holds
 * (foldFullPayload), the fork's place and its first message as held. So the fork's new turns show
 * while its sources are away, and what it inherited stays on screen. A row held below that one
 * goes: the fork took it back, or it is a line the fork queued above its copy, which the server's
 * join showed below the copy until it was delivered, and the answer brings as the message it became.
 *   - No row of the answer is held (a fork that ran no turn has none; one whose first send still
 *     waits has that line alone): a reader that holds where the fork begins keeps what it holds
 *     above that place, and the answer, when it is the fork's whole part, is that part below it.
 *   - A reader told that the fork's earlier part is in its source, and holding nothing inherited,
 *     holds the fork's own rows as this answer does: it takes them, and keeps that line.
 *   - An answer that shares no row with a reader which holds no such place, or that brings only
 *     the end of the fork's part (a tail slice: what lies between is not known), stands as it is:
 *     the fork's rows under the line that says why nothing earlier is there, asked again by itself.
 *   - A read that failed, the reader's rows as they are: an answer with no row for a reader that
 *     holds no place where the fork begins, and any for the reader that takes it for the whole
 *     list (`whole`: "Load earlier" of a lazy tail).
 * A reader that holds no such answer takes the rows as they are, under that line.
 * 2026-12-24: such an answer replaced the rows held, so an open fork lost what it inherited and
 * its divider while its source's host was away. The first rule against that kept the rows held
 * and took nothing: a fork showed no new turn until its sources could be read again. The second
 * let the answer stand when the two shared no row: a fork that had not run yet answers no row, so
 * what it inherited left the screen and the copy kept, until its source could be read again.
 */
export function keptOverUnreadSources<R extends FullAnswer>(result: R, held: HeldForkAnswer | undefined, whole = false): R {
  if (!result.earlierNotReadable || result.stale || !held || !holdsSourcesRead(held)) return result;
  const failed = { ...result, messages: [], stale: true, staleReason: result.earlierNotReadable, earlierNotReadable: undefined };
  if (whole) return failed;
  // Of the fork's sources the answer knows nothing: what the reader holds of them stands.
  const asHeld = { initialUserText: undefined, earlierNotReadable: undefined };
  const boundary = held.forkBoundaryIndex;
  const rows = held.messages ?? [];
  const inherits = boundary != null && boundary > 0 && boundary <= rows.length;
  if (held.earlierInSource && !inherits) return { ...result, ...asHeld, earlierInSource: true };
  const heldAt = new Map<string, number>();
  rows.forEach((m, i) => { const k = rowKey(m); if (k && !heldAt.has(k)) heldAt.set(k, i); });
  const placeOf = (m: RowIdentity): number => { const k = rowKey(m); return (k ? heldAt.get(k) : undefined) ?? -1; };
  let from = result.messages.length - 1;
  while (from >= 0 && placeOf(result.messages[from]!) < 0) from--;
  // The stretch the reader takes, and where its first row is held: the last row both hold, else
  // the last row held above the fork's place, with the whole answer below it.
  let at = from >= 0 ? placeOf(result.messages[from]!) : -1;
  let stretch = from >= 0 ? result.messages.slice(from) : [];
  if (from < 0) {
    const top = inherits ? boundary! - 1 : -1;
    // The fork's whole part, not the end of it (a tail slice counts more rows than it brings).
    const complete = !result.windowed && (result.cursor ?? result.messages.length) <= result.messages.length;
    if (top < 0 || !complete || !rowKey(rows[top]!)) return result.messages.length > 0 ? result : failed;
    at = top;
    stretch = [rows[top]!, ...result.messages];
  }
  return {
    ...result, ...asHeld,
    messages: stretch,
    windowed: true,
    cursor: undefined,
    // The fork's place: the held one while it is above the stretch's first row (boundaryAfterFold
    // keeps it), else counted from that row: the row itself, or the one after it when it is the
    // last row the fork inherited.
    forkBoundaryIndex: boundary == null || boundary < at ? undefined : boundary === at ? 0 : 1,
    // Said of the first row held, which stays the first when the stretch begins with it. Further
    // down it is left unsaid: the rows kept above the stretch keep it (earlierAfterFold).
    earlierInSource: held.earlierInSource && at === 0 ? true : undefined,
  };
}
