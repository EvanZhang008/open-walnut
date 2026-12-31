/**
 * His lines a host still holds for a session it runs and judges (session-channel; experiment
 * `host_runs_sessions`): the leader's half of the per-message fence (reply-queued.ts) for those
 * sessions. The leader hands the host the rows of its queue (providers/host-judged-send.ts
 * takeLinesForHost) and from then on its own queue no longer has them, so without this every
 * message of his read as seen at the host's turn end, wherever it waited (review 2026-12-05, M2).
 *
 *   held     each row it hands is kept here (its id, its session, the thread its hint names, when
 *            it was queued), written to sessions.sqlite BEFORE the send (session_host_held), so a
 *            restart never forgets a row the host may still hold
 *   taken    a row leaves when the host says its CLI started the line that carries it
 *            (`session:user-line` rowIds, the CLI's own command lifecycle), or that it left the
 *            host's queue another way (`session:queue-left`, `session:queued-cancelled`)
 *   a turn   each turn end the host says (`session:result`, `session:turn-settled`) is copied when
 *            it is said, in the order the host's log has it (the bus calls subscribers in emit
 *            order, synchronously), under the event's trace: that turn's card lines read the copy
 *            (heldOnHost with the hook payload's traceId), never the ledger as it is when they
 *            run, which later facts of the same batch have already moved
 *
 * Fail closed: whenever the leader cannot say which rows the host's turn took, a thread is fenced
 * whole ('all', reply-queued.ts):
 *   threads  a host whose last report while running did not name SESSION_LINE_ROWS_CAP
 *            (session-channel/switch.ts), or a session whose engine has no line lifecycle (an ACP
 *            engine): each thread with a row held, whole, the others as read. A row leaves as
 *            above (every host service with a session channel says `session:user-line` with its
 *            rows); only an ACP engine's row also leaves when delivered, since it has no line
 *            start to say. A Claude CLI's delivery is its write into a CLI that may be busy:
 *            never read (review M2 round 1, F2 and F3)
 *   every    a turn end with no copy (one the leader says itself, as a restart's re-announced
 *            settle, sessions/report-phase.ts; or past COPIES_MAX host turn ends before its read), or
 *            a store that could not be read: every thread (ALL_THREADS). A turn end said late (read
 *            back long after it happened) is copied like any other: its facts come in the host's
 *            log order all the same, so its copy holds what the host held at that end (2026-12-08:
 *            a late end once reached no card line; now it does, org/turn-end-late.ts).
 *            Each such turn end logs one row (`why`), and so does each 'threads' one with a row held
 * A row the host never reports gone stays held (its thread or message stays fenced) until its
 * record is pruned (HELD_KEEP_MS, a day: the host's CLI takes its lines in order, so a row still
 * waiting a day after it was handed while that session's turns end is one the host never reports).
 *
 * Bounded: a row leaves on the facts above, when its session is deleted (`session:deleted`), and
 * when it is a day old (swept when the ledger is first read after a start, and on a hand-over at
 * most hourly: no clock of its own). A send that never reached the host takes its rows out again
 * (forgetHeldOnHost: they are back in this leader's queue, which fences them), and so does a
 * session taken back (forgetHostSession) or lines its host handed back. A row the host already said
 * it started or let go is never kept again (goneIds: its queue takes an id once).
 *
 * Gone marks: the host's facts that take a row mark it gone in the store inside the channel's apply
 * transaction (session-channel/held-gone.ts), so a leader that stops before the bus reaches this
 * reader, or restarts between a put-back and the re-delivery, still knows the row went. A marked row
 * stays a day (its `gone` time), and at most GONE_MAX of them (review 2026-12-05, M2 round 2, P5).
 *
 * Kept across a restart in sessions.sqlite (session_host_held, beside session_host_lines): a table
 * of the store the leader already keeps its hosts' hand-overs in, written before each send, so a
 * restart reads the rows back instead of reading every host session as unknown. An older release
 * never reads it.
 *
 * The leader only; a session this server runs reads its own queue (reply-queued.ts queuedLines).
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { eventData } from '../event-types.js';
import { log } from '../../logging/index.js';
import type { Database as DatabaseType } from '../../lib/sqlite.js';
import { prepared } from '../../lib/sqlite-prepared.js';
import { getDb, sessionTaskAndEngineInStore, transactionWhenFree } from '../session-db.js';
import { isAcpEngine } from '../agents/engine-registry.js';
import type { SessionRecord } from '../types.js';
import { parseHinted } from '../hints/hint-format.js';
import { noteLinesTaken } from '../../providers/lines-taken-since.js';
import { HELD_CHAT, queueKeyOf } from './reply-thread.js';
import type { QueuedMessage } from '../session-queue-store.js';
import type { QueuedLine } from './reply-queued.js';
import { hostServiceKeyOf, judgingHostOf } from '../sessions/judge-of.js';
import { registerMemoryHolder } from '../observability/memory-ledger.js';
import { goneIdsOf, noteHeldGoneIn } from '../session-channel/held-gone.js';

/** The key of a line that fences every thread (reply-queued.ts queuedUnread). */
export const ALL_THREADS = '*';
/** How long a held row is kept when its host never says it went (its message stays fenced until then). */
export const HELD_KEEP_MS = 24 * 3600_000;
const COPIES_MAX = 500;
/** The day-old rows are swept at most this often, on a hand-over (and once on the first read after a start). */
const SWEEP_EVERY_MS = 3600_000;
let sweptAt = 0;

