/**
 * A turn's messages, with their card lines where they were written, from the session's transcript
 * (docs/reference/threads.md, "Every turn end is filed once": A3, no line of a turn is ever dropped
 * without a word).
 *
 * A turn's lines are read from every message of the turn (reply-card.ts), and those messages are
 * the turn-end hook's own record of what streamed (session-hooks/derive/session.ts noteReply), in
 * memory. A turn end the leader hears late (BusEvent.late: its link to the host was down when the
 * turn ended, or it was away) has no such record of the turn, or only part of it. The durable source
 * is the transcript: each assistant row keeps the message as the session wrote it, its card lines in
 * place (history-parse.ts rawText/rawTail, lib/raw-reply.ts rawTextOf; a message of lines alone is
 * folded into the row before it with its lines in order). The host-held rows (host-held-lines.ts)
 * hold his lines only, and the host's stream file is the stream's own (not read here).
 *
 * Read only for such an end, with a deadline (a host read never holds the turn's write), once per session
 * among ends heard together and a few sessions at a time (lateRows), a short tail first and the wide one
 * only for a turn the short one does not hold (turnFromTranscript), its reply's row taken from the same
 * rows (lateTurnMessages `replyRow`: the filing reads no second time). Its rows are
 * the transcript's own (review round 1 of Part A, M2: the leader's clock cut a turn whose first
 * message came before the leader heard the turn before it end): this end's row, found by its message
 * ids or its words, and back from it to the row that opens the turn by the history's one turn rule
 * (lib/turn-end-marker.ts turnStartsOf, spanEndsInAnswer: his message after a span that ended in an
 * answer; one that came while the turn worked is inside it, as is a Stop hook's sent-back note). The
 * leader's clock is only a tie-break where that structure is missing. A read that is not provably
 * whole (the turn's opening row is not among the rows read, a message the leader streamed for this
 * turn is not among them, or the end's row is found only by its time) still gives what it holds, and
 * the session is told which turn's lines may be unread (reply-card-told.ts refusal.turnUnread).
 */
import { log } from '../../logging/index.js';
import { withDeadline } from '../../lib/with-deadline.js';
import { rawTextOf } from '../../lib/raw-reply.js';
import { spanEndsInAnswer, turnStartsOf } from '../../lib/turn-end-marker.js';
import { keepsThreads } from './keeps-threads.js';
import { EDGE_ROWS, TURN_END_SHORT_BYTES } from '../sessions/turn-end-transcript.js';
import type { Task } from '../types.js';
import type { HisRow, HisRows } from './turn-read-his.js';
import type { TurnWindow } from '../session-hooks/turn-window.js';
import type { SessionHistoryMessage } from '../history-parse.js';

/** The longest the read waits: past it the turn is read from what is in memory, and the session is told. */
export const TURN_READ_MS = 8_000;
/** A row a moment after the end's own time is still the turn's (the host's clock against the transcript's). */
const END_SLACK_MS = 1_000;

/** The turn's messages, oldest first, as written, and their ids; `whole`: the rows read provably hold the whole turn. */
export interface TurnFromTranscript { texts: string[]; ids: string[]; whole: boolean }

/** A transcript row as the turn rule reads it (history-parse.ts SessionHistoryMessage). */
export type TurnRow = Pick<SessionHistoryMessage, 'role' | 'text' | 'timestamp' | 'msgId' | 'cliError' | 'rawText' | 'rawTail' | 'laterLinesAt' | 'injected' | 'queued' | 'opensTurn' | 'tools' | 'systemVariant' | 'wholeAgain'>;

/** What this end is known by: its chat messages the leader streamed, and its last words (the result's text). */
export interface TurnEndKnown { ids?: readonly string[]; words?: string; sinceMs?: number; untilMs: number }

const fold = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** How much of the end's words a row must hold (its start, spaces folded) to be the end's row. */
const WORDS_HEAD = 160;
const textOf = (r: TurnRow): string => rawTextOf(r) ?? r.text;
const isReply = (r: TurnRow): boolean => r.role === 'assistant' && !r.cliError;
/** A row sent into the session (his message, a peer's, a notice): never a line the CLI injected, nor one still in its queue. */
const isSent = (r: TurnRow): boolean => r.role === 'user' && !r.injected && !r.queued;

