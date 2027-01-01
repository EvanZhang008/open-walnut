/**
 * Words of the node on a thread that no reply records: the first post kept as its text alone, and the answer kept on his
 * message (`answer`) with other replies beside it. Both were stored so before every message had a reply of its own, and the
 * card draws them; with no reply they had no status, so he read a text and its time and could not tell whether it still waited
 * on him (counted on his own cards, 2026-12-27). What the thread knows of his reading says it: its old marks (thread-view.ts
 * exchangesOf `known`), an act of his on a later reply of the same request, or the agent's word that a newer message took its place.
 * His acts file those still unread as replies of their own first (thread-unrecorded-write.ts), so an act of his beside words with no record is
 * one of an older version, which was on all he saw there. A read never writes: a stored thread keeps its shape. The thread's status, his count and the message's own word are all this one list (thread-status5.ts
 * statusItemsOf, web request-each.ts). Pure.
 */
import { FIRST_ROUND, hisOwnAct, isTold, oldAnswerSays, postAsk, requestsOf, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { newestWords } from './thread-one-wording.js';
import { exchangesOf, hisOpener, keptReading } from './thread-view.js';
import { idsStored, messagesAt, messagesByName, namesStored } from './which-message.js';

/** `under`: his message's id, or 'opener': what a press on it names, with its own time. `newer`: read, for the agent said a later reply of its Request takes the place of what came before it. */
export interface Unrecorded { under: string; at: string; text: string; read: boolean; newer?: true }
type Slot = { text: string; at: string; interim?: boolean };

const READING = {
  of: (stored: RequestThread): readonly Unrecorded[] => {
    const t = newestWords(stored);
    const post = t.opener as (NonNullable<RequestThread['opener']> & { id?: string }) | undefined;
    // A thread with no numbers yet is read from these very words (requestsOf derives them), each a reply there.
    const slots: Array<{ under: string; slot: Slot }> = [];
    // A write of the store gives such a post an id, never a reply: it stays his to read.
    if (post?.req !== undefined && !hisOpener(post as Parameters<typeof hisOpener>[0]) && post.text?.trim() && !post.replies?.some(isOpenerCopy)
      // The words of a question it was opened with are that question's (postAsk).
      && !postAsk(post.round ?? FIRST_ROUND, validReplies(post.replies), post.from)) slots.push({ under: 'opener', slot: post });
    const stands = idsStored(t);
    for (const m of t.messages as ReadonlyArray<RequestThread['messages'][number] & { answer?: Slot; via?: string; replies?: ThreadReply[] }>) {
      if (m.req !== undefined && m.via !== 'letter' && m.answer?.text.trim() && !namesStored(t, m.id, stands)) slots.push({ under: m.id, slot: m.answer });
    }
    if (!slots.length) return [];
    const requests = requestsOf(t), on = messagesByName(requests), exchanges = exchangesOf(t as Parameters<typeof exchangesOf>[0]);
    return slots.flatMap(({ under, slot }): Unrecorded[] => {
      // The message they are says whether he read them (which-message.ts).
      if (messagesAt(t, under, on).length) return [];
      const x = exchanges.find((e) => (under === 'opener' ? !!e.opener : e.messages.some((m) => m.id === under)));
      const since = (requests.find((v) => (under === 'opener' ? !v.messageIds.length : v.messageIds.includes(under)))?.replies ?? []).filter((r) => r.at >= slot.at);
      const read = !!x?.known || (under !== 'opener' && isTold(oldAnswerSays(slot))) || since.some((r) => hisOwnAct(r.acted?.how) && !r.acted!.there);
      // What a message newer than it took the place of there, every reply after it with it, never comes back to him (2026-12-27: first posts of weeks ago did).
      const newer = !read && since.some((r) => r.acted?.how === 'done' && (r.acted.in ?? '') > slot.at);
      return [{ under, at: slot.at, text: slot.text, read: read || newer, ...(newer ? { newer: true as const } : {}) }];
    });
  },
  kept: new WeakMap<object, { switches: string; out: readonly Unrecorded[] }>(),
};

/** The words of `t` no reply records, each with whether he has read it. Pure. */
export const unrecordedOf = (t: RequestThread): readonly Unrecorded[] => keptReading(t, READING);
