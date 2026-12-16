/**
 * What counts as a send of his in this panel: the count the chat's "he just sent" rule compares
 * (SessionChatHistory, Path A-0: a rise moves the chat to its live end). A bubble typed in this
 * panel's composer counts; one adopted (read from the session's queue, as a chat card's Reply comes
 * back, or queued elsewhere: OptimisticMessage.adopted) never does (2026-12-13: a card's Reply sent
 * from an earlier page came back through the queue read and threw the reader to the live end).
 */
import type { OptimisticMessage } from './SessionChatHistory';
import type { Edges } from '@/utils/chat-room';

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

/**
 * Whether a failed bubble is drawn red, as a send that needs him (not a calm waiting row). The
 * rows that wait and send themselves are left out: the connection is down (`waitsForConnection`,
 * hooks/send-auto-retry.ts) or the agent is not ready yet (`waitsFor`). The one place that says so;
 * it matches `failedSend` in SessionChatHistory, which draws those two as waiting notes first.
 */
export function drawnAsNotSent(m: Pick<OptimisticMessage, 'status' | 'waitsForConnection' | 'waitsFor'>): boolean {
  return m.status === 'failed' && !m.waitsForConnection && !m.waitsFor;
}

/**
 * The queue ids of his sends here that are drawn as not sent (see drawnAsNotSent), by the same rule
 * as the count. With experiment chat_send_keeps_place a send made while he reads earlier lands out
 * of sight at the end, so the jump arrow says when one of these is there.
 */
export function failedOwnSendIds<M extends Pick<OptimisticMessage, 'adopted' | 'status' | 'queueId' | 'waitsForConnection' | 'waitsFor'>>(bubbles: readonly M[] | null | undefined, onPage?: (m: M) => boolean): string[] {
  const ids: string[] = [];
  for (const m of bubbles ?? []) if (!m.adopted && drawnAsNotSent(m) && (!onPage || onPage(m))) ids.push(m.queueId);
  return ids;
}

/** Whether any row of `rows` is not in `room`: not drawn (null), or wholly above or under it. Pure. */
export function anyOutOfView(rows: readonly (Edges | null)[], room: Edges): boolean {
  return rows.some((r) => !r || r.bottom <= room.top || r.top >= room.bottom);
}
