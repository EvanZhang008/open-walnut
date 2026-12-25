/**
 * His own writes to a thread, known in the one place every write of this page passes (client.ts
 * `request`), so a card he acted on never waits behind a dot (components/org/useFeedHold.ts: a move
 * his own action caused lands at once; only a move someone else caused waits).
 *
 * ONE rule, with no list of buttons: a write of his frees the threads it names and no other, from
 * the moment it is sent until OWN_MOVE_MS after its answer:
 *
 *  - in its address or in what it sends (an Unsnooze, an Acknowledge, an Undo, a reply, a choice, a
 *    close, a reopen, a drag all name their thread);
 *  - in its answer, for a write to a Threads list that names none when it is sent (a new thread of
 *    his words, a sweep's batch and its Undo, a compaction): the server says which cards it moved
 *    (answerNames);
 *  - a write to a letter frees the card that holds that letter (letterName, read by the feed from
 *    the thread's `letter`).
 *  - an Undo of what an agent did to a thread (`/threads/:thread/undo`) frees the card he pressed alone:
 *    the thread that comes back is another card, and drawn at once above the pressed one it pushed that
 *    card out from under his pointer. It waits behind the dot, and the pressed line says it is back.
 * Never every card for a time (2026-12-23: any write the page itself made to a list or a letter, a
 * letter marked read as he scrolled, the sweep's start, freed EVERY card for 8 seconds, so a new
 * card another task sent then was taken for his own move and drawn among the cards he saw, with no
 * dot). A key added later is covered as long as it writes through the client (guard:
 * tests/web/own-thread-writes-guard.test.ts).
 */

/** A thread's id wherever a write names it (core/org/threads-model.ts THREAD_ID_RE, unanchored). */
const NAMED = /\bth-[a-f0-9]{6,32}\b/g;
/** A write to a Threads list (a node's, the sweep's, a compaction's) or to a letter: its answer may name the cards it moved. */
const LIST_WRITE = /\/threads(?:[-/?]|$)|\/human-inbox\//;
/** The letter a write is addressed to. */
const LETTER = /\/human-inbox\/([^/?#]+)/;
/** An Undo of an agent's merge, move or split: the card it was pressed on. */
const CHANGE_UNDO = /\/threads\/(th-[a-f0-9]{6,32})\/undo(?:[?#]|$)/;

/** How long after a write's answer its cards still land at once: the read that shows the move comes within it. */
export const OWN_MOVE_MS = 8_000;

const until = new Map<string, number>();
const listeners = new Set<() => void>();

/** The name a write to letter `id` is kept under: the card holding that letter is his own move. */
export const letterName = (id: string): string => `letter:${id}`;

/** The threads a write names when it is sent, and the letter it is addressed to; empty when it names none. Pure. */
export function threadsNamed(path: string, body?: unknown): string[] {
  const pressed = CHANGE_UNDO.exec(path)?.[1];
  if (pressed) return [pressed];
  let sent = '';
  if (typeof body === 'string') sent = body;
  else if (body && typeof body === 'object') { try { sent = JSON.stringify(body) ?? ''; } catch { sent = ''; } }
  const ids = new Set(`${path} ${sent}`.match(NAMED) ?? []);
  const letter = LETTER.exec(path)?.[1];
  if (letter) ids.add(letterName(decodeURIComponent(letter)));
  return [...ids];
}

/** A write whose answer may name the cards it moved: one to a Threads list or to a letter. Pure. */
export const isListWrite = (path: string): boolean => LIST_WRITE.test(path) && !CHANGE_UNDO.test(path);

/** The thread id `v` is, or carries as its `id` or `thread`; null for anything else. */
function idOf(v: unknown): string | null {
  const row = v && typeof v === 'object' ? (v as { id?: unknown; thread?: unknown }) : null;
  const id = row ? row.id ?? row.thread : v;
  return typeof id === 'string' && /^th-[a-f0-9]{6,32}$/.test(id) ? id : null;
}

/**
 * The threads a write's answer says it wrote: its `thread` (an id, or the thread itself), and each
 * of its `threads`, `compacted` and `skipped` (ids, or rows with an `id` or a `thread`). Only these
 * fields: words in a message that mention another thread name nothing. Pure.
 */
export function answerNames(answer: unknown): string[] {
  if (!answer || typeof answer !== 'object') return [];
  const a = answer as Record<string, unknown>;
  const ids = new Set<string>();
  const one = idOf(a.thread);
  if (one) ids.add(one);
  for (const key of ['threads', 'compacted', 'skipped']) {
    const list = a[key];
    if (!Array.isArray(list)) continue;
    for (const row of list) { const id = idOf(row); if (id) ids.add(id); }
  }
  return [...ids];
}

/** A write of his naming `ids` was sent, or was answered: their cards land at once until OWN_MOVE_MS from now. */
export function noteOwnWrite(ids: readonly string[], now: number = Date.now()): void {
  if (!ids.length) return;
  for (const [id, end] of until) if (end <= now) until.delete(id);
  for (const id of ids) until.set(id, now + OWN_MOVE_MS);
  for (const fn of [...listeners]) fn();
}

/** A move of this thread's card now is his own: he wrote to it (or to the letter it holds, `letter`) a moment ago. */
export function ownMove(id: string, now: number = Date.now(), letter?: string): boolean {
  return (until.get(id) ?? 0) > now || (!!letter && (until.get(letterName(letter)) ?? 0) > now);
}

/** Told at each write of his to a thread (a card already waiting may land now). */
export function onOwnWrite(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Forget every write (tests). */
export function forgetOwnWrites(): void { until.clear(); }
