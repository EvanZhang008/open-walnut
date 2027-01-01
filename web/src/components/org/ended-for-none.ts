/**
 * Words the user writes at the foot of a Request name no question, and end each one that waits there (src/core/org/request-replied.ts).
 * Where they ended two, or one that had waited beside a question he answered just before, nothing says which they are for: they are a message of the Request, and each question they ended is asked no
 * more, never "Replied", nor are his words drawn as its answer (decision-ended.ts, decision-answer.ts). A question that stood alone is
 * answered by them. Told from what is stored, by ids and times alone: no words are read. Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import { sameDecisionId } from '../../../../src/core/org/ask-id-words';
import { requestGroups } from '../../../../src/core/org/request-groups';
import { answeredByHim, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { ThreadMessage } from '../../../../src/core/org/thread-message-types';

type Card = Pick<OrgThread, 'opener' | 'messages'>;
type Holder = { id?: string; replies?: ThreadReply[] };

/** His message `m` says which question it is on: by its id, by that question's own field, or by its Reply (a `replyTo` of no such press is what the server read them as). `there`: what its Request holds, for a question may stand under another message of it by now. */
const names = (m: ThreadMessage, holders: readonly Holder[], there: (h: Holder) => boolean): boolean => !!m.onQuestion?.named || holders.some((h) => h.replies?.some((r) => r.kind === 'ask'
  && ((!!m.pressedReply && r.id === m.replyTo?.id) || (((h.id ?? 'opener') === m.re || there(h)) && !!m.reReplies?.includes(r.name)))));

/** The question `r` of `t` was ended by words of his that are the answer of none there. */
export function endedForNone(t: Card, r: ThreadReply): boolean {
  const { acted } = r;
  if (r.kind !== 'ask' || acted?.how !== 'reply' || !acted.ended || acted.there) return false;
  const his = t.messages as unknown as readonly ThreadMessage[], m = his.find((x) => x.at === acted.at && !x.delivery?.withdrawn);
  const holders: Holder[] = [...(t.opener ? [{ ...(t.opener as Holder), id: undefined }] : []), ...(his as readonly Holder[])];
  if (!m?.re) return false;
  const on = holders.find((h) => h.replies?.includes(r)), group = requestGroups(t as never).find((g) => !!on?.id && g.ids.includes(on.id));
  const there = (h: Holder): boolean => h === on || (!!h.id && !!group?.ids.includes(h.id));
  const here = holders.filter(there).flatMap((h) => h.replies ?? []);
  // Ended by the same words, or answered by him while this one waited beside it, with no word from the agent in the Request since: a
  // sentence right after a pick may be on that one. Once the agent wrote, the one left alone is what he answers.
  const beside = (x: ThreadReply): boolean => x.kind === 'ask' && x !== r && !sameDecisionId(x.askId, r.askId) && answeredByHim(x) && x.acted!.at >= r.at && x.acted!.at <= acted.at
    && !here.some((y) => y.at > x.acted!.at && y.at < acted.at);
  return !names(m, holders, there) && here.some(beside);
}
