/**
 * What a thread card's head shows with the experiment threads_reply_is_card on (thread-reply-card.tsx).
 * Pure. The description itself, and the answer it is left out of the new answers, are the shared
 * view's (src/core/org/thread-view.ts cardView with `{ reply: true }`, thread-reply-view.ts).
 *
 *  - The subject is the thread's title, bold and whole. Under it one grey line says what is newest
 *    (`latest`, written with the node's card line). With none, or one written before the current
 *    description, the line is the description's first sentence, cut at LATEST_MAX width units:
 *    the folded row shows that fallback; the open card shows only a latest line of its own, since
 *    the description under it starts with the same sentence.
 *  - "You asked": the start of his first message on the thread and its date.
 *  - The earlier note: the result the reply replaced while he had not seen it (the view's
 *    `summary.earlier`), drawn under the description's box, never inside it, so a long description
 *    never hides it behind Show all (review round 1, S2).
 */
import { cardMessages, type ViewMessage, type ViewThread } from '@open-walnut/thread-view';
// The note's head is the server's own (the phone's `reply` ends with the same words).
import { earlierHeadFor } from '../../../../src/core/org/thread-reply-view';

// The grey line's width and its cut are the server's own (a wide character 2, any other 1; LATEST_MAX 60).
import { LATEST_MAX, cutToWidth, firstSentenceLatest, widthUnits } from '../../../../src/lib/thread-latest';
export { LATEST_MAX, cutToWidth, widthUnits };
import { lineOver } from '../../../../src/core/org/thread-line-over';

type Asked = Parameters<typeof lineOver>[0];

/**
 * The thread's own `latest` while it is not older than the description (it was written for this one) nor one that asks what he
 * has decided since (lineOver), else null. The one rule every reader of the line asks: the folded row, the open card's grey line and the
 * card head's TLDR (thread-tldr.ts headTldrOf) say the same. Pure.
 */
export function freshLatest(t: Asked & { latest?: string; latest_at?: string; latestSaid?: string }, d: { at?: string } | null | undefined): string | null {
  const own = t.latest?.trim();
  return own && (!t.latest_at || !d?.at || t.latest_at >= d.at) && !lineOver(t) ? own : null;
}

/** The grey line under the subject: `latest` while it is not older than the description (freshLatest), else the description's first sentence. */
export function latestLine(t: Asked & { latest?: string; latest_at?: string; latestSaid?: string }, d: { text: string; at?: string } | null): { text: string; from: 'latest' | 'description' } | null {
  const own = freshLatest(t, d);
  if (own) return { text: own, from: 'latest' };
  const head = d ? firstSentenceLatest(d.text) : '';
  return head ? { text: head, from: 'description' } : null;
}

/** The grey line on the open card: only a latest line of its own (the description under it starts with its first sentence). */
export function openCardLatest(t: Asked & { latest?: string; latest_at?: string; latestSaid?: string }, d: { text: string; at?: string } | null): { text: string; from: 'latest' } | null {
  const line = latestLine(t, d);
  return line?.from === 'latest' ? { text: line.text, from: 'latest' } : null;
}

/** How much of his first message the You asked line carries (the line itself ends in an ellipsis where it runs out). */
const ASKED_MAX = 240;

/** His first message on the thread: its id, time and start. Null on a thread with no message of his. */
export function firstAsk<M extends ViewMessage & { images?: string[] }>(t: Pick<ViewThread<M>, 'messages'>): { id: string; at: string; text: string } | null {
  const m = cardMessages(t)[0];
  if (!m) return null;
  const words = m.text.replace(/\s+/g, ' ').trim() || (m.images?.length ? 'A picture' : '');
  if (!words) return null;
  const points = Array.from(words);
  return { id: m.id, at: m.at, text: points.length > ASKED_MAX ? `${points.slice(0, ASKED_MAX).join('')}\u2026` : words };
}

/** The earlier note under the description: its head (EARLIER_LABEL, in the description's language) and its words; null with none. */
export function earlierNote(d: { text: string; earlier?: string } | null): { head: string; text: string } | null {
  const text = d?.earlier?.trim();
  return d && text ? { head: earlierHeadFor(d.text, text), text } : null;
}