/** This end's row: the newest reply row of its message ids, else of its words; by time only as the last resort (`byTime`). -1: none. Pure. */
function endRow(rows: readonly TurnRow[], end: TurnEndKnown): { at: number; byTime: boolean } {
  const ids = new Set(end.ids ?? []);
  for (let i = rows.length - 1; i >= 0; i--) if (isReply(rows[i]!) && rows[i]!.msgId && ids.has(rows[i]!.msgId!)) return { at: i, byTime: false };
  // A row written after this end is a later turn's, whatever its words (two turns may begin alike).
  const byEnd = (r: TurnRow) => { const at = Date.parse(r.timestamp); return !Number.isFinite(at) || at <= end.untilMs + END_SLACK_MS; };
  const head = fold(end.words ?? '').slice(0, WORDS_HEAD);
  if (head) for (let i = rows.length - 1; i >= 0; i--) if (isReply(rows[i]!) && byEnd(rows[i]!) && fold(textOf(rows[i]!)).startsWith(head)) return { at: i, byTime: false };
  for (let i = rows.length - 1; i >= 0; i--) {
    const at = Date.parse(rows[i]!.timestamp);
    if (isReply(rows[i]!) && Number.isFinite(at) && at <= end.untilMs + END_SLACK_MS) return { at: i, byTime: true };
  }
  return { at: -1, byTime: true };
}

/**
 * The exclusive lower bound of the turn that ends at row `e` (the row before its first row), by the
 * history's turn rule (lib/turn-end-marker.ts: as the agent-ack fold walks back over deliveries that came
 * in while the turn worked); null when the turn's opening row is not among `rows`. Pure.
 */
function turnFrom(rows: readonly TurnRow[], e: number): number | null {
  const upTo = rows.slice(0, e + 1);
  const bounds = turnStartsOf(upTo, (m) => isSent(m));
  if (!bounds.length) return null;
  let j = bounds.length - 1;
  while (j > 0 && bounds[j]!.sent && !spanEndsInAnswer(upTo, bounds[j - 1]!.from, bounds[j]!.at)) j--;
  // The first start read is a message that came in while an earlier, unread part of the turn worked.
  if (j === 0 && bounds[0]!.sent && bounds[0]!.at > 0 && !spanEndsInAnswer(upTo, -1, bounds[0]!.at)) return null;
  return bounds[j]!.from;
}

/**
 * The rows of the turn that ended with `end` among `rows` (the transcript as read, oldest first):
 * its reply rows from the row that opens it to the end's own row, by structure (see the header).
 * Where the opening row is not among them, the end's row was found by its time only, or a message
 * the leader streamed for it is not among the turn's rows, it is not `whole`; where no opening is
 * found at all, the leader's clock bounds it (`sinceMs`, the end before it, as a tie-break). Pure.
 */
export function turnRows(rows: readonly TurnRow[], end: TurnEndKnown): TurnFromTranscript {
  const { texts, ids, whole } = turnSpan(rows, end);
  return { texts, ids, whole };
}

/**
 * The lines sent into the session among `rows`, those of the turn that ended with `end` apart from the rest (turn-read-his.ts).
 * Its message ids name its row where it has any (an older turn may have said the same words), and its words then only a later
 * row than theirs: the link went down after the turn's first message. Null: neither finds a row, or the turn's opening is not
 * among `rows`, so a line before its end may be of either turn. Pure.
 */
