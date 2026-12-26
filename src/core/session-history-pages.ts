/**
 * Older history of a JSONL too large for the full read, in bounded windows.
 *
 * The full read refuses a file past DaemonFileReader's byte ceiling (32 MB) and
 * serves the 4 MB tail instead, so a long session's history began wherever that
 * tail did: a phone paging back with `before=` got an empty page and nothing
 * older could ever be read (measured: a 61 MB session's tail held 95 messages).
 * Here the file is read in 4 MB windows aligned to absolute byte offsets, so
 * window k is the same bytes however much the file grows after it, and each
 * window's first timestamp is remembered: the next page jumps straight to the
 * window it needs.
 */
import { settledRows } from './history-parse.js';
import { readSessionHistoryRange, type HistoryWindowStart, type SessionHistoryMessage } from './session-history.js';
import { rowPlace } from './transcript-row-place.js';
import { countForPage, runWithPageProbe } from './hosts/read-progress.js';
import { lastWordRow, spanEndsInAnswer } from '../lib/turn-end-marker.js';
import { EDGE_ROWS } from './sessions/turn-end-transcript.js';
import { sameStreamEpoch } from '../providers/stream-epoch-core.js';
import { olderNotHeld } from './history-same-send.js';
import { heldGatheringOf } from './sessions/history-held-proof.js';

export const WINDOW_BYTES = 4 * 1024 * 1024;
/** Most windows one page reads, so a tap costs at most this many bounded reads. */
const MAX_WINDOWS_PER_PAGE = 4;
/**
 * A page that holds a row reads no window expected to end past this: under the
 * transcript route's 5 s deadline with room for a window slower than the last.
 * 2026-11-16: with the check made only after each read, a `visible=200` page of a
 * 49 MB session went on into another window over the tunnel and missed the deadline.
 */
const PAGE_READ_BUDGET_MS = 3_000;
/** What a window's first timestamp is read from: a head, far less than the window. */
const HEAD_BYTES = 64 * 1024;
const MAX_INDEXED_SESSIONS = 50;
/**
 * Largest file an older page reads whole, on any host: about 3 s over the tunnel, and on this machine
 * what one page may parse. Until 2026-12-22 a local file was read whole up to the byte ceiling: the parse
 * cache holds only a few such files, so a script paging 176 sessions back (1,054 older pages in three
 * minutes) parsed whole files page after page, and the server reached 6.7 GB with 3.1 GB live at 16:41Z,
 * though only two builds ran at once (transcript-build-slots.ts).
 */
const FULL_READ_MAX_BYTES = 8 * 1024 * 1024;

interface WindowIndex {
  /** File incarnation the offsets belong to; a different one starts over. */
  epoch?: string;
  /** Window number → earliest timestamp of a message starting in it (null = none). */
  firstTs: Map<number, string | null>;
  /**
   * A held row (its msgId and stamp) → the window a page found it in. Its bytes never move in this
   * incarnation, so the next page before it starts there, with no search by stamp: a search planned
   * from a larger file reads the heads of other windows (2026-12-12: a first older page after a 70 s
   * pause read 6 windows where it had read 4, three over the host link).
   */
  placed: Map<string, number>;
}
/** Most held rows whose window one session's index keeps. */
const MAX_PLACED_ROWS = 64;
const placedKey = (id: string, before: string): string => `${id}\u0000${before}`;
function notePlaced(idx: WindowIndex, id: string, before: string, n: number): void {
  const key = placedKey(id, before);
  idx.placed.delete(key);
  idx.placed.set(key, n);
  if (idx.placed.size > MAX_PLACED_ROWS) idx.placed.delete(idx.placed.keys().next().value!);
}

const indexes = new Map<string, WindowIndex>();

function indexFor(key: string, epoch: string | undefined): WindowIndex {
  let idx = indexes.get(key);
  if (!idx || !sameStreamEpoch(idx.epoch, epoch)) {
    idx = { epoch, firstTs: new Map(), placed: new Map() };
    indexes.set(key, idx);
    if (indexes.size > MAX_INDEXED_SESSIONS) {
      const oldest = indexes.keys().next().value;
      if (oldest !== undefined) indexes.delete(oldest);
    }
  }
  return idx;
}

