/**
 * What his Reply names, the one rule of every surface: the Threads page's boxes (thread-box-reply.tsx) and the chat's cards
 * (sessions/chat-card-reply-model.ts). Two rules disagreed: the page named the message over his Reply key, and the chat card
 * named one only while a box of the thread still held its words, so once a newer answer had taken the box the card said
 * "Replied" and the server read another answer or none (2026-12-26). Pure, with no part of the composer: the chat history
 * imports it.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { namesBoxOf, takesBoxInput } from '../../../../src/core/org/thread-box-follow-up';
import { eachOf } from './request-each';
import { besideOwn, ownWords } from './request-more-answers';
import { boxRefOf, type CardBox } from './thread-card-boxes-model';
import type { ReplyRef } from './drawn-keys';
import type { ThreadBox } from './thread-follow-up-send';

type Box = CardBox<OrgThreadMessage>;

/**
 * A closed thread takes his words on one message it holds, named by its id: it opens again, and that one is read
 * (core/org/threads-model.ts fileMessage). A line that names none, or one on a thread that lives on elsewhere, is a plain
 * Follow up of the thread.
 */
const taken = (t: OrgThread, ref: ThreadBox): ThreadBox | undefined =>
  (takesBoxInput(t) || (ref.reply && !t.mergedInto && !t.movedTo) ? ref : undefined);

/**
 * What a reply from box `b` names: the box, and the time its Acknowledge drew when it has one. A box with
 * no id of its own on the thread (a decision drawn apart) names the summary, so the words still go as a
 * box's, which the server never takes for the decision's answer. Typed under words of his, they are part of the
 * Request those are in (thread-requests-write.ts askedIn). The message over his Reply key, the last the box draws, by its id
 * with its own time: his words read it alone, whatever else the box holds. Pure.
 */
export function boxReplyRef(t: OrgThread, b: Box): ThreadBox | undefined {
  const ref: ThreadBox = boxRefOf(b, t.messages);
  if (!namesBoxOf(t, ref.re)) return taken(t, { re: 'description' });
  const one = b.kind === 'decision' || b.live ? undefined : eachOf(t, b, besideOwn(b).after.at(-1) ?? ownWords(b)).reply;
  return taken(t, one ? { ...ref, at: one.at, reply: one.id } : ref);
}

/** The reply of `t` that says `words`, written at one of `times` (the first that fits), whether or not a box of its card still draws them. Pure. */
export function replySaying(t: OrgThread, words: string, times: readonly (string | undefined)[]): ReplyRef | undefined {
  for (const at of times) {
    const r = at ? eachOf(t, { messages: [] }, { text: words, at }).reply : undefined;
    if (r) return r;
  }
  return undefined;
}

/** What a reply on the one reply `r` of `t` names: the message of his it is under, else the first post. Undefined: the thread holds it no more. Pure. */
export function replyRefBox(t: OrgThread, r: ReplyRef): ThreadBox | undefined {
  const holds = (x: unknown): boolean => ((x as { replies?: Array<{ id?: string }> } | undefined)?.replies ?? []).some((y) => y.id === r.id);
  const re = t.messages.find(holds)?.id ?? (holds(t.opener) ? 'opener' : undefined);
  return re ? taken(t, { re, at: r.at, reply: r.id }) : undefined;
}
