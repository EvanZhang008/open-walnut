/**
 * When each session's latest turns ended (its last onTurnComplete), in memory: the report's phase
 * write never goes over a move made after it (sessions/report-phase.ts), and a line yields to a
 * thread_update its session called in the turn the line is about (org/reply-card-op.ts). The check
 * before a turn's end (org/reply-card-stop.ts) reads the same map. A few ends are kept per session,
 * so a status answer, which comes after the turn it is about, finds when that turn began
 * (turnBegan). A restart empties it; the session record's `turnEnds`, which only a turn's end
 * writes (persistTurnEnd), is read with it (turnBegan, latestEnd, recordedEndBefore). Never the stored report: a
 * task_report_set or a watch answer stores one mid-turn (review 2026-12-02).
 */
import type { SessionRecord } from '../types.js';

const ended = new Map<string, number[]>();
const MAX = 500;
/** Ends kept per session: the status answer asks only about the turn that just ended, or one before it. */
const KEPT = 4;

/** When the session's latest turn ended, if this server saw it. */
export function lastTurnEnd(sessionId: string): number | undefined {
  const all = ended.get(sessionId);
  return all?.[all.length - 1];
}

/**
 * Two ends of one session closer than this are one turn's end heard twice: the turn-end hook can
 * run more than once for one turn (session-hooks/derive/session.ts: its result, and a settle a
 * snapshot or a reconcile saw; every builtin on that point tolerates a repeat). Production
 * 2026-12-02: 14 of 25 turn ends were recorded twice, 13 to 54 ms apart (which event the second
 * hearing was is not established); the second made the turn look 54 ms long, so the op the turn
 * had called read as an older turn's and a status answer's line went on top of its summary. A
 * fact read back late is dated when it happened, so it falls on its first hearing too. Two real
 * turns that close read as one, which only widens the turn (the op stands, the line is told).
 */
export const SAME_END_MS = 2_000;

/** Ends in order with an end heard twice kept once, as its first hearing. Pure. */
function oneEach(sorted: readonly number[]): number[] {
  const out: number[] = [];
  for (const e of sorted) if (!out.length || e - out[out.length - 1] >= SAME_END_MS) out.push(e);
  return out;
}

/**
 * A turn of the session ended at `at`: answers when the one before it ended, if known. Kept in
 * order, so a late end goes in its place; an end heard again a moment later (SAME_END_MS) is the
 * end already kept, and answers the same.
 */
export function noteTurnEnd(sessionId: string, at: number, said = true): number | undefined {
  noteMute(sessionId, at, said);
  const all = oneEach([...(ended.get(sessionId) ?? []).filter((e) => e !== at), at].sort((x, y) => x - y));
  // The newest last, so only the session silent the longest is forgotten (a whole-map clear gave
  // every session one turn with no bound: review 2026-12-02).
  ended.delete(sessionId);
  ended.set(sessionId, all.slice(-KEPT));
  while (ended.size > MAX) ended.delete(ended.keys().next().value!);
  // The end `at` stands for: itself, or its first hearing.
  let i = all.length - 1;
  while (i > 0 && all[i] > at) i -= 1;
  return i > 0 ? all[i - 1] : undefined;
}

/** Ends of each session that said nothing (cut off, failed, no words): the newest KEPT, in memory. */
const mute = new Map<string, number[]>();
const near = (a: number, b: number): boolean => Math.abs(a - b) < SAME_END_MS;

/** Whether a turn's end had words: one that failed or said nothing answered no message of his, and leaves them to the next end (org/thread-chat-first.ts hadWords). Pure. */
export const endSaid = (end: { result?: string; replies?: readonly string[]; endedOnError?: boolean }): boolean =>
  !end.endedOnError && (!!end.result?.trim() || !!end.replies?.some((r) => r.trim()));

/** The end heard at `at` had words (`said`), or none: one hearing with words is enough for the end. */
function noteMute(sessionId: string, at: number, said: boolean): void {
  const was = mute.get(sessionId) ?? [];
  const now = said ? was.filter((m) => !near(m, at)) : (ended.get(sessionId) ?? []).some((e) => near(e, at)) ? was : [...was, at].slice(-KEPT);
  mute.delete(sessionId);
  if (now.length) mute.set(sessionId, now);
  while (mute.size > MAX) mute.delete(mute.keys().next().value!);
}