interface HeldRow { id: string; sid: string; thread: string; at: string; kept: number }
/** By session, by row id. */
const held = new Map<string, Map<string, HeldRow>>();
let loaded = false;
/** Each host turn end's copy, by the event's trace, oldest first. */
const copies = new Map<string, { sid: string; rows: HeldRow[]; known: Known; why?: WholeWhy }>();
/** What the leader can say of a host session's held rows: which ones ('rows'), only which threads ('threads'), nothing ('every'). */
type Known = 'rows' | 'threads' | 'every';
/** Hosts whose last report names SESSION_LINE_ROWS_CAP (leader-boot.ts look); none: no host does. */
const reporters = new Set<string>();

/** A host's last report named SESSION_LINE_ROWS_CAP, or not (leader-boot.ts look). */
export function noteHostReportsLines(hostKey: string, reports: boolean): void {
  if (reports) reporters.add(hostKey);
  else reporters.delete(hostKey);
}

const ENGINE_MEMO_MAX = 5_000;
/** sid -> does its engine say each line's start (the CLI's command lifecycle; an ACP engine does not). */
const lifecycleOf = new Map<string, boolean>();

function engineSaysLines(sid: string): boolean {
  const memo = lifecycleOf.get(sid);
  if (memo !== undefined) return memo;
  let says = false;
  try { says = !isAcpEngine((sessionTaskAndEngineInStore(sid)?.engine ?? undefined) as SessionRecord['engine']); } catch { return false; }
  if (lifecycleOf.size >= ENGINE_MEMO_MAX) lifecycleOf.clear();
  lifecycleOf.set(sid, says);
  return says;
}

/** Does the host running `sid` say which rows each line its CLI starts carries? */
function linesKnown(sid: string, host: string): boolean {
  const key = hostServiceKeyOf(host);
  return (reporters.has(host) || (key !== null && reporters.has(key))) && engineSaysLines(sid);
}

const sentinel = (sid: string): QueuedLine => ({ id: '', sid, text: '', at: '' });

/** The store's held rows, read once (a few rows; the first read of the ledger after a start). */
function load(): void {
  if (loaded) return;
  loaded = true;
  const handle = getDb();
  if (!handle) return;
  try {
    const cut = Date.now() - HELD_KEEP_MS;
    const rows = prepared(handle, 'SELECT id, sid, thread, at, kept, gone FROM session_host_held WHERE COALESCE(gone, kept) > ? ORDER BY COALESCE(gone, 0), kept').all(cut) as Array<HeldRow & { gone: number | null }>;
    for (const { gone, ...r } of rows) {
      if (gone !== null) noteGone([r.id], gone);
      else rowsOf(r.sid).set(r.id, r);
    }
    void write((h) => { sweepStore(h, cut); });
  } catch (err) {
    log.session.warn('host-held lines: the store could not be read; every host session reads as unknown', { error: err instanceof Error ? err.message : String(err) });
    unreadable = true;
  }
}
let unreadable = false;

const rowsOf = (sid: string): Map<string, HeldRow> => {
  let m = held.get(sid);
  if (!m) { m = new Map(); held.set(sid, m); }
  return m;
};

let writes: Promise<unknown> = Promise.resolve();
/** Writes queued and not yet done (writeNow runs at once only behind none of them). */
let pending = 0;
const writeFailed = (err: unknown): void => {
  log.session.warn('host-held lines: a write failed', { error: err instanceof Error ? err.message : String(err) });
};
function write(fn: (handle: DatabaseType) => void): Promise<void> {
  pending++;
  const run = writes.then(() => (getDb() ? transactionWhenFree('held-lines.write', fn) : undefined)).then(() => undefined, writeFailed).finally(() => { pending--; });
  writes = run;
  return run;
}
/**
 * A gone mark: written before this returns when no write waits and the store is free (one small
 * update by key), so the ledger's own read after it, a restart's included, sees it; else queued
 * behind the waiting writes, in order.
 */
