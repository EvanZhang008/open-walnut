/**
 * What a chat of a session last read of its replies as written (components/sessions/written-replies.tsx),
 * kept for the next chat of the same session: the person goes back and forth between a few chats,
 * and each open read them all anew (2026-12-19, task 9bceb9f2).
 *
 * Bounded twice: by sessions (KEPT_SESSIONS, the oldest kept goes first) and by the characters it
 * holds (KEPT_CHARS: a session's replies as written may be long, and ten of them are not bounded
 * by their count alone). A read larger than the cap by itself is not kept.
 * Dropped with the session's other caches (session-cache.ts clearSessionCaches: a transcript
 * rewritten in place, where a row may keep its lengths and not its words).
 *
 * No import of the app's own: the session cache imports this, and a hook's test loads it alone.
 */

/** Sessions whose reads are kept: the chats a person goes back and forth between. */
export const KEPT_SESSIONS = 10;
/** Characters the kept reads hold at most, all sessions together (about 8 MB as JS strings). */
export const KEPT_CHARS = 4_000_000;

const kept = new Map<string, { value: unknown; chars: number }>();
let total = 0;

function drop(sessionId: string): void {
  const entry = kept.get(sessionId);
  if (!entry) return;
  total -= entry.chars;
  kept.delete(sessionId);
}

/** Keeps a session's read (`chars`: the characters it holds), as the newest; the oldest go past the caps. */
export function keepWrittenRead<T>(sessionId: string, value: T, chars: number): void {
  drop(sessionId);
  if (chars > KEPT_CHARS) return;
  kept.set(sessionId, { value, chars });
  total += chars;
  while (kept.size > KEPT_SESSIONS || total > KEPT_CHARS) drop(kept.keys().next().value!);
}

/** The session's kept read, if any. */
export function keptWrittenRead<T>(sessionId: string): T | undefined {
  return kept.get(sessionId)?.value as T | undefined;
}

/** The session's kept read forgotten; every session's with none named (tests). */
export function forgetWrittenRead(sessionId?: string): void {
  if (sessionId === undefined) { kept.clear(); total = 0; return; }
  drop(sessionId);
}
