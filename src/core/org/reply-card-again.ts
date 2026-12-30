/**
 * A refused card line this conversation read whole already (reply-card-told.ts): the same refusal at a
 * later turn's end is one short line, not the whole text again (2026-12-30, measured over six days: on
 * one lead 12 of 45 such notices, on a VP 12 of 24, named a thread told of within the half hour).
 *
 * The same refusal is the same record (refusalMark): its kind, thread and key, the ask its line named and
 * the reason the store or the reader gave, equal as given. Nothing here reads what a line means.
 *
 * Only the kinds shortOf lists have a short form: those of which it is true and says all there is to do.
 * Any other is told whole every time, a new kind too.
 *
 * Read whole means delivered: the mark is kept once a queued message, a note or a question's row carried
 * the whole text (sessions/status-riding.ts, kept over a restart), never when the line is put to ride: one
 * dropped before it rode, or whose queued row was taken back unread (forgetRefusalsTold), was never read. The
 * mark holds the session, its last compaction and its rewinds, so a new conversation reads it whole again.
 *
 * The Stop check says an unreadable line in the turn itself (reply-card-stop.ts), in the same words. Once
 * the turn went on after the message it judged, they were read, and the turn's end says the line that
 * still fails short. A hook that timed out at the CLI leaves that message the turn's last: told whole.
 */
import { createHash } from 'node:crypto';
import type { SessionRecord } from '../types.js';
import { forgetLinesTold, lineToldUnder } from '../sessions/status-riding.js';
import type { LineRefusal } from './reply-card-told.js';

export type ConversationRecord = Pick<SessionRecord, 'lastCompactUuid' | 'inPlaceRewinds'> | null | undefined;

const RIDE_PREFIX = 'card-line:';
/** The riding item of one thread and reason (and part, for a kind whose refusals of one line ride apart). */
export const rideKey = (r: LineRefusal): string => `${RIDE_PREFIX}${r.thread ?? r.key}:${r.kind}${r.rideApart ? `:${r.rideApart}` : ''}`;

const AS_BEFORE = 'the reason is the one you were told before';

/** What stands for `r` once the conversation read it whole; null: it has no short form, and is told whole every time. Pure. */
export function shortOf(r: LineRefusal): string | null {
  const t = r.thread;
  // `more`: its reason also says where words of the line went, or what else did not happen.
  if (!t || r.notice || r.more) return null;
  switch (r.kind) {
    case 'needs': return `the decision on ${t} was not put to him: ${AS_BEFORE}. He does not see it until its line is written with that fixed.`;
    case 'unread': return r.asks ? `a decision line for ${t} was not read: ${AS_BEFORE}. He does not see what it asks until it is written with that fixed.`
      : `a card line for ${t} was not read: ${AS_BEFORE}.`;
    case 'close': return `${t} was not closed: ${AS_BEFORE}.`;
    case 'under': return `${t} was not put under another thread: ${AS_BEFORE}.`;
    case 'merge': return `${t} was not merged: ${AS_BEFORE}.`;
    case 'yielded': return r.question || r.unheard ? null : `${t}: your thread_update stands, so this card line was not written, as you were told before.`;
    default: return null;
  }
}

/** This refusal in this conversation: equal while the same mistake repeats. Pure. */
export function refusalMark(sid: string, r: LineRefusal, record: ConversationRecord): string {
  const same = [r.kind, r.thread ?? '', r.key, r.reason, r.ask ?? '', !!r.unbounded, !!r.asks];
  return createHash('sha256').update(JSON.stringify([sid, record?.lastCompactUuid ?? '', record?.inPlaceRewinds?.length ?? 0, ...same])).digest('hex').slice(0, 24);
}

/** A day after it was read whole: whole again. */
export const WHOLE_AGAIN_MS = 24 * 3_600_000;

/** The conversation read this very refusal whole within the day, and no other of its thread and kind since. */
export function readWhole(sid: string, ride: string, mark: string, now: number): boolean {
  const was = lineToldUnder(sid, ride);
  return was?.key === mark && now - was.at <= WHOLE_AGAIN_MS;
}

/** A queued row was taken back before the session read it, or its context was dropped: called beside every forgetStandingLines (hints/standing-lines.ts). */
export const forgetRefusalsTold = (sid: string): void => forgetLinesTold(sid, RIDE_PREFIX);

/** Per session: the unreadable lines its running turn's Stop check sends back (their refusal keys), and the message it judged. In memory. */
const stopSent = new Map<string, { judged: string; keys: ReadonlySet<string> }>();
const STOP_SENT_MAX = 500;

/** `judged`: the turn's last message so far; `lines`: the card lines the hook read, which it must hold (else the server has not heard it whole yet, and nothing is known). */
export function noteStopSent(sid: string, judged: string | undefined, lines: readonly string[], keys: readonly string[]): void {
  stopSent.delete(sid);
  if (!keys.length || !lines.length || !judged || !lines.every((l) => judged.includes(l))) return;
  stopSent.set(sid, { judged, keys: new Set(keys) });
  if (stopSent.size > STOP_SENT_MAX) stopSent.delete(stopSent.keys().next().value!);
}

/** The keys the Stop check sent back that the session read, taken once: the turn (`replies`, oldest first) went on after the message it judged. */
export function stopSentRead(sid: string, replies: readonly string[] = []): ReadonlySet<string> {
  const at = stopSent.get(sid);
  stopSent.delete(sid);
  // startsWith: that message may have gone on for a few words when it was judged.
  const isIt = (text: string) => !!at && text.startsWith(at.judged);
  return at && replies.some(isIt) && !isIt(replies.at(-1)!) ? at.keys : new Set();
}

/** Tests only. */
export function resetStopSent(): void { stopSent.clear(); }
