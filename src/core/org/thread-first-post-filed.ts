/**
 * The merged thread's first post and the replies under it as a merge files them on the kept thread, told from any other
 * reply (thread-unmerge.ts takes them off at a split back; organize/guards.ts lets only those go). Its
 * own module with no import but a cap and a clock rule, so the guards read it without the store's model.
 */
import { sameEnd } from './one-reply.js';
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';

/** A reply as it hangs under a message or a first post. */
export type FiledReply = { id?: string; name?: string; kind?: string; ask?: string; askId?: string; at?: string; text?: string; from?: string; mergeOf?: string; stoodUnder?: string; acted?: unknown; replyTo?: { thread: string; id: string } };
/** A thread's first post, as its merged record kept it. */
export type FirstPost = { id?: string; round?: string; at: string; text: string; replies?: readonly FiledReply[] };

/**
 * The question under a first post that is one message with it and says its words (thread-requests.ts postAsk): the merge
 * files that reply and no second copy of the words. The first reply of its request, for a reply's name is given once. Pure.
 */
export function postInAsk<R extends FiledReply>(post: Omit<FirstPost, 'replies'> & { replies?: readonly R[] }): R | undefined {
  const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const first = post.round ? `${post.round}1` : 'A1';
  const r = post.replies?.find((x) => x.name === first);
  return r?.id && r.from !== 'opener' && (r.kind === 'ask' || r.ask || r.askId) && flat(r.text).includes(flat(post.text)) ? r : undefined;
}

/**
 * The reply under a message of his that is this first post: the write that opened the card answered him with it, so the store
 * keeps it there and no copy with the post (thread-requests-replies.ts storedOnce). A merge files it with that message, and no second. Pure.
 */
export function postInReply(post: Pick<FirstPost, 'at' | 'text' | 'replies'> & { req?: number }, messages: readonly unknown[]): FiledReply | undefined {
  const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  if (post.req === undefined || post.replies?.some((r) => r.from === 'opener')) return undefined;
  return (messages as ReadonlyArray<{ replies?: readonly FiledReply[] }>).flatMap((m) => m.replies ?? []).find((r) => r.kind !== 'ask' && !!r.at && flat(r.text) === flat(post.text) && sameEnd(r.at, post.at));
}

/** What a merge files of a first post, in order (the post itself not when postInAsk or postInReply says its words; a merge before 2026-12-25 filed it then too): itself, as a reply from the summary, then each reply under it but its own copy (thread-message-numbers.ts carryFirstPosts). */
export const filedOf = (post: FirstPost): FiledReply[] => [
  { ...(post.id ? { id: post.id } : {}), at: post.at, text: post.text.slice(0, THREAD_ANSWER_MAX), from: 'summary' },
  ...(post.replies ?? []).filter((r) => r.from !== 'opener'),
];

/**
 * Whether `r` is `filed` (one of filedOf) still as the merge filed it on the kept thread: its door, time and words.
 * By its words, never by its id alone: the write layer may put new words into that reply and keep
 * its id (thread-requests-replies.ts fileOne), and then it is a reply of the kept thread, which stays. Never by its words alone either:
 * the answer the store keeps under his question and not with the post (postInReply) says the same at the same time, and a split back took
 * it off him unread.
 */
export function isFiled(r: FiledReply, filed: FiledReply): boolean {
  return r.from === filed.from && r.at === filed.at && r.text === filed.text && (!r.id || !filed.id || r.id === filed.id);
}
