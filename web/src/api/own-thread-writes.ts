/**
 * His own writes to a thread, known in the one place every write of this page passes (client.ts
 * `request`), so a card he acted on never waits behind a dot (components/org/useFeedHold.ts: a move
 * his own action caused lands at once; only a move someone else caused waits).
 *
 * ONE rule, with no list of buttons: a write of his frees every thread it names, in its address or in
 * what it sends (an Unsnooze, an Acknowledge, an Undo, a reply, a choice, a close, a reopen, a drag
 * all name their thread), from the moment it is sent until OWN_MOVE_MS after its answer. A write to a
 * Threads list or to a letter that names no thread (a sweep's Undo, a letter's answer) frees every
 * card for that time: which cards it moves is the server's to say. A key added later is covered as
 * long as it writes through the client (guard: tests/web/own-thread-writes-guard.test.ts).
 */

/** A thread's id wherever a write names it (core/org/threads-model.ts THREAD_ID_RE, unanchored). */
const NAMED = /\bth-[a-f0-9]{6,32}\b/g;
/** A write to a Threads list (a node's, the sweep's, a compaction's) or to a letter. */
const LIST_WRITE = /\/threads(?:[-/?]|$)|\/human-inbox\//;
/** Every card: a list write that names none. */
const ALL = '*';

/** How long after a write's answer its cards still land at once: the read that shows the move comes within it. */
export const OWN_MOVE_MS = 8_000;

const until = new Map<string, number>();
const listeners = new Set<() => void>();

/** The threads a write names (`*`: every card); empty when it is no write to a thread. Pure. */
export function threadsNamed(path: string, body?: unknown): string[] {
  let sent = '';
  if (typeof body === 'string') sent = body;
  else if (body && typeof body === 'object') { try { sent = JSON.stringify(body) ?? ''; } catch { sent = ''; } }
  const ids = new Set(`${path} ${sent}`.match(NAMED) ?? []);
  if (!ids.size && LIST_WRITE.test(path)) ids.add(ALL);
  return [...ids];
}

/** A write of his naming `ids` was sent, or was answered: their cards land at once until OWN_MOVE_MS from now. */
export function noteOwnWrite(ids: readonly string[], now: number = Date.now()): void {
  if (!ids.length) return;
  for (const [id, end] of until) if (end <= now) until.delete(id);
  for (const id of ids) until.set(id, now + OWN_MOVE_MS);
  for (const fn of [...listeners]) fn();
}

/** A move of this thread's card now is his own: he wrote to it a moment ago. */
export function ownMove(id: string, now: number = Date.now()): boolean {
  return (until.get(id) ?? 0) > now || (until.get(ALL) ?? 0) > now;
}

/** Told at each write of his to a thread (a card already waiting may land now). */
export function onOwnWrite(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Forget every write (tests). */
export function forgetOwnWrites(): void { until.clear(); }
