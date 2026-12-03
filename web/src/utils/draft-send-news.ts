/**
 * What every box of a draft key hears about a send from any box of it (utils/drafts.ts tells it;
 * ChatInput and useDraft listen). The sender is often gone by the time its send settles: a thread
 * card that left in the frame of its Follow up, drawn again a frame later in its in-progress list
 * (2026-12-03), so the box that is there now must hear the outcome.
 *
 * - `taking`: a send of `text` began. A box still showing exactly those words, untouched since
 *   `since`, empties at once, focused or not: words typed there next are the next message alone.
 * - `taken`: the send was accepted. The same rule (`since` Infinity: a Retry of restored words,
 *   whatever the box owes).
 * - `back`: the send was refused and its words are the draft again: a box untouched since `since`
 *   shows them. `held` (the draft was edited since the send and no row of its own keeps the words):
 *   every box puts them in front of what it holds (refusedInFront), never over it, and keeps that.
 * - `from`: the box that sent, which settles itself.
 */
export interface DraftSendNews {
  readonly kind: 'taking' | 'taken' | 'back'; readonly key: string; readonly text: string; readonly since: number; readonly from?: unknown;
  /** `back` with no row of the send's own to keep the words: the stored draft when the refusal came. */
  readonly held?: string;
}

/** A listener returns true when its box took words back (`back`). */
type NewsListener = (n: DraftSendNews) => boolean | void;
const newsListeners = new Set<NewsListener>();

export function onDraftSendNews(cb: NewsListener): () => void {
  newsListeners.add(cb);
  return () => { newsListeners.delete(cb); };
}

/** Every box of the key hears `n`; true when one took words back. */
export function tellDraftNews(n: DraftSendNews): boolean {
  let took = false;
  for (const cb of [...newsListeners]) { try { if (cb(n) === true) took = true; } catch { /* one box never stops another */ } }
  return took;
}

/**
 * A refused send's words in front of the words a box (or the store) holds: never over them, and
 * never twice (the box already holds exactly them). The ONE place this is decided: the sender's
 * restore, every other box of the key, and the store when no box is left.
 */
export function refusedInFront(refused: string, held: string): string {
  if (!held.trim() || held.trim() === refused.trim()) return refused.trim() ? refused : held;
  if (!refused.trim()) return held;
  return `${refused}\n\n${held}`;
}