function writeNow(fn: (handle: DatabaseType) => void): void {
  if (pending > 0 || !getDb()) { void write(fn); return; }
  try {
    const r = transactionWhenFree('held-lines.write-now', fn);
    if (r instanceof Promise) { pending++; writes = r.then(() => undefined, writeFailed).finally(() => { pending--; }); }
  } catch (err) { writeFailed(err); }
}

/**
 * The leader hands `rows` to the host that runs `sid`: kept before they are sent (awaited), so a
 * restart never forgets a row the host may hold. Rows that are not his are not kept.
 */
export async function noteHeldOnHost(sid: string, rows: readonly Pick<QueuedMessage, 'id' | 'message' | 'enqueuedAt'>[]): Promise<void> {
  load();
  const now = Date.now();
  const kept: HeldRow[] = [];
  for (const r of rows) {
    const thread = queueKeyOf(parseHinted(r.message).hints);
    // A row its host already said it started or let go: the host will never queue it again (F1).
    if (thread !== undefined && !goneNow(r.id, now)) kept.push({ id: r.id, sid, thread, at: r.enqueuedAt, kept: now });
  }
  if (!kept.length) return;
  const sweep = now - sweptAt >= SWEEP_EVERY_MS;
  if (sweep) { sweptAt = now; sweepMemory(now); }
  for (const r of kept) rowsOf(sid).set(r.id, r);
  await write((handle) => {
    if (sweep) sweepStore(handle, now - HELD_KEEP_MS);
    // A row the store already marks gone (its fact's transaction ran before this reader heard it) stays gone.
    const put = prepared(handle, 'INSERT INTO session_host_held (id, sid, thread, at, kept) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET sid = excluded.sid, thread = excluded.thread, at = excluded.at, kept = excluded.kept WHERE session_host_held.gone IS NULL');
    for (const r of kept) put.run(r.id, r.sid, r.thread, r.at, now);
  });
}

/** Held rows and gone marks a day old leave the store, and gone marks past GONE_MAX (the newest stay). */
function sweepStore(handle: DatabaseType, cut: number): void {
  prepared(handle, 'DELETE FROM session_host_held WHERE COALESCE(gone, kept) <= ?').run(cut);
  prepared(handle, 'DELETE FROM session_host_held WHERE gone IS NOT NULL AND id NOT IN (SELECT id FROM session_host_held WHERE gone IS NOT NULL ORDER BY gone DESC LIMIT ?)').run(GONE_MAX);
}

/** Rows a day old leave memory too (the store's go in the same write). */
function sweepMemory(now: number): void {
  for (const [sid, rows] of held) {
    for (const [id, r] of rows) if (r.kept <= now - HELD_KEEP_MS) rows.delete(id);
    if (rows.size === 0) held.delete(sid);
  }
}

/** Every held row of these sessions leaves; a deleted session's gone marks go too (`marks`). */
function dropSessions(sids: readonly string[], marks: boolean): void {
  load();
  const had = marks ? [...sids] : sids.filter((sid) => held.delete(sid));
  for (const sid of had) held.delete(sid);
  if (had.length) void write((handle) => { const del = prepared(handle, marks ? 'DELETE FROM session_host_held WHERE sid = ?' : 'DELETE FROM session_host_held WHERE sid = ? AND gone IS NULL'); for (const sid of had) del.run(sid); });
}

/**
 * Row ids a host said it started or let go (its facts above), kept HELD_KEEP_MS: its queue takes an
 * id once (session-message-queue.ts onceById), so the same row handed again (a send whose answer was
 * lost after the host had started the line, then put back and sent again) is never queued there
 * again and never reported again; it must not be kept as held (review 2026-12-05, M2 round 1, F1).
 * Oldest first, at most GONE_MAX.
 */
const goneIds = new Map<string, number>();
const GONE_MAX = 20_000;

function noteGone(ids: readonly string[], now: number): void {
  for (const id of ids) { goneIds.delete(id); goneIds.set(id, now); }
  while (goneIds.size > GONE_MAX) goneIds.delete(goneIds.keys().next().value!);
}
const goneNow = (id: string, now: number): boolean => {
  const at = goneIds.get(id);
  return at !== undefined && now - at < HELD_KEEP_MS;
};

