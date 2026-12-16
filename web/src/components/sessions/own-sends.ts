/**
 * What counts as a send of his in this panel: the count the chat's "he just sent" rule compares
 * (SessionChatHistory, Path A-0: a rise moves the chat to its live end). A bubble typed in this
 * panel's composer counts; one adopted (read from the session's queue, as a chat card's Reply comes
 * back, or queued elsewhere: OptimisticMessage.adopted) never does (2026-12-13: a card's Reply sent
 * from an earlier page came back through the queue read and threw the reader to the live end).
 */
import type { OptimisticMessage } from './SessionChatHistory';

/** How many of `bubbles` are his sends here; `onPage`, when given: only those of the page shown (a question page). Pure. */
export function ownSendCount<M extends Pick<OptimisticMessage, 'adopted'>>(bubbles: readonly M[] | null | undefined, onPage?: (m: M) => boolean): number {
  let n = 0;
  for (const m of bubbles ?? []) if (!m.adopted && (!onPage || onPage(m))) n++;
  return n;
}

/** His newest send here, by the same rule (a new bubble joins at the end), or undefined. Pure. */
export function newestOwnSend<M extends Pick<OptimisticMessage, 'adopted'>>(bubbles: readonly M[] | null | undefined, onPage?: (m: M) => boolean): M | undefined {
  const list = bubbles ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]!;
    if (!m.adopted && (!onPage || onPage(m))) return m;
  }
  return undefined;
}