export function hisRowsOf(rows: readonly TurnRow[], end: TurnEndKnown): HisRows | null {
  const byIds = end.ids?.length ? endRow(rows, { ids: end.ids, untilMs: end.untilMs }) : undefined;
  if (byIds?.byTime) return null;
  const byWords = endRow(rows, { ...(end.words ? { words: end.words } : {}), untilMs: end.untilMs });
  if (byWords.byTime && !byIds) return null;
  const e = { at: Math.max(byIds?.at ?? -1, byWords.byTime ? -1 : byWords.at), byTime: false };
  const { from } = turnSpan(rows, end, e);
  if (from === null) return null;
  const sent = (from: number, to: number): HisRow[] => rows.slice(from, to).filter(isSent).map((r) => ({ role: 'user', text: r.text, timestamp: r.timestamp }));
  // `from` is the sent row that opens the turn, or the row before a hidden start, never a sent one (turnStartsOf).
  const open = Math.max(from, 0);
  return { own: sent(open, e.at + 1), other: [...sent(0, open), ...sent(e.at + 1, rows.length)] };
}

/** turnRows, when each of its messages was (ms), and the exclusive lower bound of the turn among `rows` it found (null: none, or no end row). Pure. */
function turnSpan(rows: readonly TurnRow[], end: TurnEndKnown, e = endRow(rows, end)): TurnFromTranscript & { ats: Array<number | undefined>; from: number | null } {
  if (e.at < 0) return { texts: [], ats: [], ids: [], whole: false, from: null };
  let from = turnFrom(rows, e.at);
  // Every message streamed for this end is of the CLI's one turn: one before the opening the rule
  // found means the turn took a message mid-way where no tool call marks it as working (a send the
  // CLI took while answering a Stop hook's note), and the turn opens where that message's turn does.
  const streamed = new Set(end.ids ?? []);
  const first = rows.findIndex((r, i) => i < e.at && isReply(r) && !!r.msgId && streamed.has(r.msgId));
  if (from !== null && first >= 0 && first <= from) from = turnFrom(rows, first);
  let texts: string[] = [], ats: Array<number | undefined> = [];
  let ids: string[] = [];
  const read = new Set<string>();
  for (let i = (from ?? -1) + 1; i <= e.at; i++) {
    const r = rows[i]!;
    // The answer is written again whole from here (a Codex retry, an older hold): what stands above it stays on
    // screen and is no part of the turn's answer, as the live reader has it (BusEvent wholeAgain).
    if (r.wholeAgain) { texts = []; ats = []; ids = []; }
    if (!isReply(r)) continue;
    if (from === null) {
      const at = Date.parse(r.timestamp);
      if (end.sinceMs !== undefined && Number.isFinite(at) && at <= end.sinceMs) continue;
    }
    const text = textOf(r);
    if (!text.trim()) continue;
    // Card lines a later message of the turn wrote alone are read as that message, never as if right below these words.
    for (const said of r.laterLinesAt === undefined ? [text] : [text.slice(0, r.laterLinesAt), text.slice(r.laterLinesAt).trimStart()].filter((s) => s.trim())) { texts.push(said); ats.push((!e.byTime && Date.parse(r.timestamp)) || undefined); } // found by time alone, it may be another turn's: when it was says nothing of this one
    if (r.msgId) { ids.push(r.msgId); read.add(r.msgId); }
  }
  const streamedRead = (end.ids ?? []).every((id) => read.has(id));
  return { texts, ats, ids, whole: from !== null && !e.byTime && streamedRead, from };
}

/**
 * The row of a late end's reply, read with its turn (lateTurnMessages): the filing's mark names it
 * (reply-card.ts applyReplyCards) with no read of its own. `worded`: endRowId by the end's message ids
 * and its words; `unworded`: by its message ids alone (a filing that reads the end with no words).
 */
export interface LateReplyRow { worded?: string; unworded?: string; unread?: true }

/**
 * The row a filing's mark names for a late end with `replyRow`, from what the filing has of the end
 * (applyReplyCards: its words, its message ids): what endReplyRow answers on the same rows. An end
 * read with no words and no ids (one settled only: heard again, ended on an error) names none, and
 * its mark is left to its time. `unread`: the turn's read failed, the filing reads (endReplyRow, late). Pure.
 */
export function lateRowFor(replyRow: LateReplyRow, end: { reply?: string; replyIds?: readonly string[] }): string | undefined {
  if (end.reply?.trim()) return replyRow.worded;
  return end.replyIds?.length ? replyRow.unworded : undefined;
}