/** endsOf, without the ends known to have said nothing: each of these may have answered a message of his. */
export function answeringEnds(sessionId: string, rec: Pick<SessionRecord, 'turnEnds'> | null | undefined): number[] {
  const none = mute.get(sessionId) ?? [];
  return endsOf(sessionId, rec).filter((e) => !none.some((m) => near(m, e)));
}

/**
 * When a turn the hook heard end at `heardAt` really ended, for the bound. A settle has no result
 * of its own: a snapshot, a reconcile or a restart saw the session idle (the restart's ask for a
 * report it lost comes minutes after the turn: sessions/report-phase.ts), so it is dated when the
 * session went idle, as its record says, never when it was heard. It then falls on the end that
 * turn's result already noted (SAME_END_MS) instead of adding one. A record that does not read
 * idle, or holds no usable time, leaves it at `heardAt`. Pure.
 */
export function settledEndAt(rec: Pick<SessionRecord, 'process_status' | 'last_status_change'> | null | undefined, heardAt: number): number {
  const idleAt = rec?.process_status === 'idle' ? Date.parse(rec.last_status_change ?? '') : NaN;
  return Number.isFinite(idleAt) && idleAt <= heardAt ? idleAt : heardAt;
}

/** Every end known of the session, oldest first, each once: this server's memory and the record's `turnEnds`. Pure but for the memory. */
function endsOf(sessionId: string, rec: Pick<SessionRecord, 'turnEnds'> | null | undefined): number[] {
  const stored = [rec?.turnEnds?.last, rec?.turnEnds?.prev].map((v) => Date.parse(v ?? '')).filter(Number.isFinite);
  // A record written before SAME_END_MS may hold one end twice as its `last` and `prev`: read once here too.
  return oneEach([...new Set([...(ended.get(sessionId) ?? []), ...stored])].sort((x, y) => x - y));
}

/**
 * When the turn an answer about `endedMs` is about began (review 2026-12-02, round 3). That turn is
 * the one whose end is the latest end known at or before `endedMs` (its own end: the caller may hand
 * the hook's exact end, a status change a moment later, a reconnect time or "now"); it began at the
 * end before that one. No end at or before `endedMs`, or none before it: undefined, and the op stands.
 * An end never noted only widens the turn (the latest known is then older), never narrows it.
 */
export function turnBegan(sessionId: string, rec: Pick<SessionRecord, 'turnEnds'> | null | undefined, endedMs: number): number | undefined {
  const upTo = endsOf(sessionId, rec).filter((e) => e <= endedMs);
  return upTo.length > 1 ? upTo[upTo.length - 2] : undefined;
}

/** The end, as recorded, of the turn an answer about `endedMs` is about (turnBegan: the caller may hand a later time); `endedMs` with none known. */
export function turnEndOf(sessionId: string, rec: Pick<SessionRecord, 'turnEnds'> | null | undefined, endedMs: number): number {
  return endsOf(sessionId, rec).filter((e) => e <= endedMs).at(-1) ?? endedMs;
}

/** The latest end known of the session (memory, then the record): where a turn still running began. */
export function latestEnd(sessionId: string, rec: Pick<SessionRecord, 'turnEnds'> | null | undefined): number | undefined {
  const all = endsOf(sessionId, rec);
  return all[all.length - 1];
}

/**
 * The latest end the session record holds that is before `beforeMs` (Infinity: the latest), or
 * undefined. Pure.
 */
export function recordedEndBefore(rec: Pick<SessionRecord, 'turnEnds'> | null | undefined, beforeMs = Infinity): number | undefined {
  const ends = [rec?.turnEnds?.last, rec?.turnEnds?.prev].map((v) => Date.parse(v ?? '')).filter((v) => Number.isFinite(v) && v < beforeMs);
  return ends.length ? Math.max(...ends) : undefined;
}

/** Keep this turn's end (and the one before it) on the session record, for after a restart. Never throws. */
export async function persistTurnEnd(sessionId: string, at: number, prev: number | undefined): Promise<void> {
  try {
    const { updateSessionRecord } = await import('../session-tracker.js');
    await updateSessionRecord(sessionId, { turnEnds: { last: new Date(at).toISOString(), ...(prev !== undefined ? { prev: new Date(prev).toISOString() } : {}) } });
  } catch { /* a session with no record keeps none: the op stands for its first turn after a restart */ }
}