registerMemoryHolder({
  name: 'host-held-lines',
  // Rows by session (four short strings each), the turn-end copies (COPIES_MAX), the gone ids (GONE_MAX).
  budgetBytes: (GONE_MAX * 48 + COPIES_MAX * 400 + 20_000 * 200) * 2,
  read: () => ({ entries: goneIds.size + copies.size + [...held.values()].reduce((n, m) => n + m.size, 0), chars: goneIds.size * 48 + [...copies.values()].reduce((n, c) => n + 60 + c.rows.length * 120, 0) + [...held.values()].reduce((n, m) => n + m.size * 120, 0) }),
});

/**
 * A host fact took these rows (started, left its queue, cancelled): they leave, and are not kept
 * again. The store's mark: a channel fact's own transaction wrote it already (held-gone.ts); this
 * write marks the rest (an ACP delivery, a row kept after that transaction ran), never twice.
 */
function takeByHost(sid: string, ids: readonly string[]): void {
  if (!ids.length) return;
  const now = Date.now();
  noteGone(ids, now);
  const gone = take(sid, ids);
  noteLinesTaken(sid, gone.map((id) => ({ id, message: '', enqueuedAt: '' })));
  if (gone.length) writeNow((handle) => { noteHeldGoneIn(handle, sid, gone, now); });
}

/** Out of memory; the ids that were held there. */
function take(sid: string, ids: readonly string[]): string[] {
  if (!ids.length) return [];
  load();
  const mine = held.get(sid);
  const gone = ids.filter((id) => mine?.delete(id));
  if (mine && mine.size === 0) held.delete(sid);
  return gone;
}

/**
 * Rows that never reached the host after all (its send failed and they went back into this leader's
 * queue, which fences them again: host-judged-send.ts putBack; a resume the host refused): they leave.
 */
export function forgetHeldOnHost(sid: string, ids: readonly string[]): void {
  const back = take(sid, ids);
  if (back.length) void write((handle) => { const del = prepared(handle, 'DELETE FROM session_host_held WHERE id = ? AND gone IS NULL'); for (const id of back) del.run(id); });
}

/** The session is the leader's again (a hand-over taken back: host-handover.ts takeStartBack): its rows leave. */
export function forgetHostSession(sid: string): void {
  dropSessions([sid], false);
}

/** The bus subscriber: synchronous, so each fact moves the ledger in the order the host's log has it. */
export function onHostFact(event: BusEvent): void {
  if (event.name === EventNames.SESSION_DELETED) {
    dropSessions(eventData<'session:deleted'>(event)?.sessionIds ?? [], true);
    return;
  }
  if (event.source !== 'host-channel') return;
  switch (event.name) {
    case EventNames.SESSION_USER_LINE:
    case EventNames.SESSION_QUEUE_LEFT:
    case EventNames.SESSION_QUEUED_CANCELLED: {
      // One rule with the channel's transaction (held-gone.ts goneIdsOf).
      const d = event.data as { sessionId?: string };
      if (d?.sessionId) takeByHost(d.sessionId, goneIdsOf(event.name, event.data));
      return;
    }
    case EventNames.SESSION_MESSAGES_DELIVERED: {
      // An engine with no line lifecycle (ACP): its rows leave when delivered, their threads fenced
      // whole till then. For every other engine the delivery is only the write into a CLI that may
      // be busy, whatever the host's report says: never read (review M2 round 1, F2 and F3).
      const d = eventData<'session:messages-delivered'>(event);
      if (!engineSaysLines(d.sessionId)) takeByHost(d.sessionId, d.messageIds ?? []);
      return;
    }
    case EventNames.SESSION_RESULT:
    case EventNames.SESSION_TURN_SETTLED: {
      const d = event.data as { sessionId?: string };
      if (!d?.sessionId) return;
      load();
      const host = judgingHostOf(d.sessionId);
      const why: WholeWhy | undefined = unreadable ? 'unreadable' : !host ? 'no_host' : linesKnown(d.sessionId, host) ? undefined : 'no_line_rows';
      const known: Known = why === undefined ? 'rows' : why === 'no_line_rows' ? 'threads' : 'every';
      copies.set(event.traceId, { sid: d.sessionId, rows: [...(held.get(d.sessionId)?.values() ?? [])], known, ...(why ? { why } : {}) });
      if (copies.size > COPIES_MAX) copies.delete(copies.keys().next().value!);
      return;
    }
    default:
  }
}

/**
 * Lines in reply-queued.ts's shape, by thread. A line no message can be (the sentinel: no id, no
 * words) fences its thread whole: on each thread with a row for 'threads', on every thread for 'every'.
 * His held chat (HELD_CHAT) is on no thread to fence, so only a host that says which rows it holds names it.
 * `atEnd`: `rows` are a turn end's copy. A row such a host still held then went to no turn before it, so
 * that turn never saw it (`later`), whatever has answered it since: after a cut link the answer of the
 * next turn can be stored before this end's words are filed. An engine with no line lifecycle (ACP) lets a
 * row go as it is delivered, so one still held went to no turn either; an older host that names no rows cannot say.
 */