/**
 * The tail a late end reads first (lateRows): its turn is nearly always the session's newest or close
 * to it, and a window of this size holds such a turn whole. Only an end whose turn it does not
 * provably hold reads the wide one (TAIL_READ_BYTES). The same short tail every turn-end reader reads
 * first (sessions/turn-end-transcript.ts). 2026-12-15 00:10Z, the Mac woke from a sleep:
 * 11 late ends grew the server 338 MB inside the filing hook, each read parsing a 4 MB window into
 * rows (tests/core/org/late-end-allocation.test.ts measures the class).
 */
export const LATE_FIRST_READ_BYTES = TURN_END_SHORT_BYTES;
/** The wide tail (session-history.ts readSessionHistoryTail's own default). */
export const TAIL_READ_BYTES = 4 * 1024 * 1024;

/** A wide read given less than this of its end's deadline is not begun: the turn reads as unread. */
const WIDE_READ_MIN_MS = 500;

/**
 * The turn of `sessionId` that ended with `end`, read from its transcript (lateRows), and its reply's
 * row for the message ids `rowIds` adds to the turn's own (lateReplyRow). The first LATE_FIRST_READ_BYTES
 * of the tail answer when they hold the turn whole with EDGE_ROWS rows before it (the turn rule judged
 * its opening against the rows before, not against the window's edge); else the wide tail is read, as
 * every end read it before, within what the short read left of the one TURN_READ_MS. Null: the read
 * failed or timed out (the wide one too, or it was not begun: the short read's rows may lack the turn's
 * earlier replies, and the filing keeps what streamed rather than lose them), or it holds no message
 * of the turn. Never throws.
 */
