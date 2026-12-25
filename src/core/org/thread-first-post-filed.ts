/**
 * The merged thread's first post and the replies under it as a merge files them on the kept thread, told from any other
 * reply (thread-unmerge.ts takes them off at a split back; organize/guards.ts lets only those go). Its
 * own module with one import of a cap, so the guards read it without the store's model.
 */
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';

/** A reply as it hangs under a message or a first post. */
export type FiledReply = { id?: string; name?: string; kind?: string; ask?: string; askId?: string; at?: string; text?: string; from?: string; acted?: unknown; replyTo?: { thread: string; id: string } };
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

/** What a merge files of a first post, in order (the post itself not when postInAsk says its words; a merge before 2026-12-25 filed it then too): itself, as a reply from the summary, then each reply under it but its own copy (thread-message-numbers.ts carryFirstPosts). */
export const filedOf = (post: FirstPost): FiledReply[] => [
  { ...(post.id ? { id: post.id } : {}), at: post.at, text: post.text.slice(0, THREAD_ANSWER_MAX), from: 'summary' },
  ...(post.replies ?? []).filter((r) => r.from !== 'opener'),
];

/**
 * Whether `r` is `filed` (one of filedOf) still as the merge filed it on the kept thread: its door, time and words.
 * By its words, never by its id alone: the write layer may put new words into that reply and keep
 * its id (thread-requests-replies.ts fileOne), and then it is a reply of the kept thread, which stays.
 */
export function isFiled(r: FiledReply, filed: FiledReply): boolean {
  return r.from === filed.from && r.at === filed.at && r.text === filed.text;
}
