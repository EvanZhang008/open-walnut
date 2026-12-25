/**
 * The merged thread's first post and the replies under it as a merge files them on the kept thread, told from any other
 * reply (thread-unmerge.ts takes them off at a split back; organize/guards.ts lets only those go). Its
 * own module with one import of a cap, so the guards read it without the store's model.
 */
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';

/** A reply as it hangs under a message or a first post. */
export type FiledReply = { id?: string; at?: string; text?: string; from?: string; acted?: unknown; replyTo?: { thread: string; id: string } };
/** A thread's first post, as its merged record kept it. */
export type FirstPost = { id?: string; at: string; text: string; replies?: readonly FiledReply[] };

/** What a merge files of a first post, in order: itself, as a reply from the summary, then each reply under it but its own copy (thread-message-numbers.ts carryFirstPosts). */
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
