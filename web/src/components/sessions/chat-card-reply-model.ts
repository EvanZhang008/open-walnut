/**
 * A chat thread card's Reply (experiment threads_chat_cards; chat-card-reply.tsx): where his words
 * are filed, and what the card shows of them after. Pure but for the page-lived record of his sends.
 *
 * Filed as a Follow up from one box of the thread's card, through the box field's own send
 * (thread-follow-up-send.ts threadFollowUp), on the thread the card is of now (a merged thread's card
 * sends to the thread it was merged into: the card passes the thread threadNow found). It names the
 * box this part is (`re`, its ack id), else the card's newest open box, and never the time a box drew
 * (`at`): so the server reads nothing with it (core/org/thread-box-follow-up.ts) and replying never
 * acknowledges. A card the server takes no box on (closed: takesBoxInput) sends as the card's one
 * field does, naming none.
 *
 * After the send, his messages of that thread sent from this card, read from the thread as stored:
 * those naming the card's box (`re`) filed after the reply row (so the same after a reload and in a
 * second window), and those whose send id this page holds (one the server filed with no box). Each
 * waits ("Waiting for an answer") until the thread holds an answer to it or to a later message of his.
 */
import { cardView } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { boxesOfCard } from '@/components/org/thread-card-boxes-model';
import { namesBoxOf, takesBoxInput } from '../../../../src/core/org/thread-box-follow-up';

export const REPLY_WORDS = 'Reply';
export const WAITING_WORDS = 'Waiting for an answer';

/** Where a card's Reply is filed: the thread, and the box of its card it names (null: none). */
export interface ReplyTarget { threadId: string; re: string | null }

/** Where the Reply of the card whose part is box `box` of `t` (null: in no box) is filed. Pure. */
export function replyTargetOf(t: OrgThread, shared: ReadonlySet<string>, now: number, box: string | null): ReplyTarget {
  if (!takesBoxInput(t)) return { threadId: t.id, re: null };
  const boxes = boxesOfCard(t, cardView(t, shared, { reply: true }), shared, false, now);
  // Only a box the server finds on this thread (its message, its first post, its summary).
  const named = (b: { ackId: string }) => namesBoxOf(t, b.ackId);
  const own = box ? [...boxes.open, ...boxes.earlier].find((b) => b.key === box && named(b)) : undefined;
  const newest = [...boxes.open].reverse().find(named);
  const b = own ?? newest;
  return { threadId: t.id, re: b ? b.ackId : null };
}

/** What the host's Reply field (ReplyThreadHost.replyField) is given: the card's thread now, where it files, its row, and the close. */
export interface ChatCardReplyFieldProps {
  t: OrgThread; chat: string; target: ReplyTarget; rowAt: string; cardKey: string;
  /** Escape, Cancel, or a send that went: the card closes the row and puts the focus back on its key. */
  onClose: () => void;
}

/** One message of his sent from a card, and whether it still waits for an answer. */
export interface SentReply { m: OrgThreadMessage; waits: boolean }

/** His messages of `t` sent from the card (`target`, its reply row at `rowAt`; `sent`: the send ids this page holds), oldest first. Pure. */
export function sentRepliesOf(t: OrgThread, target: ReplyTarget, rowAt: string, sent: ReadonlySet<string>): SentReply[] {
  const after = Date.parse(rowAt);
  const ms = t.messages;
  const out: SentReply[] = [];
  ms.forEach((m, i) => {
    const byPage = sent.has(m.id) || (!!m.key && sent.has(m.key));
    const byBox = !!target.re && m.re === target.re && Number.isFinite(after) && Date.parse(m.at) > after;
    if (byPage || byBox) out.push({ m, waits: !ms.slice(i).some((x) => !!x.answer) });
  });
  return out;
}

/** The send ids of his Replies per card (pressKey), while the page lives. */
const sends = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
const NONE: ReadonlySet<string> = new Set();

export const chatReplies = {
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  get(key: string): ReadonlySet<string> { return sends.get(key) ?? NONE; },
  add(key: string, id: string): void {
    // A new set each time: a reader comparing by identity sees the change.
    sends.set(key, new Set([...(sends.get(key) ?? []), id]));
    for (const fn of [...listeners]) fn();
  },
};