/**
 * How an older page of this session's file is read: 'full' (one full read, kept
 * by the parse cache), 'windows' (bounded windows, the full read as a fallback),
 * or 'windows-only' (past DaemonFileReader's byte ceiling, the full read would
 * only serve the tail again). 'full' when it cannot tell.
 *
 * A file past FULL_READ_MAX_BYTES pages in windows too. On another host the full
 * read is the whole file over the tunnel, about 10 s for the 25 MB one of
 * 2026-11-16, so its first page missed the route's 5 s deadline every time; on
 * this one it parses the whole file for one page.
 */
export async function olderPageRead(
  sessionId: string, cwd: string | undefined, host: string | undefined,
  /** `windowsOver`: a file larger than this pages in windows too (a reader that needs only part of a page: `want.reach`). */
  opts?: { windowsOver?: number },
): Promise<'full' | 'windows' | 'windows-only'> {
  const probe = await readSessionHistoryRange(sessionId, cwd, host, 0, 0).catch(() => null);
  if (!probe) return 'full';
  const { DaemonFileReader } = await import('./daemon-file-reader.js');
  const how = olderPageReadFor(probe.fileSize, DaemonFileReader.maxReadBytes());
  return how === 'full' && opts?.windowsOver !== undefined && probe.fileSize > opts.windowsOver ? 'windows' : how;
}

/**
 * Whether `messages` (oldest first) hold the start of the turn at or before `reach`: a message of his
 * stamped no later than it that opened a turn (the span before it ended in an answer, the turn rule of
 * lib/turn-end-marker.ts spanEndsInAnswer), that answer past the EDGE_ROWS a read's edge may cut. A
 * reader that needs the rows from `reach` on and the start of the turn they begin in (the thread
 * answers: org/thread-answer-rows.ts turnOpensCards walks back to it) needs no older row. Pure.
 */
export function holdsTurnStartBy(messages: readonly SessionHistoryMessage[], reach: string): boolean {
  for (let i = messages.length - 1; i > EDGE_ROWS; i--) {
    const m = messages[i]!;
    if (m.role !== 'user' || m.injected || !m.text.trim() || m.timestamp > reach) continue;
    if (lastWordRow(messages, -1, i) >= EDGE_ROWS && spanEndsInAnswer(messages, -1, i)) return true;
  }
  return false;
}

/** olderPageRead's choice for a file of this size, under this byte ceiling: the same on every host. */
export function olderPageReadFor(fileSize: number, ceiling: number): 'full' | 'windows' | 'windows-only' {
  if (fileSize > ceiling) return 'windows-only';
  return fileSize > FULL_READ_MAX_BYTES ? 'windows' : 'full';
}

/** Test seam: forget every window index. */
export function _resetHistoryPagesForTests(): void {
  indexes.clear();
}

/**
 * History messages strictly older than `before`, oldest first, enough for one
 * page: at least `minMessages` of them and `minText` a reader sees as text, or
 * everything back to the start of the file, or what MAX_WINDOWS_PER_PAGE
 * windows hold, or what fits in PAGE_READ_BUDGET_MS. `reachedStart` says the
 * first window was read. null = this session cannot be read in windows (see
 * readSessionHistoryRange).
 *
 * What one page may cost is bounded, because the route answering it gives up at
 * 5 s and a remote window costs about 1.5 s over the tunnel. It used to find its
 * window by reading every window back from the end, so a page deep in a 45 MB
 * file read ten windows before its first row (2026-11-16: 503 on every retry for
 * twenty minutes). Now it binary-searches the windows by their first timestamp,
 * read from a head of each window, and stops adding windows past the budget once
 * it holds a row; a short page is still a page, and the next one goes on from it.
 *
 * Which rows are "older" is decided by their place in the file whenever the caller knows it,
 * never by their timestamps: file order is not time order (2026-11-18: a compaction's boundary
 * line stamped 06:39:03 sits before a summary stamped 06:39:00, so a page cut at that summary's
 * timestamp dropped the boundary, and a refresh took it off the reader's screen). `held` (a tail
 * window's start) cuts at its byte; `want.beforeId` (the msgId of the held row stamped `before`)
 * cuts at that row. Only a caller with neither falls back to the timestamp.
 */
