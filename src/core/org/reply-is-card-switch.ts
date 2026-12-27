/**
 * The switch of the experiment `threads_reply_is_card` (experimental.ts). On: the reply a session
 * writes in its chat is also the card of the thread its card line names, whole (the reply's part
 * above the line: reply-part.ts), so the chat and the card never say two things; a card line is read
 * wherever it stands; a line's `latest` (or the status answer's words) is the card's one line of what
 * is newest; and the subject a session gave once stays. In force only while threads_reply_tag and
 * threads_one_matter are on too. Off: every one of those reads as before.
 * No store import here: the prompt builder, the line reader and the stores read it.
 */
import { threadsOnNow } from './keeps-threads.js';
import { replyTagNow, replyTagOn } from './reply-card-switch.js';
import { oneMatterNow, oneMatterOn } from './one-matter-switch.js';
import { descriptionOf, replyIsCardWith, type Described } from './thread-reply-view.js';
import { setReadsNothingRead } from './reads-nothing.js';
import { setAnswerReplacedRead } from './thread-answer-replaced.js';

// On exactly when Threads are (2026-12-25), so it asks that one question; what is left here goes with its readers.
export const setReplyIsCard = (_on: boolean): void => {};
/**
 * This experiment alone read from the config now (threads-store.ts fileThreadMessage, before it files
 * his message): the two it needs keep the value the status sync set, so a read here never rewrites them.
 */
export const readReplyIsCardOwn = async (): Promise<boolean> => threadsOnNow();
/** This experiment alone as last read (card-stream-switch.ts asks the one rule with it). */
export const replyIsCardOwnNow = threadsOnNow;
/**
 * In force, as last read: the experiment is on, and so are the card lines it is read from
 * (threads_reply_tag) and one matter, one card (threads_one_matter): thread-reply-view.ts
 * replyIsCardWith, the one rule the web asks too (replyIsCardIn).
 */
export const replyIsCardNow = (): boolean => replyIsCardWith((id) => (id === 'threads_reply_is_card' ? replyIsCardOwnNow() : id === 'threads_reply_tag' ? replyTagNow() : oneMatterNow()));
// The old card reads an answer the node corrected as history only while this is in force (thread-answer-replaced.ts).
setAnswerReplacedRead(replyIsCardNow);
// A message filed as reading nothing reads so only while this is in force (reads-nothing.ts).
setReadsNothingRead(replyIsCardNow);
/**
 * A thread's description for a compare (the line pipeline, the op's line): the reply's part whole
 * while the switch is in force (thread-reply-view.ts descriptionOf), else `reply` and nothing else,
 * as before the experiment, whatever an earlier time with the switch on left beside it (review
 * round 1, S4).
 */
export const descriptionNow = (t: Described): string | undefined => (replyIsCardNow() ? descriptionOf(t) : t.reply);
/** The same, each experiment read from the config now. */
export async function replyIsCardOn(): Promise<boolean> {
  const [own, tag, one] = await Promise.all([readReplyIsCardOwn(), replyTagOn(), oneMatterOn()]);
  return replyIsCardWith((id) => (id === 'threads_reply_is_card' ? own : id === 'threads_reply_tag' ? tag : one));
}
/** Tests only: back to the boot state. */
export const forgetReplyIsCard = (): void => {};
