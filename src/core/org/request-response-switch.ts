/**
 * The server's reader of the experiment `threads_request_response`, set on every config change
 * (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts). In force only while a line's word on its
 * reply is (reply-said.ts, with the reply as the card): what a line says of his message (request-words-write.ts)
 * is more words of the same line, by the same numbers. Off, no line may say it and no rule names it.
 *
 * It changes no status and no count: the card alone draws what is stored (same-question.ts).
 */
import { experimentCache } from '../experimental-cache.js';
import { setEachMessageRead } from './reads-nothing.js';
import { replyIsCardNow } from './reply-is-card-switch.js';

const flag = experimentCache('threads_request_response');
export const requestResponseNow = (): boolean => flag.now() && replyIsCardNow();
export const setRequestResponse = flag.set;
export const forgetRequestResponse = flag.forget;
// Where a decision's box stands on its own words alone, and his choice reads no other message.
setEachMessageRead(requestResponseNow);
