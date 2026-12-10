/**
 * The server's reader of the experiment `threads_reply_said` (reply-said.ts): `now()` the value last
 * read, for the card line reader (card-read-now.ts, every server reader of a line) and every write of
 * a node's threads (threads-store.ts mutateThreads), set on every config change (user-status-sync.ts)
 * and at boot (sessions/prompt-inputs.ts). It acts only with threads_requests on (no requests layer,
 * no reply), and only with the reply as the card in force (threads_reply_is_card,
 * reply-is-card-switch.ts replyIsCardNow): with the card a separate summary, the line's own doors
 * write only that summary, and the chat's answer read (thread-answers.ts) files the whole reply under
 * the message the turn answered, where no line's place reaches (review of stage 3b). Without it the
 * reader refuses the line's attributes and the store hears no word, as with this switch off.
 */
import { experimentCache } from '../experimental-cache.js';
import { replyIsCardNow, replyIsCardOn } from './reply-is-card-switch.js';
import { setAnswerReplacedRead } from './thread-answer-replaced.js';

const flag = experimentCache('threads_reply_said');
/** In force, as last read: this experiment on, and the reply as the card. */
export const replySaidNow = (): boolean => flag.now() && replyIsCardNow();
// The old card reads an answer the node corrected as history only while this is in force (thread-answer-replaced.ts).
setAnswerReplacedRead(replySaidNow);
/** The same, each experiment read from the config now. */
export async function replySaidOn(): Promise<boolean> {
  const [own, card] = await Promise.all([flag.on(), replyIsCardOn()]);
  return own && card;
}
export const setReplySaid = flag.set;
export const forgetReplySaid = flag.forget;
