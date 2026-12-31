/**
 * His lines whose words Walnut gave a session itself, before the session's own queue did: a refusal that quotes one and says to
 * answer it first (thread-return.ts), and a thread_get that showed it whole. What the session writes next may answer such a line,
 * though its row still waits (2026-12-28: a decision was refused for a line with no answer, and the answer that followed did not
 * count, so in that turn the agent could not get past the refusal).
 *
 * Kept in memory only, never on the thread or the queue: a restart forgets it, the row then reaches the session as his message, and
 * a refusal in between quotes it again. Read by the one rule for "has the session this line" (reply-queued.ts).
 */
import type { ThreadMessage } from './thread-message-types.js';

type Line = Pick<ThreadMessage, 'id' | 'key' | 'delivery'>;

/** The most lines kept for a session, and the most sessions: the oldest go first. */
const LINES_MAX = 200, SESSIONS_MAX = 500;
/** By session, by line id: when it was first given its words (ms). */
const told = new Map<string, Map<string, number>>();
const NONE: ReadonlySet<string> = new Set();

/** The session `sid` was given the words of `lines`. */
export function noteLinesTold(sid: string | undefined, lines: readonly Line[]): void {
  if (!sid || !lines.length) return;
  const its = told.get(sid) ?? new Map<string, number>(), now = Date.now();
  told.delete(sid); told.set(sid, its);
  for (const m of lines) for (const id of [m.id, m.key, m.delivery?.queued]) if (id) { const first = its.get(id) ?? now; its.delete(id); its.set(id, first); }
  while (its.size > LINES_MAX) its.delete(its.keys().next().value!);
  while (told.size > SESSIONS_MAX) told.delete(told.keys().next().value!);
}

/**
 * The ids `sid` was given the words of: his messages', and their queue rows'. `by`: a turn's end, for what that turn was given;
 * words shown to a later turn were not in it, though its end may be filed after them (a cut link brings it late).
 */
export function linesToldTo(sid: string | undefined, by?: string): ReadonlySet<string> {
  const its = sid ? told.get(sid) : undefined;
  if (!its?.size) return NONE;
  const end = by ? Date.parse(by) : NaN;
  return new Set(Number.isNaN(end) ? its.keys() : [...its].flatMap(([id, at]) => (at <= end ? [id] : [])));
}

/** His messages a refusal quotes whole (threads-model.ts ThreadError `gives`). */
export const givenBy = (err: unknown): readonly Line[] => (err as { gives?: readonly Line[] } | null | undefined)?.gives ?? [];

/** Tests only. */
export const resetLinesTold = (): void => told.clear();
