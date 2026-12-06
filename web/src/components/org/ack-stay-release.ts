/**
 * The greyed cards of a list leave together (experiment threads_ack_stays, ack-stay.ts): the list's
 * timer ran out and React takes them out in one commit. The close motion (leave-motion.ts) plays that
 * as ONE close of all of them: each is grey already, so no grey box and no hold; they fade together
 * and the cards below glide up once, every copy leaving the flow in the same task, the lowest first,
 * so none is drawn where a copy above it left room (close-motion.ts releasePlan). Several at once, or
 * a whole group that went with its cards, is still that one close here. With Reduce Motion they go at
 * once.
 */
import { cardsIn, type Removed } from './leave-motion-parts';

/** A release is told this long before React takes its cards out (ms). */
const RELEASE_MS = 2_000;

const released = new Map<string, number>();

function prune(now: number): void {
  for (const [id, at] of released) if (now - at > RELEASE_MS) released.delete(id);
}

/** The list's timer ran out: these threads' cards leave in the next commit. */
export function noteReleased(ids: readonly string[], now: number = performance.now()): void {
  prune(now);
  for (const id of ids) released.set(id, now);
}

/** When the timer let one of `ids` go lately, else null. */
export function releasedAt(ids: readonly string[]): number | null {
  const now = performance.now();
  prune(now);
  let at: number | null = null;
  for (const id of ids) { const t = released.get(id); if (t !== undefined) at = Math.max(at ?? 0, t); }
  return at;
}

/** What went in this commit is a release: some card went, and every card that went was let go by its list's timer. */
export function isRelease(removed: readonly Removed[]): boolean {
  const ids = removed.flatMap((r) => cardsIn(r.node).map((c) => c.dataset.threadId ?? ''));
  return ids.length > 0 && ids.every((id) => !!id && releasedAt([id]) !== null);
}

/** `els` from the last in the page to the first. */
export function bottomUp<T extends { el: HTMLElement }>(els: readonly T[]): T[] {
  return [...els].sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1));
}

/** How many are kept now (tests). */
export const releasedCount = (): number => released.size;
