/**
 * When he last wrote to a node, on any of its threads: his newest message (lastUserAt), and his newest one not filed as reading
 * nothing (lastReactionAt); and whether he reacted to one word of a card (reactedSince). Pure.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { drewNot, drewTime } from './box-ref.js';
import { readsNothing, stoodThen } from './reads-nothing.js';
import { broughtAt, type HisAct } from './request-replied.js';
import { asideNow } from './thread-message-fields.js';
import { replyBox, validReplies, type ThreadReply } from './thread-requests.js';
import { readsWhatCameBefore, seenFrom } from './thread-view.js';
import { isOfMessage, type WhichMessage } from './which-message.js';

/** The newest of the user's messages to this node, any thread (every one he sends is filed). */
export function lastUserAt(file: ThreadsFile): string | null {
  let last: string | null = null;
  for (const t of file.threads) for (const m of t.messages) if (!last || m.at > last) last = m.at;
  return last;
}

/** A word of the node: an answer kept on his message, a first post, a summary, or a stored reply. */
interface Word { id?: string; at: string; text: string; filedAt?: string; whichMessage?: WhichMessage }
/**
 * Which words of the node card `t` had before him when he did `by`: filed by then (reads-nothing.ts stoodThen), brought there by a merge
 * by then (`joined`), on his screen as far as his page says (box-ref.ts drewLess), and not put aside until later. The one rule of the marks his words on the card write (threads-model.ts
 * recordReaction) and of what an agent may mark known for him (reactedSince). Pure.
 */
export function hadOn(t: Pick<OrgThread, 'opener' | 'messages'>, by: HisAct): (word: Word, joined?: string) => boolean {
  let later: Array<{ r: ThreadReply; box?: string }> | undefined;
  const not = drewNot(by.drewTo);
  const aside = (): NonNullable<typeof later> => (later ??= [t.opener, ...t.messages].flatMap((h) => validReplies(h?.replies).map((r) => ({ r, ...(h?.req !== undefined ? { box: replyBox({ req: h.req, ...(h.reqNode ? { node: h.reqNode } : {}), name: r.name }) } : {}) }))).filter(({ r }) => (!!r.id && not.has(r.id)) || asideNow(r, t.opener, Date.parse(by.at))));
  return (word, joined = broughtAt(t, word)) => stoodThen(seenFrom(word), by) && stoodThen(joined, by) && !aside().some(({ r, box }) => (word.id ? word.id === r.id : isOfMessage(word, r, box)));
}

/**
 * He reacted to `word` of the node on card `t`, so it may be marked known for him: when he had read it, or undefined. By record: he
 * wrote on that card with the word drawn there (thread-view.ts readsWhatCameBefore, hadOn). What he typed in the chat
 * says it only when the agent names that message (`named`, its time). Pure.
 */
export function reactedSince(t: Pick<OrgThread, 'opener' | 'messages'>, word: Word, named?: string | null): string | undefined {
  const acts: HisAct[] = [...t.messages.filter(readsWhatCameBefore), ...(named ? [{ at: named }] : [])];
  return acts.filter((m) => hadOn(t, m)(word)).map((m) => (m.drewTo ? drewTime(m.drewTo) : m.at)).sort().at(-1);
}

/**
 * lastUserAt without the messages filed as reading nothing (reads-nothing.ts readsNothing): node-wide,
 * so a Follow up typed on one card, its own thread's receipt, is none here.
 */
export function lastReactionAt(file: ThreadsFile): string | null {
  let last: string | null = null;
  for (const t of file.threads) for (const m of t.messages) if (!readsNothing(m) && (!last || m.at > last)) last = m.at;
  return last;
}
