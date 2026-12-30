/**
 * Whether a chat card's own message put the decision its thread waits with now, so its words may give way to the thread's
 * own newer words for it (ThreadDecisionOnly.tsx). Records alone tell: the question that message `row` stored on the thread
 * has the id of the one it waits with (kept while only its words change, new for each other decision). No such record: another
 * ask, or nobody knows, and the card's words stay beside it. Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { asAsked } from './kept-question';

export function sameAsk(t: OrgThread, row: string | undefined): boolean {
  const { askId } = asAsked(t);
  // A row split for a question keeps its message's id before the "~".
  const from = row?.split('~')[0];
  if (!from || !askId) return false;
  const heads = [...(t.opener ? [t.opener] : []), ...t.messages] as ReadonlyArray<{ replies?: readonly ThreadReply[] }>;
  return heads.some((m) => m.replies?.some((r) => r.kind === 'ask' && r.askId === askId && (r.write === from || r.msgId === from)));
}
