/**
 * The merged thread's first post as a merge files it on the kept thread, told from any other reply
 * (thread-unmerge.ts takes it off at a split back; organize/guards.ts lets only that one go). Its
 * own module with one import of a cap, so the guards read it without the store's model.
 */
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';

/** A reply as it hangs under a message or a first post. */
export type FiledReply = { id?: string; at?: string; text?: string; from?: string; acted?: unknown; replyTo?: { thread: string; id: string } };
/** A thread's first post, as its merged record kept it. */
export type FirstPost = { id?: string; at: string; text: string };

/**
 * Whether `r` is the merged thread's first post as the merge filed it on the kept thread (a reply
 * from the summary with the first post's time and words, thread-message-numbers.ts carryFirstPosts).
 * By its words, never by its id alone: the write layer may put new words into that reply and keep
 * its id (thread-requests-replies.ts fileOne), and then it is a reply of the kept thread, which stays.
 */
export function isFiledFirstPost(r: FiledReply, post: FirstPost): boolean {
  return r.from === 'summary' && r.at === post.at && r.text === post.text.slice(0, THREAD_ANSWER_MAX);
}
