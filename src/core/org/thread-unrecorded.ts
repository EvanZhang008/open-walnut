/**
 * Words of the node on a thread that no reply records: the first post kept as its text alone, and the answer kept on his
 * message (`answer`) with other replies beside it. Both were stored so before every message had a reply of its own, and the
 * card draws them; with no reply they had no status, so he read a text and its time and could not tell whether it still waited
 * on him (counted on his own cards, 2026-12-27). What the thread knows of his reading says it: its old marks (thread-view.ts
 * exchangesOf `known`), or an act of his on a later reply of the same request. Read here, never written back: a stored thread
 * keeps its shape. The thread's status, his count and the message's own word are all this one list (thread-status5.ts
 * statusItemsOf, web request-each.ts). Pure.
 */
import { FIRST_ROUND, hisOwnAct, isTold, oldAnswerSays, postAsk, requestsOf, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';
import { standsIn } from './thread-text-stands.js';
import { newestWords } from './thread-one-wording.js';
import { exchangesOf, hisOpener, keptReading } from './thread-view.js';

/** `under`: his message's id, or 'opener': what a press on it names, with its own time. */
export interface Unrecorded { under: string; at: string; text: string; read: boolean }
type Slot = { text: string; at: string; interim?: boolean };

const READING = {
  of: (stored: RequestThread): readonly Unrecorded[] => {
    const t = newestWords(stored);
    const post = t.opener as (NonNullable<RequestThread['opener']> & { id?: string }) | undefined;
    // A thread with no numbers yet is read from these very words (requestsOf derives them), each a reply there.
    const slots: Array<{ under: string; slot: Slot; replies: readonly ThreadReply[] }> = [];
    // A write of the store gives such a post an id, never a reply: it stays his to read.
    if (post?.req !== undefined && !hisOpener(post as Parameters<typeof hisOpener>[0]) && post.text?.trim()
      // The words of a question it was opened with are that question's (postAsk).
      && !postAsk(post.round ?? FIRST_ROUND, validReplies(post.replies), post.from)) slots.push({ under: 'opener', slot: post, replies: (post.replies ?? []) as ThreadReply[] });
    for (const m of t.messages as ReadonlyArray<RequestThread['messages'][number] & { answer?: Slot; via?: string; replies?: ThreadReply[] }>) {
      if (m.req !== undefined && m.via !== 'letter' && m.answer?.text.trim() && !m.replies?.some((r) => r.text === m.answer!.text)) slots.push({ under: m.id, slot: m.answer, replies: m.replies ?? [] });
    }
    if (!slots.length) return [];
    const said = requestsOf(t).flatMap((v) => v.replies.map((r) => r.text)), exchanges = exchangesOf(t as Parameters<typeof exchangesOf>[0]);
    return slots.flatMap(({ under, slot, replies }): Unrecorded[] => {
      // Said whole by a reply, or a reply cut to its beginning: that reply is its record.
      if (said.some((text) => standsIn(slot.text, text) || standsIn(text, slot.text))) return [];
      const x = exchanges.find((e) => (under === 'opener' ? !!e.opener : e.messages.some((m) => m.id === under)));
      const read = !!x?.known || (under !== 'opener' && isTold(oldAnswerSays(slot))) || replies.some((r) => hisOwnAct(r.acted?.how) && r.at >= slot.at);
      return [{ under, at: slot.at, text: slot.text, read }];
    });
  },
  kept: new WeakMap<object, { switches: string; out: readonly Unrecorded[] }>(),
};

/** The words of `t` no reply records, each with whether he has read it. Pure. */
export const unrecordedOf = (t: RequestThread): readonly Unrecorded[] => keptReading(t, READING);
