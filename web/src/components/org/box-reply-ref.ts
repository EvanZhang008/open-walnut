/**
 * What his Reply names, the one rule of every surface: the Threads page's boxes (thread-box-reply.tsx) and the chat's cards
 * (sessions/chat-card-reply-model.ts). Two rules disagreed: the page named the message over his Reply key, and the chat card
 * named one only while a box of the thread still held its words, so once a newer answer had taken the box the card said
 * "Replied" and the server read another answer or none (2026-12-26). Pure, with no part of the composer: the chat history
 * imports it.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { NO_REPLY } from '../../../../src/core/org/box-ref';
import { namesBoxOf, takesBoxInput } from '../../../../src/core/org/thread-box-follow-up';
import { questionNameOf } from '../../../../src/core/org/ask-earlier';
import { answeredByHim, validReplies, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { askedIn, eachOf } from './request-each';
import { besideOwn, ownWords } from './request-more-answers';
import { wordsRefOf, type CardBox } from './thread-card-boxes-model';
import type { ReplyRef } from './drawn-keys';
import type { ThreadBox } from './thread-follow-up-send';
import { heldAsks } from './thread-box-draft';
import { hadTo, type AsBegun } from './words-begun';

type Box = CardBox<OrgThreadMessage>;

/**
 * A closed thread takes his words on one message it holds, named by its id: it opens again, and that one is read
 * (core/org/threads-model.ts fileMessage). A line that names none, or one on a thread that lives on elsewhere, is a plain
 * Follow up of the thread. `had`: how far the card went when he began his words (else as it is drawn now), said with it, less what
 * had not been on his screen.
 */
const taken = (t: OrgThread, ref: ThreadBox, had?: string, leaves: readonly string[] = []): ThreadBox | undefined => {
  // A question whose own field holds his words is left open by these, as one never on his screen (thread-box-draft.ts heldAsks).
  const drewTo = hadTo(t, undefined, had, [...heldAsks(t), ...leaves]);
  return takesBoxInput(t) || (ref.reply && !t.mergedInto && !t.movedTo) ? { ...ref, ...(drewTo ? { drewTo } : {}) } : undefined;
};

/**
 * What a reply from box `b` names: the box, and the time its Acknowledge drew when it has one. A box with
 * no id of its own on the thread (a decision drawn apart) names the summary, so the words still go as a
 * box's, which the server never takes for the decision's answer. Typed under words of his, they are part of the
 * Request those are in (thread-requests-write.ts askedIn). The message over his Reply key, the last the box draws, by its id
 * with its own time: his words read it alone, whatever else the box holds. One that came while he typed is not it: the last
 * he had before him as he began is (`upTo`: words-begun.ts asBegun; 2026-12-26, his Enter read an answer that had just
 * come in). Pure.
 */
export function boxReplyRef(t: OrgThread, b: Box & AsBegun): ThreadBox | undefined {
  const ref: ThreadBox = wordsRefOf(t, b);
  if (!namesBoxOf(t, ref.re)) return taken(t, { re: 'description' }, b.drewTo, b.leaves);
  if (b.onAsk) return taken(t, { ...ref, reply: b.onAsk }, b.drewTo);
  const { before, after } = besideOwn(b), drawn = [...before, ownWords(b), ...after];
  const over = b.upTo === undefined ? drawn.at(-1) : drawn.filter((x) => b.upTo !== null && x.at <= b.upTo!).at(-1);
  // Of words begun with none of this box before him nothing is read: its name alone would read what he has not seen.
  if (b.kind !== 'decision' && b.upTo !== undefined && !over) return taken(t, boxUnread(ref.re), b.drewTo, b.leaves);
  const one = b.kind === 'decision' || b.live || readsNone(ref) || !over ? undefined : eachOf(t, b, over).reply;
  return taken(t, one ? { ...ref, at: one.at, reply: one.id } : ref, b.drewTo, b.leaves);
}

/**
 * The question he is through with that box `b` of `t` draws right over its own Reply, by the id of the message that asked it: what he
 * writes there is a word more on that one and ends no other (request-replied.ts); what came since he began to write (`upTo`) takes nothing from it. None at the foot of a Request, whose Reply is the whole Request's; a Request's field that stands at a question says which itself (RequestCard.tsx). Pure.
 */
export function answeredAskOf(t: OrgThread, b: Box & { upTo?: string | null }): string | undefined {
  const { before, after } = besideOwn(b), { upTo } = b, over = [...before, ownWords(b), ...after].filter((x) => upTo === undefined || upTo === null || x.at <= upTo).at(-1);
  // As the thread has it: a card held at his press draws it as it asked him yet.
  return !over?.askOf || askedIn(t, b, over) ? undefined : asksIn(t).find((r) => questionNameOf(r) === over.askOf)?.id;
}

/** Every question the node put on `t`, in order. Pure. */
export const asksIn = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter((r) => r.kind === 'ask');
/** The same for a card in the chat, whose words are the replies `its`: the one question it drew, once he answered it. Two: its Reply is of neither by name. Pure. */
export function answeredAskAmong(t: OrgThread, its: readonly Pick<ReplyRef, 'id'>[]): string | undefined {
  const drawn = asksIn(t).filter((r) => its.some((x) => x.id === r.id));
  return drawn.length === 1 && answeredByHim(drawn[0]!) ? drawn[0]!.id : undefined;
}

/** What a reply on the one reply `r` of `t` names: the message of his it is under, else the first post. Undefined: the thread holds it no more. Pure. */
export function replyRefBox(t: OrgThread, r: Pick<ReplyRef, 'id'> & Partial<ReplyRef>): ThreadBox | undefined {
  const holds = (x: unknown): boolean => ((x as { replies?: Array<{ id?: string }> } | undefined)?.replies ?? []).some((y) => y.id === r.id);
  const re = t.messages.find(holds)?.id ?? (holds(t.opener) ? 'opener' : undefined);
  return re ? taken(t, { re, ...(r.at ? { at: r.at } : {}), reply: r.id }) : undefined;
}

/** `ref` names a place alone: nothing there is read by it (NO_REPLY). Pure. */
export const readsNone = (ref: Pick<ThreadBox, 'replies'>): boolean => !!ref.replies?.includes(NO_REPLY);

/** What a reply names from box `re` where the thread does not hold the words he replied on: the box, and no reply of it, so the server reads nothing there. `card`: when the chat card he replied on was written: it shows nothing later, so what came after it stays his to read, and his words stand under it after a reload. Pure. */
export const boxUnread = (re: string, card?: string): ThreadBox => ({ re, ...(card ? { at: card, drewTo: card } : {}), replies: [NO_REPLY] });
