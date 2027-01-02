/**
 * Whether a chat card's own message put the decision its thread waits with now, so its words may give way to the thread's
 * own newer words for it (ThreadDecisionOnly.tsx). Records alone tell: the question that message `row` stored on the thread
 * has the id of the one it waits with (kept while only its words change, new for each other decision). No such record: another
 * ask, or nobody knows, and the card's words stay beside it. Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { certainAskId, replyAsksDecision } from '../../../../src/core/org/ask-id-words';
import { asAsked } from './kept-question';

export function sameAsk(t: OrgThread, row: string | undefined): boolean {
  // Never by an id a question was once given for the likeness of its words.
  const id = certainAskId(asAsked(t));
  // A row split for a question keeps its message's id before the "~".
  const from = row?.split('~')[0];
  if (!from || !id) return false;
  const heads = [...(t.opener ? [t.opener] : []), ...t.messages] as ReadonlyArray<{ replies?: readonly ThreadReply[] }>;
  return heads.some((m) => m.replies?.some((r) => r.kind === 'ask' && replyAsksDecision(r, id) && (r.write === from || r.msgId === from)));
}

/** One and the same question: by its id, or by its words where one of them was stored before questions had ids. */
export const sameAsked = (a: { askId?: string; ask?: string }, b: { askId?: string; ask?: string }): boolean => (a.askId && b.askId ? a.askId === b.askId : !!a.ask && a.ask === b.ask);