/**
 * An end said while background work is still open (session-hooks/builtins.ts, a withheld end): it is no recorded end of the
 * session, for the turn's own end comes with that work, yet its card lines are read, so what is written after it is of the next
 * turn (2026-12-28: every such end read as one turn, and two drafts of one letter stood in one message). `id`: its last chat
 * message, by which the same end read again is known, after a restart too (SessionRecord.openEnds). `since`: when the end before it was.
 */
export type OpenEnd = NonNullable<SessionRecord['openEnds']>[number];
const open = new Map<string, OpenEnd[]>();

type EndsRecord = Pick<SessionRecord, 'turnEnds' | 'openEnds'> | null | undefined;
const isoOf = (ms: number | undefined): string | undefined => (ms === undefined ? undefined : new Date(ms).toISOString());
const latestOf = (...at: Array<string | undefined>): string | undefined => at.filter((x): x is string => !!x).sort().at(-1);

/** The session's ends with work still open, oldest first: this server's memory and its record's. Pure but for the memory. */
function openEndsOf(sessionId: string, rec: EndsRecord): OpenEnd[] {
  const all = new Map([...(rec?.openEnds ?? []), ...(open.get(sessionId) ?? [])].map((e) => [e.at, e]));
  return [...all.values()].sort((a, b) => a.at.localeCompare(b.at)).slice(-KEPT);
}

/** When the session's latest end before `before` was, of either kind: where the turn that runs then began, for what its lines join (org/reply-card-op.ts). `rec` none: this server's memory alone. */
export function lastEndRead(sessionId: string, rec: EndsRecord, before: string): string | undefined {
  return latestOf(isoOf(endsOf(sessionId, rec).filter((e) => e < Date.parse(before)).at(-1)), openEndsOf(sessionId, rec).filter((e) => e.at < before).at(-1)?.at);
}

/** One end whose words are read now: when it was, when the end before it was, and whether a later one was read already. */
export interface ReadEnd { at: string; since?: string; older?: true }

/**
 * The end at `at` is read now. `id`: its last chat message. `prev`: when the session's recorded end before it was, where the
 * caller knows. `reread`: other words of the turn the end before it read, so it began where that one did. One with work still
 * open (`open`) is kept, and read again it is the end it was. Pure but for the memory and the record.
 */
export function noteEndRead(sessionId: string, end: { at: string; id?: string; prev?: string; open?: boolean; reread?: boolean }, rec: EndsRecord): ReadEnd {
  const known = openEndsOf(sessionId, rec), was = end.id ? known.find((e) => e.id === end.id) : undefined;
  if (was) {
    // The session's own end can say the last of these over: it is that turn, and it stays an end of its own time.
    const older = known.some((e) => e.at > was.at) || (!!end.open && (latestEnd(sessionId, rec) ?? 0) > Date.parse(was.at));
    return { at: end.open ? was.at : end.at, ...(was.since ? { since: was.since } : {}), ...(older ? { older: true } : {}) };
  }
  const last = known.filter((e) => e.at < end.at).at(-1), goesOn = !!end.reread && !!last && !(end.prev && end.prev > last.at);
  const since = goesOn ? last!.since : end.prev || !end.open ? latestOf(end.prev, last?.at) : lastEndRead(sessionId, rec, end.at);
  if (end.open) {
    const kept = [...known, { at: end.at, ...(end.id ? { id: end.id } : {}), ...(since ? { since } : {}) }].slice(-KEPT);
    open.delete(sessionId);
    open.set(sessionId, kept);
    while (open.size > MAX) open.delete(open.keys().next().value!);
    void persistOpenEnds(sessionId, kept);
  }
  return { at: end.at, ...(since ? { since } : {}) };
}

async function persistOpenEnds(sessionId: string, openEnds: OpenEnd[]): Promise<void> {
  try {
    const { updateSessionRecord } = await import('../session-tracker.js');
    await updateSessionRecord(sessionId, { openEnds });
  } catch { /* a session with no record keeps none: its next end reads as its first after a restart */ }
}

/** Tests only (and the triage reset): forget every turn end, as a restart does. */
export function resetTurnEnds(): void {
  ended.clear(); mute.clear();
  open.clear();
}