export async function turnFromTranscript(sessionId: string, end: TurnEndKnown, rowIds: readonly string[] = []): Promise<(TurnFromTranscript & { ats: Array<number | undefined>; replyRow: LateReplyRow; his: HisRows | null }) | null> {
  try {
    const near = await lateRows(sessionId, end.untilMs, LATE_FIRST_READ_BYTES, TURN_READ_MS);
    // A read that failed fails wide too (the same transcript, the same link): it is not read twice.
    if (!near.rows) return null;
    const first = turnSpan(near.rows, end);
    const nearWhole = first.whole && first.from !== null && first.from >= EDGE_ROWS;
    const leftMs = TURN_READ_MS - near.readMs;
    const wide = nearWhole || leftMs < WIDE_READ_MIN_MS ? null : (await lateRows(sessionId, end.untilMs, TAIL_READ_BYTES, leftMs)).rows;
    if (!nearWhole && !wide) return null;
    const rows = nearWhole ? near.rows : wide!;
    const { from: _from, ...turn } = nearWhole ? first : turnSpan(rows, end);
    if (!turn.texts.length) return null;
    const ids = [...new Set([...rowIds, ...turn.ids])];
    return { ...turn, his: hisRowsOf(rows, end), replyRow: lateReplyRow(rows, { ids, ...(end.words?.trim() ? { words: end.words } : {}), untilMs: end.untilMs }) };
  } catch (err) {
    log.task.warn('reply card lines: a late turn\'s messages could not be read', { sessionId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** What endReplyRow answers for a late end on these very rows, with its words and without them (it reads nothing). Pure. */
function lateReplyRow(rows: readonly TurnRow[], end: { ids: readonly string[]; words?: string; untilMs: number }): LateReplyRow {
  const byIds = end.ids.length ? endRowId(rows, { ids: end.ids, untilMs: end.untilMs }) : undefined;
  const worded = end.ids.length || end.words ? endRowId(rows, { ...(end.ids.length ? { ids: end.ids } : {}), ...(end.words ? { words: end.words } : {}), untilMs: end.untilMs }) : undefined;
  return { ...(worded ? { worded } : {}), ...(byIds ? { unworded: byIds } : {}) };
}

/** Tests only: what a read reads in the place of the session's transcript tail (of `tailBytes`), and each session's host (null: the transcript). */
let readForTesting: { read: (sessionId: string, tailBytes: number) => Promise<readonly SessionHistoryMessage[] | null>; hostOf?: (sessionId: string) => string | undefined } | null = null;
export function _setTranscriptReadForTesting(read: typeof readForTesting): void { readForTesting = read; lateReadsBySession.clear(); lateLines.clear(); }

/**
 * The session's transcript tail (its last `tailBytes`) as rows, within `withinMs`; null when the read
 * failed or ran out of time. `late`: a late end's read, which waits for a place among its origin's
 * (latePlace) after the session's record is looked up and before the read and its deadline begin.
 * `begun` is told when the read itself begins (after that wait).
 */
async function transcriptRows(sessionId: string, withinMs = TURN_READ_MS, late = false, tailBytes = TAIL_READ_BYTES, begun?: () => void): Promise<readonly SessionHistoryMessage[] | null> {
  const seam = readForTesting;
  // The record and the modules first, outside the line: a place is taken only for the read itself.
  let host: string | undefined;
  let readTail: () => Promise<readonly SessionHistoryMessage[] | null>;
  if (seam) {
    host = seam.hostOf?.(sessionId);
    readTail = () => seam.read(sessionId, tailBytes);
  } else {
    const [{ getSessionByClaudeId }, { readSessionHistoryTail }] = await Promise.all([import('../session-tracker.js'), import('../session-history.js')]);
    const rec = await getSessionByClaudeId(sessionId).catch(() => null);
    host = rec?.host ?? undefined;
    readTail = () => readSessionHistoryTail(sessionId, rec?.cwd, host, undefined, tailBytes);
  }
  const release = late ? await latePlace(host ?? LOCAL_ORIGIN) : undefined;
  begun?.();
  let read: Promise<readonly SessionHistoryMessage[] | null>;
  try { read = readTail().catch(() => null); } catch { read = Promise.resolve(null); }
  // The place is held while the read itself runs (its parse is what the line bounds), past its deadline too, but never past twice it.
  if (release) void withDeadline(read.then(() => undefined), 2 * withinMs, () => undefined).then(release);
  return withDeadline(read, withinMs, () => null);
}

/**
 * Late ends' transcript reads at once from one origin (a host, or this machine). A link that comes
 * back hands the leader every turn end its hosts made meanwhile in one breath, and each read parses a
 * tail window of megabytes into rows: 2026-12-14 17:34Z, 14 late ends of 12 sessions, the server grew
 * 472 MB while one of them ran (tests/core/org/late-end-allocation.test.ts measures the class). One
 * line per origin: a slow host holds no other host's reads.
 */
export const LATE_READS_AT_ONCE = 2;
const LOCAL_ORIGIN = '__local__';

/** A late read: its rows (null: failed, or out of time), and how long the read ran once begun. */
interface LateRead { rows: readonly SessionHistoryMessage[] | null; readMs: number }
/** The late read of each session and tail in flight (`<tailBytes>|<sessionId>`), and when it was asked: it holds every row written before then. */
const lateReadsBySession = new Map<string, { askedAt: number; read: Promise<LateRead> }>();
/** Each origin's late reads: the places taken, and the reads waiting for one, first asked first. */
const lateLines = new Map<string, { taken: number; waiting: Array<() => void> }>();

/** A place among `origin`'s LATE_READS_AT_ONCE; answers its release (once). */
function latePlace(origin: string): Promise<() => void> {
  let line = lateLines.get(origin);
  if (!line) lateLines.set(origin, (line = { taken: 0, waiting: [] }));
  const l = line;
  return new Promise((resolve) => {
    const take = () => {
      l.taken += 1;
      let given = false;
      resolve(() => {
        if (given) return;
        given = true;
        l.taken -= 1;
        const next = l.waiting.shift();
        if (next) next();
        else if (l.taken === 0 && lateLines.get(origin) === l) lateLines.delete(origin);
      });
    };
    if (l.taken < LATE_READS_AT_ONCE) take(); else l.waiting.push(take);
  });
}

/**
 * The transcript rows (its last `tailBytes`) a late end of `sessionId` that ended at `untilMs` is read
 * from, within `withinMs` of the read's start. One read per session and tail: an end joins the
 * session's read in flight when that read was asked after the end (and its slack) was over, so it holds
 * every row the end's turn wrote; else it reads anew. Per origin at most LATE_READS_AT_ONCE read at
 * once, the others wait their turn in line, first asked first. A read's deadline counts from when it
 * starts, so a wait in line is never a degraded answer by itself; its place is given back when the read
 * settles, or at twice its deadline for one that hangs. Never throws.
 */
function lateRows(sessionId: string, untilMs: number, tailBytes: number, withinMs: number): Promise<LateRead> {
  const askedAt = Date.now();
  const key = `${tailBytes}|${sessionId}`;
  const inFlight = lateReadsBySession.get(key);
  if (inFlight && inFlight.askedAt > untilMs + END_SLACK_MS) return inFlight.read;
  let begunAt: number | undefined;
  const read = transcriptRows(sessionId, withinMs, true, tailBytes, () => { begunAt = Date.now(); })
    .catch(() => null)
    .then((rows) => ({ rows, readMs: begunAt === undefined ? 0 : Date.now() - begunAt }));
  const me = { askedAt, read };
  lateReadsBySession.set(key, me);
  void read.finally(() => { if (lateReadsBySession.get(key) === me) lateReadsBySession.delete(key); });
  return read;
}

/** The longest a turn end waits for its reply's row (endReplyRow): past it the last streamed message is named, as before the read. */
export const END_ROW_READ_MS = 2_000;

/**
 * The message id of the row that is this end's reply among `rows` (the transcript as read): the
 * newest row of a message the leader streamed for the turn, else the row of the end's own words;
 * never one found by its time alone (a wrong line is worse than none). Undefined: none. Pure.
 */
export function endRowId(rows: readonly TurnRow[], end: TurnEndKnown): string | undefined {
  const e = endRow(rows, end);
  return e.at >= 0 && !e.byTime ? rows[e.at]!.msgId : undefined;
}

/**
 * The chat row of a turn end's reply (its message id), for the mark its card lines leave on the threads
 * they write (experiment reply_turn_threads, turn-wrote.ts): the transcript's row of the newest message
 * the leader streamed for the turn, else of the end's own words (endRowId). A mark names a row the
 * history keeps, or it is placed nowhere (turn-wrote.ts turnOfMark), and the last streamed message is
 * not always one: a message of card lines alone (what a session writes when Walnut sent a missing line
 * back) is folded into the reply before it and has no row (history-parse.ts), so the reply of a turn
 * that ended on one showed none of its lines (2026-12-10). An end with no streamed message (a stream
 * read again after a reconnect, a settle no stream reached, a host's end) is found by its words.
 * Read within END_ROW_READ_MS: a read that fails or runs out names the last streamed message, as
 * before; one that finds neither leaves the mark to its time. `late`: a late end's (its turn's read
 * failed), in its origin's line as that read was (lateRows). The short tail (LATE_FIRST_READ_BYTES)
 * first: the reply is the turn's newest row, and a row found there by what names it first (its
 * streamed messages, else its words) is the one the wide tail names, both searched newest first; only
 * a miss reads the wide tail, within what the short read left of END_ROW_READ_MS. Never throws.
 */
export async function endReplyRow(sessionId: string, end: { replyIds?: readonly string[]; words?: string; untilMs: number }, late = false): Promise<string | undefined> {
  const streamed = end.replyIds?.at(-1);
  if (!streamed && !end.words?.trim()) return undefined;
  const known = { ...(end.replyIds ? { ids: end.replyIds } : {}), ...(end.words?.trim() ? { words: end.words } : {}), untilMs: end.untilMs };
  try {
    // The deadline counts from the read's start (a late one's wait in line is not counted).
    let begunAt = Date.now();
    const near = await transcriptRows(sessionId, END_ROW_READ_MS, late, LATE_FIRST_READ_BYTES, () => { begunAt = Date.now(); });
    if (!near) return streamed;
    // Its streamed messages name it before its words do: with ids, only a row of theirs found there is the wide tail's answer.
    const found = end.replyIds?.length ? endRowId(near, { ids: end.replyIds, untilMs: end.untilMs }) : endRowId(near, known);
    if (found) return found;
    const leftMs = END_ROW_READ_MS - (Date.now() - begunAt);
    if (leftMs < WIDE_READ_MIN_MS) return streamed;
    const rows = await transcriptRows(sessionId, leftMs, late, TAIL_READ_BYTES);
    if (!rows) return streamed;
    return endRowId(rows, known);
  } catch {
    return streamed;
  }
}

/**
 * The lines the turn that ends now read (hisRowsOf), from the transcript's short tail, and from the wide one where the turn is
 * longer than that, both within END_ROW_READ_MS: asked only where nothing else names them (turn-read-his.ts turnReadOf). Null
 * when it cannot be told. Never throws.
 */
export async function hisRowsAtEnd(sessionId: string, end: TurnEndKnown): Promise<HisRows | null> {
  try {
    const begunAt = Date.now();
    const near = await transcriptRows(sessionId, END_ROW_READ_MS, false, LATE_FIRST_READ_BYTES);
    const found = near && hisRowsOf(near, end), leftMs = END_ROW_READ_MS - (Date.now() - begunAt);
    if (found || !near || leftMs < WIDE_READ_MIN_MS) return found;
    const wide = await transcriptRows(sessionId, leftMs, false, TAIL_READ_BYTES);
    return wide && hisRowsOf(wide, end);
  } catch { return null; }
}

/**
 * The messages a late end of `end`'s session is read with (session-hooks/builtins.ts, its late
 * branch): the transcript's rows of the turn, which take the place of what streamed (the link was
 * down), with their ids beside the streamed ones; else what streamed. For an end with words, the
 * session is told (`earlierUnread`) when the read failed or is not provably whole. A task that keeps
 * no Threads reads nothing. `replyRow`: what endReplyRow would answer for the end on the same rows,
 * so its filing reads the transcript no second time (a late turn's rows are all written already). `his`: the lines sent
 * into the session, this turn's apart from the rest.
 */
export async function lateTurnMessages(end: { sessionId: string; task?: Task; result?: string; replies?: readonly string[]; replyIds?: readonly string[]; window?: TurnWindow }, sinceMs: number | undefined, untilMs: number): Promise<{ replies?: readonly string[]; replyIds?: readonly string[]; earlierUnread?: true; window?: TurnWindow; replyRow?: LateReplyRow; his?: HisRows | null }> {
  const kept = { ...(end.replies ? { replies: end.replies } : {}), ...(end.window ? { window: end.window } : {}), ...(end.replyIds ? { replyIds: end.replyIds } : {}) };
  if (!end.result?.trim() || !keepsThreads(end.task)) return kept;
  const turn = await turnFromTranscript(end.sessionId, { ...(end.replyIds ? { ids: end.replyIds } : {}), words: end.result, ...(sinceMs !== undefined ? { sinceMs } : {}), untilMs }, end.replyIds);
  // Unread: the filing's own read of the reply's row waits in the same line (endReplyRow, late).
  // Nor is the order the live stream kept this turn's: the lines taken in it may be of the turn after, so every message of his counts as read before the words (turn-arrivals.ts).
  if (!turn) return { ...kept, window: undefined, earlierUnread: true, replyRow: { unread: true }, his: null };
  const replyIds = [...new Set([...(end.replyIds ?? []), ...turn.ids])];
  // The reply's row as these rows hold it: the filing's mark names it with no second read (applyReplyCards).
  // A row is dated when its words were whole, so one before his message never read it.
  const window: TurnWindow = { messages: turn.texts.map((text, i) => ({ text, seq: 0, ...(turn.ats[i] !== undefined ? { at: turn.ats[i] } : {}) })), takes: [], opening: [] };
  return { replies: turn.texts, replyIds, window, replyRow: turn.replyRow, his: turn.his, ...(turn.whole ? {} : { earlierUnread: true as const }) };
}
