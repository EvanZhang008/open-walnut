/**
 * Which boxes of a card were on his card when he chose (threads_choice_reads_box; thread-view.ts
 * choiceLeftUnread keeps a card in his sight for such a box he has not read). Decided from what is
 * stored, no field of its own:
 * - A `chose` message is filed only on a thread in needs, whose card was drawn for him: an entry of
 *   that thread written before it was on his card.
 * - A merge (threads-model.ts mergeThreads) marks every message it moves with the thread it came from
 *   (`mergedFrom`, overwriting an older mark) and records when that thread joined (`wasBy[from].at`).
 *   So his choice moved here (its `mergedFrom` set) shares its card with the messages of the same
 *   origin only: this thread's own first post, its own exchanges and its summary were never on it. His
 *   choice made here shares it with this thread's own entries, and with a thread merged in before it.
 *   A merge with no `wasBy` record is older than the record (and so than every `chose` mark).
 * - The summary has no origin mark: a merge after his choice may have carried the other card's
 *   summary onto this one (thread-merge-carry.ts), so then it is not known to have been on his card.
 * Unknown reads as "not on his card": the card is listed as it was before this experiment. Pure.
 */
import type { CardEntry, ViewMessage } from './thread-view.js';
import { markedAnswer } from './thread-said.js';

/**
 * When a merge brought `m` onto this card, or '' for one that was always here: his Acknowledge, his
 * later message and the known mark on this card read only what stood on it then, so an answer that came
 * from another thread is read by those made after it came (2026-12-24, the user lost what he had not
 * read at a merge). What he had read on its own card came along as its mark (thread-answer-ack.ts
 * ackAsMarks). Pure.
 */
export const joinedCardAt = (m: { mergedAt?: string }): string => m.mergedAt ?? '';

/** What the rule reads of a thread: its messages and when each thread merged into it joined. */
export interface ChoiceCardThread<M extends ViewMessage> {
  messages: readonly M[];
  wasBy?: Readonly<Record<string, { at: string }>>;
}

/** His newest choice on the thread (`chose`, kept by the normalizer only as `true`), or none. Pure. */
export function newestChoice<M extends ViewMessage>(t: { messages: readonly M[] }): M | undefined {
  let c: M | undefined;
  for (const m of t.messages) if (m.chose === true && (!c || m.at > c.at)) c = m;
  return c;
}

/**
 * Entry `e`, written at `written` (an answer by when this leader filed it), was on his card when he
 * chose `c`. Pure.
 */
export function onCardAtChoice<M extends ViewMessage>(t: ChoiceCardThread<M>, c: M, e: CardEntry<M>, written: string | undefined): boolean {
  if (!written || !(written < c.at)) return false;
  const origin = c.mergedFrom ?? '';
  if (e.kind === 'opener') return origin === '';
  if (e.kind === 'description') return origin === '' && !Object.values(t.wasBy ?? {}).some((w) => w.at > c.at);
  const from = (e.exchange?.messages.find((m) => m.mergedFrom !== undefined) ?? e.exchange?.messages[0])?.mergedFrom ?? '';
  if (from === origin) return true;
  // Moved here with his choice, nothing of another origin was on that card; made here, a thread merged in before it was.
  if (origin !== '') return false;
  const joined = t.wasBy?.[from];
  return !joined || joined.at < c.at;
}

/**
 * The stored marks say no entry older than his choice `c` can be unread: no first post, summary or
 * answer written before it that its own read mark (entriesRead, readAt, his card's Acknowledge) does
 * not cover. Each mark here reads its entry by the view's own rules, so `false` is sure; `true` only
 * means the card must be drawn to tell. Pure.
 */
export function olderUnreadPossible<M extends ViewMessage>(
  t: { messages: readonly M[]; opener?: { at: string }; reply?: string; ackedAt?: string; entriesRead?: { opener?: string; description?: string } },
  c: M, summary: string | undefined, seen: (a: NonNullable<M['answer']>) => string,
): boolean {
  const open = (at: string | undefined, read: boolean) => !!at && at < c.at && !read;
  const acked = (at: string, joined = '') => !!t.ackedAt && t.ackedAt >= at && t.ackedAt > joined;
  if (t.opener && open(t.opener.at, t.entriesRead?.opener === t.opener.at || acked(t.opener.at))) return true;
  if (t.reply?.trim() && summary && open(summary, t.entriesRead?.description === summary)) return true;
  return t.messages.some((m) => {
    if (!m.answer) return false;
    const filed = seen(markedAnswer(m)!);
    return open(filed, (!!m.readAt && m.readAt >= filed) || acked(m.answer.at, joinedCardAt(m)));
  });
}
