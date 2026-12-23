/**
 * A card flagged Outdated (experiment threads_organize, the stale action): its agent was asked to
 * bring its words up to date and answered instead that they no longer hold, in one line of why. Stored
 * as the thread's `outdated` record and nothing else: it never closes or moves the card and marks
 * nothing read. A person may take it off too.
 *
 * The flag holds only while the card is open and the node wrote nothing on it since (outdatedHolds):
 * a new answer or a new summary of the node means its words are current again, and a close ends it.
 * Walnut drops a record that no longer holds when the thread is written: both stores put a thread a
 * write changed through threads-model.ts normalizeThread (the JSON one at its next read, the database
 * one before it stores it), and updateThread drops it in the same write. A reader that holds an
 * older copy asks outdatedOf.
 *
 * Pure, no node-only import: the web reads it by relative path, as it reads thread-compact.ts.
 */
import type { ThreadWriter } from '../thread-message-types.js';

export const OUTDATED_WHY_MAX = 200;
/** A flag and a close in one call are refused, by the thread's own write and by the flag's check alike: a closed thread carries no flag. */
export const OUTDATED_WITH_CLOSE = 'outdated and close cannot go together: an outdated thread stays open for him to see.';

/** Why its words no longer hold, when it was flagged, and who flagged it. */
export interface ThreadOutdated { why: string; at: string; by: ThreadWriter }

/** A thread as the rule reads it: the stored thread and the web's copy both are. */
export interface OutdatedShape {
  closed?: unknown;
  outdated?: ThreadOutdated;
  replyAt?: string;
  messages: ReadonlyArray<{ answer?: { at: string } }>;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A patch's `outdated` as it is stored: one line, cut to OUTDATED_WHY_MAX; null takes the flag off; undefined is no valid value. Pure. */
export function outdatedWhyOf(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (!isStr(raw)) return undefined;
  const line = oneLine(raw);
  return line ? line.slice(0, OUTDATED_WHY_MAX) : null;
}

/** A record as read from disk: kept only whole. Pure. */
export function validOutdated(v: unknown): ThreadOutdated | undefined {
  const x = v as Partial<ThreadOutdated> | null | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.why) || !oneLine(x.why) || !isStr(x.at) || !Number.isFinite(Date.parse(x.at)) || !isStr(x.by)) return undefined;
  return { why: oneLine(x.why).slice(0, OUTDATED_WHY_MAX), at: x.at, by: x.by as ThreadWriter };
}

/** When the node last wrote words on `t`: its summary's time or its newest answer's, '' with none. Pure. */
export function nodeWordsAt(t: Pick<OutdatedShape, 'replyAt' | 'messages'>): string {
  let at = t.replyAt ?? '';
  for (const m of t.messages) if (m.answer && m.answer.at > at) at = m.answer.at;
  return at;
}

/** The flag still stands: the card is open and the node wrote nothing on it since. Pure. */
export function outdatedHolds(t: OutdatedShape): boolean {
  return !!t.outdated && !t.closed && !(nodeWordsAt(t) > t.outdated.at);
}

/** The flag as a card draws it, or undefined: only one that holds. Pure. */
export function outdatedOf(t: OutdatedShape): ThreadOutdated | undefined {
  return outdatedHolds(t) ? t.outdated : undefined;
}

/** `t` as read from disk: its record whole and still standing, else without one. Pure. */
export function withValidOutdated<T extends OutdatedShape>(t: T): T {
  if (t.outdated === undefined) return t;
  const kept = validOutdated(t.outdated);
  if (kept && outdatedHolds({ ...t, outdated: kept })) return { ...t, outdated: kept };
  const { outdated: _gone, ...rest } = t;
  return rest as T;
}