function asLines(sid: string, rows: readonly HeldRow[], known: Known, atEnd = false): Map<string, QueuedLine[]> {
  const out = new Map<string, QueuedLine[]>();
  for (const r of rows) {
    if (r.thread === HELD_CHAT && known !== 'rows') continue;
    const lines = out.get(r.thread) ?? [];
    lines.push({ id: r.id, sid, text: '', at: r.at, ...(atEnd && (known === 'rows' || (known === 'threads' && !engineSaysLines(sid))) ? { later: true as const } : {}) });
    out.set(r.thread, lines);
  }
  if (known === 'threads') for (const lines of out.values()) lines.push(sentinel(sid));
  if (known === 'every') out.set(ALL_THREADS, [sentinel(sid)]);
  return out;
}

/** Why a turn end fenced every thread, or each thread with a row whole (the log row below). */
type WholeWhy = 'no_copy' | 'unreadable' | 'no_host' | 'no_line_rows';
const fencedWhole: Record<WholeWhy, number> = { no_copy: 0, unreadable: 0, no_host: 0, no_line_rows: 0 };
/** Traces already logged (one row per turn end, however many readers ask). */
const logged = new Set<string>();

/** One row per turn end the leader fenced whole, ids and counts only, so production can count them. */
function noteWhole(trace: string, sid: string, why: WholeWhy, threads: number | 'every'): void {
  if (logged.has(trace)) return;
  if (logged.size >= COPIES_MAX) logged.clear();
  logged.add(trace);
  fencedWhole[why]++;
  log.session.info('host-held lines: a host turn end fenced whole', { sessionId: sid, trace, why, threads });
}

/** Tests only: how many host turn ends were fenced whole, by why. */
export function fencedWholeForTesting(): Readonly<Record<WholeWhy, number>> { return { ...fencedWhole }; }

/**
 * The lines the host held for `sid` at the turn end whose event had `trace` (its copy), or, with no
 * trace (a read between turn ends: the status question, the Stop check, a thread_update), as the
 * ledger stands now. A host that does not report line starts: each thread with a row, whole. Unknown
 * (no copy of that turn end, a store that could not be read): every thread (ALL_THREADS).
 */
export function heldOnHost(sid: string, hostId: string, trace?: string): Map<string, QueuedLine[]> {
  load();
  if (trace !== undefined) {
    const c = copies.get(trace);
    if (!c || c.sid !== sid) { noteWhole(trace, sid, 'no_copy', 'every'); return asLines(sid, [], 'every'); }
    if (c.why === 'no_line_rows' && c.rows.length) noteWhole(trace, sid, c.why, new Set(c.rows.map((r) => r.thread)).size);
    else if (c.why && c.why !== 'no_line_rows') noteWhole(trace, sid, c.why, 'every');
    return asLines(sid, c.rows, c.known, true);
  }
  return asLines(sid, [...(held.get(sid)?.values() ?? [])], unreadable ? 'every' : linesKnown(sid, hostId) ? 'rows' : 'threads');
}

/** The rows hosts still hold, by session: their ids, no words of theirs (reply-queued.ts sessionsOn). */
export function rowsHeldOnHosts(): Array<[string, Array<{ id: string; message: string }>]> { load(); return [...held].map(([sid, rows]) => [sid, [...rows.keys()].map((id) => ({ id, message: '' }))]); }

const SUBSCRIBER = 'host-held-lines';

/** On the leader while any host runs its sessions (leader-boot.ts). */
export function startHostHeldLines(): () => void {
  bus.subscribe(SUBSCRIBER, onHostFact, { global: true, interest: [EventNames.SESSION_DELETED, EventNames.SESSION_USER_LINE, EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_QUEUE_LEFT, EventNames.SESSION_QUEUED_CANCELLED, EventNames.SESSION_RESULT, EventNames.SESSION_TURN_SETTLED] });
  return () => bus.unsubscribe(SUBSCRIBER);
}

/** Tests only: forget the ledger, as a restart does (the store keeps its rows). */
export function resetHostHeldForTesting(): void {
  held.clear(); copies.clear(); lifecycleOf.clear(); reporters.clear(); logged.clear(); goneIds.clear(); loaded = false; unreadable = false; sweptAt = 0;
  for (const k of Object.keys(fencedWhole) as WholeWhy[]) fencedWhole[k] = 0;
}