export async function readSessionHistoryBefore(
  sessionId: string,
  cwd: string | undefined,
  host: string | undefined,
  before: string,
  want: {
    minMessages: number; minText: number; isText: (m: SessionHistoryMessage) => boolean;
    /** Fewer windows than MAX_WINDOWS_PER_PAGE for this page (a byte budget). */
    maxWindows?: number;
    /** The msgId of the row the caller holds first (stamped `before`): the page ends at its
     *  place in the file, so a row before it with a later stamp is still older. */
    beforeId?: string;
    /** With `beforeId`: that row is looked for in at most this many windows from where its stamp
     *  points, then the stamp decides. For a caller whose row may not be in this file at all (a
     *  fork's reader pages on into the fork's source and names a row of the fork's own
     *  transcript): looked for without it, a row that is not there costs a read of every window
     *  up to the file's end. */
    scanWindows?: number;
    /** The caller needs no row older than the start of the turn at or before this time: the page
     *  stops once it holds it (holdsTurnStartBy), however few rows that is (in place of `minMessages`
     *  and `minText`; the window cap and the budget still hold), or once it holds `maxMessages`. */
    reach?: string;
    /** With `reach`: the most messages the caller's page keeps of what it reads (the rest would be read
     *  for nothing: a turn whose start lies far back, his message sent in its middle). */
    maxMessages?: number;
    /** The caller takes only the rows' words: a host answers each window's rows lean (sessions/history-lean-rows.ts). */
    lean?: boolean;
  },
  /** Lines starting from here on are already in hand (a tail window's start, `before` its
   *  first row's time): read only before it, starting with the window that ends there.
   *  Ignored when the file is no longer the one that window was read from. */
  held?: HistoryWindowStart,
  budgetMs = PAGE_READ_BUDGET_MS,
): Promise<OlderPage | null> {
  const startedAt = Date.now();
  // The size probe the host answered moments ago (another page, the open's backfill) plans this page
  // with no ask of its own (sessions/host-history-final-range.ts). Only for a caller that knows where
  // its rows are: a page that does not find them below that size asks the probe again.
  // A page fetched before a click (history-held-proof.ts) makes every read its open would make a minute later: a probe
  // or a window answered moments ago is asked again, so that its proof names it.
  const gathering = heldGatheringOf(sessionId) !== undefined;
  const recent = (held || want.beforeId) && host && !gathering ? await (await import('./sessions/host-history-final-range.js')).recentPageProbe(sessionId) : undefined;
  if (recent) {
    const got = await underProbe(sessionId, recent, () => pageBefore(sessionId, cwd, host, before, want, held, budgetMs, startedAt, recent, { fromRecent: true, confirmed: true }));
    // Unreadable as planned (a window of another file since): the page asks the probe again too.
    if (got !== STALE_PROBE && got !== null) {
      countForPage((t) => { t.probeReused = true; });
      return got;
    }
  }
  // A zero-length read answers the file's size (and whether it is readable).
  const probe = await readSessionHistoryRange(sessionId, cwd, host, 0, 0);
  if (!probe) return null;
  // Held for the page only as the host answered it now: a probe kept while the host is away is not one.
  const confirmed = host && (await import('./sessions/host-history-final-range.js')).recentRangeProbe(sessionId) !== undefined;
  const read = () => pageBefore(sessionId, cwd, host, before, want, held, budgetMs, startedAt, probe, { fromRecent: false, confirmed: !!confirmed });
  const got = await (confirmed ? underProbe(sessionId, probe, read) : read());
  return got === STALE_PROBE ? null : got;
}

