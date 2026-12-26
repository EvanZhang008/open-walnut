/**
 * Which of his answers on a thread did not reach the agent, and which he took back: judged by the thread and the chat's
 * queue, for the card in the chat and for every line that says what he did (undelivered-answers.tsx useLostMarked).
 */
import type { OrgThread } from '@/api/org-threads';
import { sameWords } from './thread-tldr';

/**
 * His last answer to the question `ask` of `t` that he took back unread (Discard on a choice that did not arrive:
 * src/core/org/thread-take-back.ts), by its message id; '' with none. A card asks anew from there: what it kept of
 * that answer ("Chose ...", its greyed choices) is over, and his next choice is held as the first one was.
 * `newer`: when the thread's newer full cards were drawn; one there when he answered is the card he answered on. Pure.
 */
export function takenBackOf(t: Pick<OrgThread, 'messages'> | undefined, ask: string | undefined, newer: readonly number[]): string {
  return answersTo(t, ask, newer).filter((m) => !!m.delivery?.withdrawn).at(-1)?.id ?? '';
}

/**
 * His answers to the decision `ask` of `t` made on this card, never one made on a newer card of the thread (`newer`: takenBackOf).
 * By when he answered, not when it was asked: a thread_update asks before the reply that draws its card.
 */
function answersTo(t: Pick<OrgThread, 'messages'> | undefined, ask: string | undefined, newer: readonly number[]): OrgThread['messages'] {
  return t?.messages.filter((m) => !!m.took && (!ask || !m.took.ask || sameWords(ask, m.took.ask))
    && !newer.some((at) => at <= Date.parse(m.at))) ?? [];
}

/**
 * Which of his messages that did not reach the agent (`all`) is his choice on this card: his last answer to the
 * decision it asked, by its send's id, or by its words once it was sent again under another one. Never another
 * message of his that says the same, nor his answer to a newer card of the thread. Pure.
 */
export function lostChoiceOf<U extends { threadId: string; queueId: string; text: string }>(t: Pick<OrgThread, 'id' | 'messages'>, ask: string | undefined, newer: readonly number[], all: readonly U[]): U | null {
  const here = all.filter((u) => u.threadId === t.id);
  const his = here.length ? answersTo(t, ask, newer).at(-1) : undefined;
  if (!his || his.delivery?.withdrawn) return null;
  return here.find((u) => u.queueId === his.key)
    ?? here.find((u) => sameWords(u.text, his.text) && !t.messages.some((m) => m.key === u.queueId)) ?? null;
}