/** A page's reads under the probe it planned from: judged fresh once, at its start, for all its ranges. */
function underProbe<T>(sid: string, probe: { fileSize: number; epoch?: string }, read: () => Promise<T>): Promise<T> {
  return runWithPageProbe({ sid, fileSize: probe.fileSize, ...(probe.epoch !== undefined ? { epoch: probe.epoch } : {}), at: Date.now() }, read);
}

/**
 * One older page. `windowStart`: where its rows begin in the file, when the page was cut there by
 * file order (at the caller's held start, or at its held row's place): every line from that byte up
 * to the page's end is on it, so a caller that held the rest passes it back as the next page's
 * `held`, and that page reads only whole windows below it, which no write changes (2026-12-11: the
 * page after the first read the window still being written again, over the host link each time).
 */
export interface OlderPage { messages: SessionHistoryMessage[]; reachedStart: boolean; windowsRead: number; windowStart?: HistoryWindowStart }

/** A page planned from a recent probe found its caller's rows past that probe's end: ask it again. */
const STALE_PROBE = Symbol('stale probe');

async function pageBefore(
  sessionId: string,
  cwd: string | undefined,
  host: string | undefined,
  before: string,
  want: Parameters<typeof readSessionHistoryBefore>[4],
  held: HistoryWindowStart | undefined,
  budgetMs: number,
  startedAt: number,
  probe: { fileSize: number; epoch?: string },
  /** `fromRecent`: `probe` was not asked for this page (recentRangeProbe). `confirmed`: the host
   *  answered it now or moments ago (not a copy kept while it is away). */
  { fromRecent, confirmed }: { fromRecent: boolean; confirmed: boolean },
): Promise<OlderPage | null | typeof STALE_PROBE> {
  const key = `${sessionId}@${host ?? '__local__'}`;
  const gathering = heldGatheringOf(sessionId) !== undefined;
  const idx = indexFor(key, probe.epoch);
  const finalRanges = host ? await import('./sessions/host-history-final-range.js') : undefined;
  let last: { n: number; messages: SessionHistoryMessage[] } | null = null;
  // A start naming its file's incarnation holds only for that one (a file read with none since may be
  // another: a host that stopped saying). One naming none is a read of moments ago (the open's tail).
  const sameFile = held?.epoch === undefined || sameStreamEpoch(held.epoch, probe.epoch);
  const cutAt = held && sameFile && held.byte > 0 && held.byte < probe.fileSize ? held.byte : undefined;
  // The caller's window starts past what the recent probe saw (or in another file): ask it again.
  if (fromRecent && held && (!sameFile || held.byte >= probe.fileSize)) return STALE_PROBE;
  const stopAt = cutAt ?? probe.fileSize;
  let windowsRead = 0;
  const read = async (n: number): Promise<SessionHistoryMessage[] | null> => {
    if (last?.n === n) return last.messages;
    // The window still starts at n * WINDOW_BYTES, so its firstTs keeps its meaning;
    // only its end is cut where the caller's bytes begin.
    const end = cutAt === undefined ? (n + 1) * WINDOW_BYTES : Math.min((n + 1) * WINDOW_BYTES, cutAt);
    // The window the held row is in, from a copy kept here (the window still being written, which a
    // page asks for its rows before that row only): as the host answered it moments ago, or longer
    // ago with every row up to the held one frozen (host-history-final-range.ts heldRowWindow).
    // "Moments ago" as of the page's start: a window reached after a search keeps the age it had then.
    const copy = want.beforeId !== undefined && host && finalRanges && !gathering
      ? await finalRanges.heldRowWindow({
        host, sid: sessionId, start: n * WINDOW_BYTES, end, epoch: idx.epoch, recentMs: finalRanges.RANGE_PROBE_FRESH_MS + (Date.now() - startedAt),
        probe, confirmed, beforeId: want.beforeId, before,
      })
      : undefined;
    const got = copy ?? await readSessionHistoryRange(sessionId, cwd, host, n * WINDOW_BYTES, end, want.lean ? { lean: true } : undefined);
    if (!got || !sameStreamEpoch(got.epoch, idx.epoch)) return null; // unreadable, or replaced mid-page
    // The held row's window still being written: asked again with the session's kept size probe, so
    // a click after a pause finds it "moments ago" too (host-history-probe-keep.ts; 2026-12-12: after
    // 70 s that window crossed the link again on the first older page).
    if (host && want.beforeId !== undefined && got.fileSize <= end && rowPlace(got.messages, want.beforeId, before) >= 0) {
      (await import('./sessions/host-history-probe-keep.js')).keepWindowFresh(sessionId, n * WINDOW_BYTES, end);
    }
    windowsRead++;
    // "No timestamp" says nothing about a window cut short, nor about the last
    // window, which may still gain lines; only below both it is final.
    if (got.firstTimestamp || (end === (n + 1) * WINDOW_BYTES && end < got.fileSize)) {
      idx.firstTs.set(n, got.firstTimestamp ?? null);
    }
    last = { n, messages: got.messages };
    return got.messages;
  };
  /** Window n's first timestamp, from its head when not known yet; null = none in it. */
  const head = async (n: number): Promise<string | null | 'unreadable'> => {
    const known = idx.firstTs.get(n);
    if (known !== undefined) return known;
    // Lean too for such a caller: a head is read for its first stamp, and parsed whole it moved more than a lean window.
    const got = await readSessionHistoryRange(sessionId, cwd, host, n * WINDOW_BYTES, Math.min(n * WINDOW_BYTES + HEAD_BYTES, stopAt), want.lean ? { lean: true } : undefined);
    if (!got || !sameStreamEpoch(got.epoch, idx.epoch)) return 'unreadable';
    // A head with no timestamp says nothing about the window: read it whole.
    if (got.firstTimestamp) {
      idx.firstTs.set(n, got.firstTimestamp);
      return got.firstTimestamp;
    }
    const whole = await read(n);
    return whole === null ? 'unreadable' : idx.firstTs.get(n) ?? whole[0]?.timestamp ?? null;
  };
  // The newest window holding something older than `before`: the last one whose
  // first timestamp is older. Time grows with the offset, so that holds for every
  // window up to it and none after. A window without timestamps counts as older,
  // which can only start the page a window too new (it holds no rows), never
  // skip one. Window 0 always holds the start of the file.
  //
  // With the caller's tail in hand that window is the one ending where the tail begins:
  // every byte before it is older than the tail's first row. No search, so no head reads
  // over the tunnel (2026-11-17: a 119 MB session on a slow host link spent 65 s of a 60 s
  // full read in this backfill, a head without a timestamp read whole on the way).
  const hiAll = Math.max(0, Math.floor((stopAt - 1) / WINDOW_BYTES));
  const searchBy = async (lo: number, hi: number): Promise<number | null> => {
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const ts = await head(mid);
      if (ts === 'unreadable') return null;
      // With the held row's id, a window that starts AT its stamp may start with that row: the
      // page begins there, so the lines just before it (the previous window's end) are read whole.
      if (ts === null || ts < before || (want.beforeId !== undefined && ts === before)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // The held row may be stamped out of time order: older than the first row of its own window,
  // the search by stamp lands before that window and the rows between would be lost. Read on
  // toward the newer windows until one holds it (-1: none, the file lost it, the stamp decides).
  const scanFrom = async (from: number): Promise<number | null> => {
    const end = want.scanWindows === undefined ? Infinity : from + Math.max(1, want.scanWindows);
    for (let j = from; j * WINDOW_BYTES < stopAt && j < end; j++) {
      const messages = await read(j);
      if (!messages) return null;
      if (rowPlace(messages, want.beforeId!, before) >= 0) return j;
    }
    return -1;
  };
  // The window a page found the held row in before, in this incarnation of the file: the page
  // starts there with no search (a search bounded by a grown file reads other windows' heads,
  // 2026-12-12). A file with no incarnation to name keeps none: it may be another file now.
  const placedIn = want.beforeId !== undefined && cutAt === undefined && idx.epoch !== undefined
    ? idx.placed.get(placedKey(want.beforeId, before)) : undefined;
  let lo: number;
  if (cutAt !== undefined) lo = hiAll;
  else if (placedIn !== undefined && placedIn <= hiAll) lo = placedIn;
  else {
    const at = await searchBy(0, hiAll);
    if (at === null) return null;
    lo = at;
  }
  if (want.beforeId !== undefined && cutAt === undefined) {
    let found = await scanFrom(lo);
    // Not where it was found before: forgotten, and searched for as with none.
    if (found === -1 && placedIn !== undefined && lo === placedIn) {
      idx.placed.delete(placedKey(want.beforeId, before));
      const at = await searchBy(0, hiAll);
      if (at === null) return null;
      lo = at;
      found = await scanFrom(lo);
    }
    if (found === null) return null;
    if (found >= 0) {
      lo = found;
      if (idx.epoch !== undefined) notePlaced(idx, want.beforeId, before, found);
    } else if (fromRecent) {
      // Not below the recent probe's end: the row may be in bytes written since.
      return STALE_PROBE;
    }
  }
  let k = lo;
  let collected: SessionHistoryMessage[] = [];
  let windows = 0;
  let reachedStart = false;
  const windowCap = Math.max(1, Math.min(want.maxWindows ?? MAX_WINDOWS_PER_PAGE, MAX_WINDOWS_PER_PAGE));
  // Where the page ends: at the cut byte (every row read is older), at the held first row once a
  // window holds it (the rows read from windows after it are newer: dropped), else by stamp.
  let placed = cutAt !== undefined;
  const older = (messages: SessionHistoryMessage[]): SessionHistoryMessage[] => {
    if (placed) return messages;
    const at = want.beforeId ? rowPlace(messages, want.beforeId, before) : -1;
    if (at < 0) return messages.filter((m) => m.timestamp < before);
    placed = true;
    collected = [];
    return messages.slice(0, at);
  };
  /** The slowest window read of this page: what the next one may cost too. */
  let slowest = 0;
  /** The oldest window the page took (its rows begin at that window's start). */
  let oldest = k;
  for (; k >= 0 && windows < windowCap; k--) {
    const readAt = Date.now();
    const messages = await read(k);
    if (!messages) return null;
    oldest = k;
    slowest = Math.max(slowest, Date.now() - readAt);
    windows++;
    // Each window is parsed apart: a row the windows read so far already hold (a line the CLI wrote
    // again further down, a send taken in a later window) is not on the page twice (olderNotHeld).
    const rows = older(messages);
    collected = olderNotHeld(rows, collected).concat(collected);
    if (k === 0) reachedStart = true;
    // A caller with a reach stops there, not at the rows a page shows: a page cut short of it would
    // read its first window again for the next (2026-12-15, the Mac: the thread answers' older pages
    // read up to four 4 MB windows for 200 rows they did not need, `+369 MB in 498 ms` on a turn end).
    if (want.reach !== undefined
      ? (want.maxMessages !== undefined && collected.length >= want.maxMessages) || holdsTurnStartBy(collected, want.reach)
      : collected.length >= want.minMessages && collected.filter(want.isText).length >= want.minText) break;
    // A page that holds a row starts no window that would end past the budget:
    // kept windows cost nothing and go on, one more read over the tunnel may not.
    if (collected.length > 0 && Date.now() - startedAt + slowest >= budgetMs) break;
  }
  // Every row here is older than a row the client holds: none can still change (settledRows).
  // Cut by file order: its rows are every line from its oldest window's start on. Cut by stamp, a row
  // between may be missing from it: no start to page on from. Nor from a file with no incarnation to
  // name: a start of it could not tell a replaced file from this one.
  const windowStart = placed && !reachedStart && idx.epoch !== undefined ? { byte: oldest * WINDOW_BYTES, epoch: idx.epoch } : undefined;
  if (windowStart) return { messages: settledRows(collected), reachedStart, windowsRead, windowStart };
  return { messages: settledRows(collected), reachedStart, windowsRead };
}
